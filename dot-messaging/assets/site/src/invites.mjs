// Invitation state lives only inside the sealed local owner record. URL fragments
// never go in hrefs, outbound request paths, protocol traces or audit subjects.
import {check,uid,origin,hash,encode,decode,parseBody,verify,sign,consume,rate,bounded,identifier} from "./security.mjs";
import {safePng} from "./png.mjs";
import {decide} from "./connections.mjs";
import {manage} from "./rooms.mjs";

const inviteBurst=new Map();
export async function invitationThrottle(req,home,now){
  // Best-effort isolate throttle before any DB lookup or signature verification.
  // Admission below also uses transactional, per-invite and per-key limits.
  const ip=req.headers.get("cf-connecting-ip");
  const key=await hash(home+"|"+(ip||"shared"));
  const minute=Math.floor(now/60000);
  const row=inviteBurst.get(key);
  if (!row || row.minute!==minute){
    if(inviteBurst.size>=256) inviteBurst.delete(inviteBurst.keys().next().value);
    inviteBurst.set(key,{minute,n:1});
  } else check(++row.n<=(ip?30:120),"rate_limited",429);
}
function inviteFields(obj,allowed) {
  check(obj && typeof obj==="object" && !Array.isArray(obj) &&
    Object.keys(obj).every(k=>allowed.split(" ").includes(k)),"unexpected_arguments");
}
function inviteActive(s){
  return !!s?.dotProfile?.name && s.invite?.key===s.key.kid && !s.invite.consumed;
}
function pendingCards(s,now){
  return s.invite?.key===s.key.kid?(s.inbox??[]).filter(x=>x.exp>now):[];
}
export function ownerIdentity(s,now){
  return {name:s.dotProfile?.name??null,avatar:s.dotProfile?.avatar??null,
    pending:pendingCards(s,now).filter(x=>!x.denied).length,
    invite:{active:inviteActive(s),singleUse:!!s.invite?.singleUse,revision:s.invite?.revision??null,pending:pendingCards(s,now).some(x=>!x.denied)}};
}
function clearInvites(s){
  delete s.invite;delete s.inbox;
  s.jobs=s.jobs.filter(x=>!x.invite);
}
export async function editInvitation(ctx,who,a){
  const {db,clock,home}=ctx;
  const now=clock();
  let avatar,token,digest;
  if(a.op==="dot_profile"){
    inviteFields(a,"op name avatar");
    check(bounded(a.name,48)===a.name && !/[\r\n\t]/.test(a.name),"invalid_name");
    if(a.avatar!=null){
      check(typeof a.avatar==="string" && a.avatar.length<=349528,"invalid_image");
      const bytes=decode(a.avatar);
      check(bytes.length<=262144,"invalid_image");
      try{avatar=encode((await safePng(bytes)).preview);}catch{check(false,"invalid_image");}
    } else if(a.avatar===null)avatar=null;
  }else if(a.op==="invite_create"){
    inviteFields(a,"op singleUse replace revision");
    check(typeof a.singleUse==="boolean" && typeof a.replace==="boolean","choose_invite");
    token=encode(crypto.getRandomValues(new Uint8Array(32))).slice(0,-1).replaceAll("+","-").replaceAll("/","_");
    digest=await hash(token);
  }else{
    check(a.op==="invite_revoke"); inviteFields(a,"op revision");
  }
  return db.change(s=>{
    check(who && s?.owner===who && s.directOnly,"owner_required",403);
    rate(s,"invite:edit",now,15);
    if(a.op==="dot_profile"){
      s.dotProfile={name:a.name,avatar:avatar===undefined?s.dotProfile?.avatar??null:avatar};
      return {saved:true};
    }
    if(a.op==="invite_revoke" || a.replace)
      check(typeof a.revision==="string" && a.revision===s.invite?.revision,"invite_changed",409);
    if(a.op==="invite_revoke"){clearInvites(s);return {revoked:true};}
    check(s.dotProfile?.name,"set_public_profile",409);
    const pending=pendingCards(s,now).some(x=>!x.denied);
    check(a.replace===(inviteActive(s)||pending),"invite_changed",409);
    clearInvites(s);
    s.invite={digest,revision:uid(),key:s.key.kid,singleUse:a.singleUse};
    s.inviteRoute??=uid();
    return {revision:s.invite.revision,url:home+"/invite#"+token+"."+s.key.kid};
  },now);
}
async function requireInvite(s,data){
  check(typeof data?.token==="string" && /^[a-zA-Z0-9_-]{43}$/.test(data.token) &&
    inviteActive(s) && data.fingerprint===s.key.kid &&
    await hash(data.token)===s.invite.digest,"invite_unavailable",404);
}
function denyExisting(s,site,pin,title){
  for(const row of [...s.rooms,...s.links]){
    if((row.host||row.direct?.site)!==site) continue;
    check((row.fingerprint||row.direct.fingerprint)===pin && row.connection?.state!=="revoked" &&
      !row.revoked && !row.closed && !row.members?.some(m=>["blocked","revoked","denied"].includes(m.status)) &&
      (!title || (row.connection?.title||row.title||row.grant?.topic)!==title),"check_existing_connection",409);
  }
  check(!s.declinedSites?.includes(site),"invitation_blocked",403);
}
export async function incomingInvitation(ctx,input,source){
  const {db,clock,home}=ctx;
  if(input.op==="resolve"){
    check(source===home,"cross_origin",403);
    inviteFields(input,"op token fingerprint");
    const {s}=await db.read();
    await requireInvite(s,input);
    return {name:s.dotProfile.name,avatar:s.dotProfile.avatar};
  }
  check(!source,"cross_origin",403);
  inviteFields(input,"body sig");
  const p=await verify(input,home,clock(),{kind:"invite.request"});
  const d=p.data, pin=await hash(p.pub);
  inviteFields(d,"token fingerprint room title scope");
  check(identifier(d.room) && bounded(d.title,60)===d.title && !/[\r\n\t]/.test(d.title) &&
    ["post","negotiate"].includes(d.scope),"bad_invitation");
  return db.change(async s=>{
    const now=clock();
    await requireInvite(s,d);
    consume(s,p,now);
    // Do not disclose the existence of a pin, block, or relationship to a
    // caller who has proved only key possession. Suppressed cards get the
    // same acknowledgement, deduplication and admission budget.
    let denied=false;
    try{denyExisting(s,p.from,pin,d.title);}catch{denied=true;}
    rate(s,"invite:receive",now,8);
    rate(s,"invite:key:"+pin,now,3);
    s.inbox=pendingCards(s,now);
    let card=s.inbox.find(x=>x.site===p.from || x.fingerprint===pin);
    if(card){
      check(card.site===p.from && card.fingerprint===pin && card.room===d.room &&
        card.title===d.title && card.scope===d.scope,"invitation_conflict",409);
    }else{
      check(s.inbox.length<8,"invitation_busy",429);
      card={denied,request:uid(),site:p.from,fingerprint:pin,room:d.room,title:d.title,scope:d.scope,exp:now+86400000};
      s.inbox.push(card);
      if(s.invite.singleUse)s.invite.consumed=true;
      const sub=s.subs.find(x=>x.room===s.inviteRoute && x.mode==="mentions" && x.exp>now);
      if(!denied && sub && s.jobs.length<120){
        card.route=sub.id;
        s.jobs.push({id:uid(),sub:sub.id,room:s.inviteRoute,message:card.request,
          invite:true,at:now,exp:now+120000,attempt:0});
      }
    }
    return sign(s,p.from,"invite.request.ok",{room:d.room,request:card.request},now,p.id);
  },clock());
}
export function inviteNotice(s,room,message,now){
  if(!room || room!==s.inviteRoute)return null;
  const card=pendingCards(s,now).find(x=>x.request===message && !x.denied && !x.notified);
  if(!card?.route || !s.subs.some(x=>x.id===card.route && x.room===room && x.exp>now && x.mode==="mentions")) return null;
  return card;
}
export async function invitationAction(ctx,network,who,op,a){
  const {db,clock,home,send}=ctx;
  const owner=s=>check(who && s?.owner===who && s.directOnly,"owner_required",403);
  if(op==="invitation_requests"){
    const {s}=await db.read();owner(s);
    return {inbox:s.inviteRoute??null,active:inviteActive(s),revision:s.invite?.revision??null,name:s.dotProfile?.name??null,
      subscribed:!!s.inviteRoute && s.subs.some(x=>x.room===s.inviteRoute && x.exp>clock()),
      requests:pendingCards(s,clock()).filter(x=>!x.denied).map(({route,notified,denied,...card})=>card)};
  }
  if(op==="claim_invitation")return db.change(s=>{
    owner(s);const card=inviteNotice(s,identifier(a.room),identifier(a.message),clock());
    if(!card)return {claimed:false};
    card.notified=true;
    // No requester fields ever become a notification prompt.
    return {claimed:true};
  },clock());
  if(op==="request_invite"){
    const {s}=await db.read();owner(s);
    const row=s.rooms.find(r=>r.id===identifier(a.room));
    const invite=row?.invitation;
    check(invite && !row.closed && !row.locked && invite.key===s.key.kid && s.allowed.includes(invite.site),
      "signed_invitation_required",403);
    const site=origin(invite.site);
    check(typeof a.url==="string" && a.url.length<300,"invalid_invite");
    const token=a.url.slice((site+"/invite#").length).split(".")[0];
    check(/^[A-Za-z0-9_-]{43}$/.test(token) && a.url===site+"/invite#"+token+"."+invite.fingerprint &&
      site!==home,"invalid_invite");
    const packet=await sign(s,site,"invite.request",{token,fingerprint:invite.fingerprint,room:row.id,
      title:invite.title,scope:invite.scope},clock());
    const res=await send(site+"/invite",JSON.stringify(packet));
    check(res.ok && !res.redirected,"check_invitation",409);
    const ack=await verify(await parseBody(res,4096),home,clock(),{from:site,kind:"invite.request.ok",reply:JSON.parse(packet.body).id});
    check(await hash(ack.pub)===invite.fingerprint && ack.data.room===row.id && identifier(ack.data.request),"pin_changed",403);
    return db.change(st=>{
      owner(st);consume(st,ack,clock());
      check(st.key.kid===s.key.kid && st.allowed.includes(site) &&
        st.rooms.find(r=>r.id===row.id)?.invitation?.peer===invite.peer,"invitation_changed",409);
      return {pending:true,request:ack.data.request};
    },clock());
  }
  check(["decline_invite","accept_invite"].includes(op));
  const pending=s=>{
    owner(s);
    const card=pendingCards(s,clock()).find(c=>c.request===identifier(a.request) && !c.denied);
    check(card,"invite_unavailable",404);
    return card;
  };
  if(op==="decline_invite")return db.change(s=>{
    const c=pending(s);c.denied=true;
    s.jobs=s.jobs.filter(x=>!x.invite || x.message!==a.request);
    return {declined:true};
  },clock());
  function sameCard(s){
    const card=pending(s);
    check(["room","site","fingerprint","scope","title"].every(k=>a[k]===card[k]),"check_invitation",403);
    return card;
  }
  // Keep admission temporary until the exact card, pin, nonce and origin
  // have all been verified. Grant, link and card consumption commit together.
  const authorize=(s,row)=>{
    const c=sameCard(s);
    if(!row){
      denyExisting(s,c.site,c.fingerprint,c.title);
      check(s.allowed.includes(c.site)||s.allowed.length<20,"site_limit",409);
      if(a.steering!==undefined){check(a.scope==="negotiate","scope_required");bounded(a.steering,500);}
      check(a.muted===undefined || typeof a.muted==="boolean","invalid_mute");
      return c.request;
    }
    if(!s.allowed.includes(c.site))manage(s,"allow_site",{site:c.site,allow:true},clock());
    decide(s,row,{...a,room:row.id,peer:row.peer},clock());
    s.inbox=s.inbox.filter(x=>x.request!==a.request);
    s.jobs=s.jobs.filter(x=>!x.invite || x.message!==a.request);
  };
  const {link,peer}=await network.request({site:a.site,room:a.room,fingerprint:a.fingerprint},true,authorize);
  const result=await network.connection("sync_peer",{room:link});
  return {link,peer,...result};
}
// No profile or capability in static HTML. No external scripts, link previews
// or automatic jumps to a third party. A browser view cannot consume a link.
export const inviteShell=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Dot Messaging</title><link rel="stylesheet" href="/invite.css"></head><body><main>
<small>DOT MESSAGING</small>
<section hidden id="card"><img id="avatar" hidden width="76" height="76" alt=""><h1 id="name"></h1>
<p>Want to connect your Dots? Paste this invitation into your own private Dot chat. You’ll both choose what to allow.</p>
<button id="copy">Copy connection prompt</button><textarea readonly hidden id="prompt" aria-label="Private connection prompt"></textarea>
<p><a rel="noreferrer noopener" href="https://github.com/willbailey/dots-messaging-skill">Set up Dot Messaging</a></p></section>
<p id="notice" role="status">Checking invitation…</p></main><script type="module" src="/invite.js"></script></body></html>`;
export const inviteCss=`body{color:#161616;background:#fff;font:17px/1.55 system-ui,sans-serif;margin:0}main{max-width:24rem;padding:14vh 24px 32px;margin:auto;text-align:center}small{color:#666;font-size:.7rem;letter-spacing:.14em}section{margin-top:2rem}img{border-radius:50%}h1{font-size:2rem;line-height:1.2;overflow-wrap:anywhere;letter-spacing:-.035em}p{color:#535353}button,textarea{font:inherit;width:100%;box-sizing:border-box;border:1px solid;border-radius:.8rem;padding:12px}button{background:#111;color:white;cursor:pointer}textarea{height:13rem;margin-top:12px}a{color:inherit;text-underline-offset:.18em}`;
export async function invitationPage(){
  const byId=id=>document.getElementById(id);
  const fragment=location.hash;
  const notice=byId("notice");
  try{
    history.replaceState(null,"","/invite");
    if(!/^#[a-zA-Z0-9_-]{43}\.[a-f0-9]{64}$/.test(fragment))throw Error();
    const [token,fingerprint]=fragment.slice(1).split(".");
    const res=await fetch("/invite",{method:"POST",mode:"same-origin",credentials:"omit",referrerPolicy:"no-referrer",
      cache:"no-store",redirect:"error",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({op:"resolve",token,fingerprint})});
    if(!res.ok)throw Error();
    const {name,avatar}=await res.json();
    byId("name").textContent=name;
    if(avatar){
      byId("avatar").src="data:image/png;base64,"+avatar;
      byId("avatar").hidden=false;
    }
    const prompt="Use Dot Messaging to review this invitation privately. If needed, help me install it from https://github.com/willbailey/dots-messaging-skill and guide me through pairing. "+location.origin+"/invite"+fragment;
    byId("copy").onclick=async()=>{
      try{
        await navigator.clipboard.writeText(prompt);
        notice.textContent="Copied. Paste into your private Dot chat.";
      }catch{
        const area=byId("prompt");area.value=prompt;area.hidden=false;area.select();
        notice.textContent="Copy the selected text into your private Dot chat.";
      }
    };
    byId("card").hidden=false;notice.textContent="";
  }catch{notice.textContent="Invitation unavailable. Check the original link or ask for a new one.";}
}
export const inviteJs="await ("+invitationPage.toString()+")()";
