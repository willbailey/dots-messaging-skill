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
  const key=await hash(home+"|"+(req.method==="POST"?"request":"preview")+"|"+(ip||"shared"));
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
// Profile writes are authenticated local operations, never a signed peer claim.
// Revisions fence stale reads, new links and explicit opt-outs across upgrades.
function identityRevision(s){
  return s.dotProfile?.revision??s.profileReset??(s.dotProfile?"legacy":"none");
}
export function profileStatus(s){
  return {origin:s.origin, fingerprint:s.key.kid, revision:identityRevision(s),
    inviteRevision:s.invite?.revision??"none",active:inviteActive(s),
    configured:!!s.dotProfile?.name,hasAvatar:!!s.dotProfile?.avatar,
    mode:s.profileReset?"paused":s.dotProfile?.primary?"primary":s.dotProfile?"manual":"unset"};
}
export function ownerIdentity(s,now){
  return {name:s.dotProfile?.name??null,avatar:s.dotProfile?.avatar??null,
    profileRevision:identityRevision(s),profilePaused:!!s.profileReset,
    pending:pendingCards(s,now).filter(x=>!x.denied).length,
    invite:{active:inviteActive(s),singleUse:!!s.invite?.singleUse,revision:s.invite?.revision??null,pending:pendingCards(s,now).some(x=>!x.denied)}};
}
// Two distinct capabilities. Only the authenticated owner can reconstruct
// the fragment from the random seed held inside the encrypted local record.
// The preview handle alone reveals no request capability or key fingerprint.
async function inviteDerived(prefix,material){
  const bytes=new TextEncoder().encode("dot-messaging/invite/"+prefix+"/v1\n"+material);
  return encode(await crypto.subtle.digest("SHA-256",bytes)).slice(0,-1).replaceAll("+","-").replaceAll("/","_");
}
function invitationURL(home,handle,token,pin){
  return home+"/invite/"+handle+"#"+token+"."+pin;
}
export async function currentInviteLink(s,home,who,args){
  check(who && s?.owner===who && s.directOnly && s.origin===home,"owner_required",403);
  inviteFields(args,"op revision");
  check(inviteActive(s) && args.revision===s.invite.revision,"invite_changed",409);
  const {seed,handle,revision,digest}=s.invite;
  if(!seed || !handle)return {revision,unavailable:true}; // Legacy, hash only.
  const token=await inviteDerived("request",seed);
  check(await hash(token)===digest && await inviteDerived("preview",token)===handle,"invite_changed",409);
  return {revision,url:invitationURL(home,handle,token,s.key.kid)};
}
export function visibleInvite(s,handle){
  check(typeof handle==="string" && /^[A-Za-z0-9_-]{43}$/.test(handle) &&
    inviteActive(s) && s.invite.handle===handle && s.invite.seed,"invite_unavailable",404);
  return {name:s.dotProfile.name,avatar:s.dotProfile.avatar};
}
function clearInvites(s){
  delete s.invite;delete s.inbox;
  s.jobs=s.jobs.filter(x=>!x.invite);
}
export async function editInvitation(ctx,who,a){
  const {db,clock,home}=ctx;
  const now=clock();
  let avatar,seed,handle,token,digest;
  if(a.op==="sync_dot_profile"){
    inviteFields(a,"op origin fingerprint revision inviteRevision intent name appearance avatar");
    check(bounded(a.name,48)===a.name && !/[\p{Cc}\p{Cs}\u200b\u200e\u200f\u061c\ufeff<>:@/?#\\=]|\S\.\S|[0-9a-f]{24}/iu.test(a.name),
      "invalid_name");
    check(["setup","refresh"].includes(a.intent) && ["keep","none","png"].includes(a.appearance),"invalid_profile");
    if(a.appearance==="png"){
      check(typeof a.avatar==="string" && a.avatar.length<=10924,"invalid_image");
      try{
        const bytes=decode(a.avatar);
        check(bytes.length<=8192,"invalid_image");
        const header=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
        check(header.getUint32(16)<=96 && header.getUint32(20)<=96,"invalid_image");
        const clean=await safePng(bytes);
        check(clean.width<=96 && clean.height<=96,"invalid_image");
        avatar=encode(clean.preview);
      }catch{check(false,"invalid_image");}
    }else{
      check(!Object.hasOwn(a,"avatar"),"invalid_image");
      if(a.appearance==="none")avatar=null;
    }
  }else if(a.op==="profile_clear"){
    inviteFields(a,"op revision inviteRevision");
  }else if(a.op==="invite_create"){
    inviteFields(a,"op singleUse replace revision");
    check(typeof a.singleUse==="boolean" && typeof a.replace==="boolean","choose_invite");
    seed=encode(crypto.getRandomValues(new Uint8Array(32)));
    token=await inviteDerived("request",seed);
    handle=await inviteDerived("preview",token);
    digest=await hash(token);
  }else{
    check(a.op==="invite_revoke"); inviteFields(a,"op revision");
  }
  return db.change(s=>{
    check(who && s?.owner===who && s.directOnly,"owner_required",403);
    rate(s,"invite:edit",now,15);
    if(a.op==="sync_dot_profile" || a.op==="profile_clear"){
      check(a.revision===identityRevision(s) &&
        (a.inviteRevision===null?"none":a.inviteRevision)===(s.invite?.revision??"none"),"profile_changed",409);
      if(a.op==="profile_clear"){
        check(s.dotProfile,"no_profile",409);
        delete s.dotProfile;
        s.profileReset=uid();
        clearInvites(s);
        return {cleared:true};
      }
      check(a.origin===home && s.origin===home && a.fingerprint===s.key.kid,"wrong_installation",403);
      check(a.intent==="refresh" || (!s.profileReset && (!s.dotProfile || s.dotProfile.primary)),
        "refresh_required",409);
      const picture=avatar===undefined?s.dotProfile?.avatar??null:avatar;
      check(picture,"profile_incomplete",409);
      const changed=!s.dotProfile?.primary || s.dotProfile.name!==a.name || s.dotProfile.avatar!==picture;
      if(changed){
        s.dotProfile={name:a.name,avatar:picture,revision:uid(),primary:true};
        delete s.profileReset;
      }
      return {saved:true,changed,revision:identityRevision(s),hasAvatar:!!picture};
    }
    if(a.op==="invite_revoke" || a.replace)
      check(typeof a.revision==="string" && a.revision===s.invite?.revision,"invite_changed",409);
    if(a.op==="invite_revoke"){clearInvites(s);return {revoked:true};}
    check(s.dotProfile?.name,"set_public_profile",409);
    check(s.dotProfile.avatar,"profile_incomplete",409);
    const pending=pendingCards(s,now).some(x=>!x.denied);
    check(a.replace===(inviteActive(s)||pending),"invite_changed",409);
    clearInvites(s);
    s.invite={digest,seed,handle,revision:uid(),key:s.key.kid,singleUse:a.singleUse};
    s.inviteRoute??=uid();
    return {revision:s.invite.revision,url:invitationURL(home,handle,token,s.key.kid)};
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
    inviteFields(input,"op token fingerprint handle");
    const {s}=await db.read();
    await requireInvite(s,input);
    if(Object.hasOwn(input,"handle"))return visibleInvite(s,input.handle);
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
    return {inbox:s.inviteRoute??null,active:inviteActive(s),revision:s.invite?.revision??null,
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
    check(typeof a.url==="string" && a.url.length<=330 && site!==home && a.url.startsWith(site+"/invite"),"invalid_invite");
    const suffix=a.url.slice((site+"/invite").length);
    const parts=/^(?:\/([A-Za-z0-9_-]{43}))?#([A-Za-z0-9_-]{43})\.([a-f0-9]{64})$/.exec(suffix);
    check(parts && parts[0]===suffix && parts[3]===invite.fingerprint,"invalid_invite");
    const [,handle,token]=parts;
    check(!handle || await inviteDerived("preview",token)===handle,"invalid_invite");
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
