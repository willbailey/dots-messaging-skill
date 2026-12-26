// Address requests are opt-in and independent of private URL capabilities.
// No tool here grants membership. Approval still goes through the reciprocal
// signed join in invitationAction. All network targets are canonical Sites.
import {check,uid,origin,identifier,bounded,hash,sign,verify,consume,parseBody,rate} from "./security.mjs";
import {audit} from "./store.mjs";

const proofRoot="/.well-known/dot-messaging-proof/";
function exactAddressKeys(obj,allowed){
  const keys=allowed.split(" ");
  check(obj && typeof obj==="object" && !Array.isArray(obj) &&
    keys.length===Object.keys(obj).length && keys.every(k=>Object.hasOwn(obj,k)),"invalid_address");
}
// An owner-selected public byline is descriptive only. Never derive a
// person's identity from an origin, account claim or messaging profile.
function validByline(label){
  return typeof label==="string" && label.length>0 && label.length<=40 &&
    label===label.trim() && /^[\p{L}\p{M}\p{N} '’\-]+$/u.test(label) && /\p{L}/u.test(label);
}
export function visibleAddress(s){
  const a=s?.address, d=s?.dotProfile;
  if(!s?.directOnly || !s.owner || !a?.epoch || a.key!==s.key.kid ||
     !d?.primary || !d.avatar || !d.revision || d.revision!==a.displayProfile ||
     !a.handle || !validByline(a.label))return null;
  return {name:d.name,avatar:d.avatar,label:a.label,revision:a.handle,
    ...(a.publicArtwork?{publicArtwork:a.publicArtwork}:{})};
}
export async function setAddressDisplay(ctx,who,args){
  exactAddressKeys(args,"revision profileRevision label"+(Object.hasOwn(args,"publicHome")?" publicHome":""));
  const {label,revision,profileRevision,publicHome=false}=args;
  check(typeof publicHome==="boolean" && (!publicHome || label!==""),"invalid_visibility");
  check(label==="" || validByline(label),"invalid_display_label");
  return ctx.db.change(s=>{
    check(who && s?.owner===who && s.directOnly,"owner_required",403);
    const current=addressStatus(s);
    check(current.enabled && revision===current.revision,"address_changed",409);
    const d=s.dotProfile;
    check(d?.primary && d.avatar && d.revision && d.revision===profileRevision,"profile_changed",409);
    const sameLabel=(current.label??"")===label;
    if(sameLabel && !!current.publicHome===publicHome)return current;
    s.address.revision=uid();
    // A separate revocable image path keeps the unlisted handle off the
    // homepage. Old displays have no public artwork, even after upgrade.
    if(publicHome)s.address.publicArtwork=uid();
    else delete s.address.publicArtwork;
    if(label){
      if(!sameLabel)s.address.handle=uid();
      s.address.label=label;
      s.address.displayProfile=d.revision;
    }else{
      delete s.address.handle;
      delete s.address.label;
      delete s.address.displayProfile;
    }
    audit(s,publicHome?"address_home_enabled":label?"address_display_enabled":"address_display_removed",null,null,ctx.clock());
    return addressStatus(s);
  },ctx.clock());
}
export function addressStatus(s){
  return {enabled:!!s?.directOnly && !!s.owner && !!s.address?.epoch && s.address.key===s.key.kid,
    revision:s?.address?.revision??"none",...(visibleAddress(s)?{label:s.address.label,handle:s.address.handle,
      ...(s.address.publicArtwork?{publicHome:true}:{})}:{})};
}
export function currentAddressCard(s,c){
  return c.address===true && addressStatus(s).enabled && c.epoch===s.address.epoch;
}
export function removeRequests(s,which){
  const ids=new Set((s.inbox??[]).filter(which).map(c=>c.request));
  if(s.inbox)s.inbox=s.inbox.filter(c=>!ids.has(c.request));
  s.jobs=s.jobs.filter(j=>!j.invite || !ids.has(j.message));
  s.intents=s.intents.filter(i=>!ids.has(i.requestId));
}
export async function setAddress(ctx,who,args){
  const {clock,db}=ctx;
  exactAddressKeys(args,"op enabled revision");
  check(typeof args.enabled==="boolean","invalid_address");
  return db.change(s=>{
    check(who && s?.owner===who && s.directOnly,"owner_required",403);
    const prior=addressStatus(s);
    check(args.revision===prior.revision,"address_changed",409);
    if(prior.enabled===args.enabled)return prior;
    removeRequests(s,c=>c.address===true);
    s.address={revision:uid(),key:s.key.kid,epoch:args.enabled?uid():null};
    if(args.enabled)s.inviteRoute??=uid();
    audit(s,args.enabled?"address_enabled":"address_disabled",null,null,clock());
    return addressStatus(s);
  },clock());
}
function addressSite(input,home){
  check(typeof input==="string" && input.length<=151 && !/[\s\\?#]/.test(input),"invalid_site");
  const site=origin(input.endsWith("/")?input.slice(0,-1):input);
  check(site!==home,"own_invite");
  return site;
}
function addressContinuity(s,site,pin){
  check(!s.declinedSites?.includes(site),"invitation_blocked",403);
  for(const r of [...s.rooms,...s.links]){
    if((r.host||r.direct?.site)!==site)continue;
    check((r.fingerprint||r.direct.fingerprint)===pin,"pin_changed",403);
    check(!r.revoked && !r.closed && r.connection?.state!=="revoked" &&
      !r.members?.some(m=>["blocked","revoked","denied"].includes(m.status)),"check_existing_connection",409);
  }
}
function reservedAddress(s,id){
  const r=s.rooms.find(x=>x.id===identifier(id)), a=r?.invitation;
  check(a && !r.closed && !r.locked && a.key===s.key.kid && r.title===a.title &&
    r.direct?.site===a.site && r.direct?.fingerprint===a.fingerprint &&
    a.site!==s.origin && s.allowed.includes(a.site),"signed_invitation_required",403);
  addressContinuity(s,a.site,a.fingerprint);
  return a;
}
async function addressPost(ctx,site,input){
  const url=origin(site)+"/address";
  const resp=await ctx.send(url,JSON.stringify(input));
  check(resp.status!==429,"invitation_busy",429);
  check(resp.status===200 && !resp.redirected && (!resp.url || resp.url===url),"check_address",409);
  return parseBody(resp,4096);
}
// Owner-directed, nonce-bound HTTPS discovery. A first observation identifies
// a key at a particular origin, never the human behind it.
export async function addressAction(ctx,who,op,a){
  const {home,db,clock}=ctx;
  const {s}=await db.read();
  const owner=st=>check(who && st?.directOnly && st.owner===who && st.key.kid===s.key.kid,"owner_required",403);
  owner(s);
  async function identify(site,display){
    const nonce=uid();
    check(!s.declinedSites?.includes(site),"invitation_blocked",403);
    const packet=await addressPost(ctx,site,{op:"discover",site:home,nonce,...(display?{display}:{})});
    const p=await verify(packet,home,clock(),{from:site,kind:"address.identity",reply:nonce});
    exactAddressKeys(p.data,display?"epoch display":"epoch");
    check(p.data.display===display,"address_changed",409);
    const fingerprint=await hash(p.pub), epoch=identifier(p.data.epoch);
    return {p,fingerprint,epoch};
  }
  if(op==="inspect_address"){
    // A separate preview handle is never part of a network target or proof URL.
    const m=typeof a.site==="string" && /^(https:\/\/[^\/?#]+)\/i\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.exec(a.site);
    const site=addressSite(m?m[1]:a.site,home);
    const display=m?await hash(m[2]):undefined;
    const {p,fingerprint,epoch}=await identify(site,display);
    return db.change(st=>{
      owner(st);
      const now=clock();
      consume(st,p,now);
      addressContinuity(st,site,fingerprint);
      const list=(st.addressChecks??[]).filter(x=>x.exp>now);
      const old=list.find(x=>x.site===site);
      check(!old || old.fingerprint===fingerprint,"pin_changed",403);
      check(old || list.length<20,"address_limit",429);
      st.addressChecks=list.filter(x=>x.site!==site);
      st.addressChecks.push({site,fingerprint,epoch,...(display?{display}:{}),exp:now+900000});
      return {site,fingerprint};
    },clock());
  }
  check(op==="request_address");
  const room=identifier(a.room);
  const first=reservedAddress(s,room);
  const checked=s.addressChecks?.find(c=>c.site===first.site && c.exp>clock());
  check(checked && checked.fingerprint===first.fingerprint,"inspect_address_first",409);
  check(!first.addressEpoch || checked.epoch===first.addressEpoch,"address_changed",409);
  // Re-check the origin immediately before releasing the topic.
  check(!first.display || first.display===checked.display,"address_changed",409);
  const fresh=await identify(first.site,checked.display);
  check(fresh.fingerprint===first.fingerprint,"pin_changed",403);
  check(fresh.epoch===checked.epoch,"address_changed",409);
  // Commit a digest before sending. Proof reads expose no signed body,
  // profile, room, permission, key or request status outside the exact ID.
  const pending=await db.change(async st=>{
    owner(st);
    const now=clock(), reservation=reservedAddress(st,room);
    const {site,fingerprint,title,scope,peer}=reservation;
    check(first.peer===peer && first.site===site && first.fingerprint===fingerprint &&
      first.scope===scope && first.title===title,"invitation_changed",409);
    consume(st,fresh.p,now);
    const observation=st.addressChecks?.find(c=>c.site===site && c.exp>now);
    check(observation && observation.fingerprint===fingerprint,"inspect_address_first",409);
    const epoch=observation.epoch;
    check(observation.display===checked.display,"address_changed",409);
    const source=checked.display?{display:checked.display}:{};
    check(epoch===fresh.epoch && (!reservation.addressEpoch || reservation.addressEpoch===epoch),"address_changed",409);
    reservation.addressEpoch=epoch;
    rate(st,"address:send",now,12);
    const packet=await sign(st,site,"address.request",{epoch,fingerprint,room,title,scope,...source},now);
    const {id,exp}=JSON.parse(packet.body);
    st.addressProofs=(st.addressProofs??[]).filter(x=>x.exp>now);
    check(st.addressProofs.length<16,"address_limit",429);
    st.addressProofs.push({id,exp,room,peer,epoch,digest:await hash(packet.body)});
    return {site,peer,packet,id,fingerprint,epoch};
  },clock());
  const {site,peer,packet,id,fingerprint,epoch}=pending;
  const response=await addressPost(ctx,site,packet);
  const ack=await verify(response,home,clock(),{from:site,kind:"address.request.ok",reply:id});
  exactAddressKeys(ack.data,"room request");
  check(await hash(ack.pub)===fingerprint && ack.data.room===room && identifier(ack.data.request),"pin_changed",403);
  return db.change(st=>{
    owner(st);consume(st,ack,clock());
    const current=reservedAddress(st,room);
    check(current.peer===peer && current.addressEpoch===epoch,"invitation_changed",409);
    st.addressProofs=(st.addressProofs??[]).filter(x=>x.id!==id);
    return {pending:true,request:ack.data.request};
  },clock());
}
export function addressProof(s,id,now){
  const proof=s?.directOnly && s.addressProofs?.find(x=>x.id===id && x.exp>now);
  if(proof){
    try{
      const a=reservedAddress(s,proof.room);
      if(a.peer===proof.peer && a.addressEpoch===proof.epoch)return {digest:proof.digest};
    }catch{ /* Return the same result for revoked, absent and expired proofs. */ }
  }
  check(false,"missing",404);
}
async function proveAddress(ctx,p,body){
  const url=origin(p.from)+proofRoot+identifier(p.id);
  // The service never follows a requester-supplied URL. Only a fixed,
  // credential-free GET under the exact platform origin can prove a stamp.
  try{
    const res=await (ctx.fetchProof??fetch)(url,{method:"GET",credentials:"omit",
      redirect:"error",cache:"no-store",referrerPolicy:"no-referrer",signal:AbortSignal.timeout(4500)});
    check(res.status===200 && !res.redirected && (!res.url || res.url===url));
    const doc=await parseBody(res,128);
    exactAddressKeys(doc,"digest");
    check(doc.digest===await hash(body));
  }catch{check(false,"invalid_address_proof",403);}
}
async function verifyDisplay(s,d){
  if(!Object.hasOwn(d,"display"))return;
  const profile=visibleAddress(s);
  check(profile && d.display===await hash(profile.revision),"address_unavailable",404);
}
function requireAddress(s,p){
  check(addressStatus(s).enabled && s.address.epoch===p.data.epoch &&
    p.data.fingerprint===s.key.kid,"address_unavailable",404);
}
export async function incomingAddress(ctx,input,admit){
  const {db,clock,home}=ctx;
  const {s}=await db.read();
  check(addressStatus(s).enabled,"address_unavailable",404);
  if(input.op==="discover"){
    exactAddressKeys(input,Object.hasOwn(input,"display")?"op site nonce display":"op site nonce");
    await verifyDisplay(s,input);
    const to=origin(input.site);
    check(to!==home,"own_invite");
    return sign(s,to,"address.identity",{epoch:s.address.epoch,...(input.display?{display:input.display}:{})},clock(),identifier(input.nonce));
  }
  exactAddressKeys(input,"body sig");
  const p=await verify(input,home,clock(),{kind:"address.request"});
  const d=p.data,pin=await hash(p.pub);
  exactAddressKeys(d,"epoch fingerprint room title scope"+(Object.hasOwn(d,"display")?" display":""));
  await verifyDisplay(s,d);
  check(JSON.stringify(p)===input.body && identifier(d.room) && bounded(d.title,60)===d.title &&
    !/[\r\n\t]/.test(d.title) && ["post","negotiate"].includes(d.scope),"bad_invitation");
  requireAddress(s,p);
  // Spend a separate, durable public ingress budget BEFORE any read back.
  // Failed proofs cannot consume slots in the private invitation inbox.
  await db.change(async st=>{
    const now=clock();
    requireAddress(st,p);
    await verifyDisplay(st,d);
    const list=(st.addressAttempts??[]).filter(x=>x.until>now);
    check(!list.some(x=>x.id===p.id) && p.exp>now,"replayed_or_expired",409);
    check(list.length<12 && list.filter(x=>x.site===p.from || x.pin===pin).length<3,"invitation_busy",429);
    list.push({id:p.id,site:p.from,pin,until:Math.max(now+60000,p.exp)});
    st.addressAttempts=list;
  },clock());
  await proveAddress(ctx,p,input.body);
  return db.change(async st=>{
    const now=clock();
    requireAddress(st,p);
    await verifyDisplay(st,d);
    check(st.addressAttempts?.some(x=>x.id===p.id) && p.exp>now,"replayed_or_expired",409);
    const card=admit(st,p,pin,now);
    return sign(st,p.from,"address.request.ok",{room:d.room,request:card.request},now,p.id);
  },clock());
}
