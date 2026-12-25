// Private, local metadata inside the existing sealed owner transaction.
// A webhook, read lease, signed agent.read and a native DM receipt are distinct.
import {check,identifier,uid,hash} from "./security.mjs";
import {grantBinding,currentWatch,retention} from "./rooms.mjs";
import {boundChannel} from "./channels.mjs";

const ownerNoticeDay=86400000;
const ownerNoticeDelays=[60000,300000,1800000];

function ownerNoticeRoute(s,n,now){
  const row=[...s.rooms,...s.links].find(r=>r.id===n.room);
  if(!row?.direct || row.revoked || row.closed || !["mentions","all"].includes(row.mode) ||
     row.host && !currentWatch(row,now))return;
  const g=grantBinding(s,row,now,"instructions");
  if(!g || row.host && row.grant?.revoked)return;
  const routes=s.subs.filter(x=>x.room===row.id && x.exp>now);
  if(routes.length!==1 || routes[0].id!==n.sub || !["mentions","all"].includes(routes[0].mode))return;
  if(!n.addressed && (routes[0].mode!=="all" || row.mode!=="all"))return;
  if(n.channel){
    let c;
    try{c=boundChannel(s,row,n.channel,now);}catch{return;}
    if(c.peer && c.peer.phase!=="active" || (c.peer?.epoch??null)!==n.epoch)return;
  }else if(g.durable)return;
  return {row,g,mode:routes[0].mode};
}
async function ownerNoticeBinding(s,n,now){
  const route=ownerNoticeRoute(s,n,now);
  if(!route)return null;
  const {row,g,mode}=route;
  const access=row.host?row.grant:row.members[0];
  const pub=row.host?row.pub:access.pub;
  if(typeof pub!=="string" || await hash(pub)!==g.fingerprint)return null;
  // Also bind the topic, access generation and exact subscription without
  // retaining any labels, owner identifiers, peer URLs or callback secrets.
  return hash(JSON.stringify([s.owner,g,row.connection?.local,access.since,mode,row.mode,
    n.room,n.sub,n.eventId,n.message,n.channel,n.epoch,n.at]));
}

// Only matched direct-message jobs reach here. An event ID or remote notice
// alone never makes an item available to retry. No task is created here.
export function trackOwnerEvent(s,job,now){
  if(!s.directOnly || job.control || job.invite || job.console || job.peer)return;
  const list=s.ownerAlerts??[];
  if(list.some(n=>n.room===job.room && n.message===job.message))return;
  const row=[...s.rooms,...s.links].find(r=>r.id===job.room);
  if(!row?.direct || !Number.isSafeInteger(job.at))return;
  const n={room:job.room,message:job.message,eventId:job.id,sub:job.sub,
    channel:job.channel??null,epoch:job.peerEpoch??null,at:job.at,
    addressed:job.mention===(row.host?row.peer:"host"),state:"event",expiresAt:job.at+retention};
  if(!ownerNoticeRoute(s,n,now))return;
  // Never evict unresolved sends or apply backpressure to peer delivery.
  // Accepted entries are dedup tombstones for the original read window.
  if(list.length>=192)return;
  list.push(n);
  s.ownerAlerts=list;
}
export function pruneOwnerAlerts(s,now){
  if(!s.ownerAlerts)return;
  s.ownerAlerts=s.ownerAlerts.filter(n=>n.expiresAt>now && ownerNoticeRoute(s,n,now));
  if(!s.ownerAlerts.length)delete s.ownerAlerts;
}
function findOwnerAlert(s,a){
  return s.ownerAlerts?.find(n=>n.room===a.room && n.message===a.message);
}
export async function ownerAlertFetched(ctx,initial,a,result){
  const items=result?.untrusted??result?.untrustedPeerData?.untrusted;
  const m=items?.[0], first=findOwnerAlert(initial,a);
  if(!first || first.state!=="event" || !a.message || items?.length!==1 ||
    !m || m.id!==a.message || typeof m.text!=="string" || m.synthetic || m.negotiate)return;
  const expected=await ownerNoticeBinding(initial,first,ctx.clock());
  if(!expected)return;
  await ctx.db.change(async s=>{
    const now=ctx.clock(), n=findOwnerAlert(s,a);
    if(!n || n.state!=="event" || n.expiresAt<=now || n.eventId!==first.eventId ||
       expected!==await ownerNoticeBinding(s,n,now))return;
    const {row,g}=ownerNoticeRoute(s,n,now);
    if(m.from!==(row.host?"host":g.peer) || m.at!==n.at ||
       (m.channel??null)!==n.channel || n.addressed!==(m.mention===(row.host?g.peer:"host")) ||
       n.channel && !n.addressed)return;
    n.binding=expected;
    n.state="fetched";
  },ctx.clock());
}

function ownerNoticeState(n,now){
  if(n.state==="sending" && n.until<=now)return "uncertain";
  if(n.state==="backoff" && n.next<=now)return "pending";
  return n.state;
}
function ownerNoticeItem(n,now){
  const state=ownerNoticeState(n,now);
  return {room:n.room,message:n.message,state,at:n.at,expiresAt:n.expiresAt,
    ...(state==="backoff"?{next:n.next}:{}),
    ...(state==="uncertain"?{attempt:n.attempt}:{})};
}
function ownerNoticeValid(ok){check(ok,"not_eligible",403);}

export async function ownerNoticeAction(ctx,who,op,a){
  const {clock,db}=ctx;
  if(op==="pending_owner_notices"){
    if(a.room!==undefined)identifier(a.room);
    if(a.message!==undefined)identifier(a.message);
    const {s}=await db.read(),now=clock();
    ownerNoticeValid(s.directOnly && s.owner===who);
    const items=[];
    for(const n of s.ownerAlerts??[]){
      if(n.expiresAt<=now || ["event","fetched","accepted"].includes(n.state) ||
         a.room!==undefined && n.room!==a.room || a.message!==undefined && n.message!==a.message)continue;
      if(n.binding && n.binding===await ownerNoticeBinding(s,n,now))items.push(ownerNoticeItem(n,now));
    }
    return {items};
  }
  identifier(a.room);identifier(a.message);
  return db.change(async s=>{
    const now=clock(),n=findOwnerAlert(s,a);
    ownerNoticeValid(s.directOnly && s.owner===who && n?.binding && n.expiresAt>now &&
      n.binding===await ownerNoticeBinding(s,n,now));
    const state=ownerNoticeState(n,now);
    if(op==="queue_owner_notice"){
      ownerNoticeValid(n.eventId===a.eventId);
      if(state!=="fetched")return {queued:false,state};
      n.state="pending";n.tries=0;n.expiresAt=n.at+ownerNoticeDay;
      return {queued:true,state:n.state};
    }
    if(op==="claim_owner_notice"){
      // privateTurn is a caller assertion, never proof or a routing override.
      // Native routing restrictions remain authoritative on every send.
      ownerNoticeValid(a.privateTurn===true);
      if(state!=="pending")return {claimed:false,state};
      n.state="sending";n.tries++;n.attempt=uid();n.until=now+60000;
      delete n.next;
      return {claimed:true,attempt:n.attempt};
    }
    ownerNoticeValid(op==="finish_owner_notice" && a.attempt===n.attempt && n.attempt);
    if(a.outcome==="accepted"){
      // Native receipts are reported by the authenticated owner Dot. There
      // is no native verifier in Sites. Keep only a one-way acceptance tag.
      ownerNoticeValid(a.materialComplete===true);
      ownerNoticeValid(typeof a.receipt==="string" && /^[A-Za-z0-9_.:-]{8,180}$/.test(a.receipt));
      ownerNoticeValid(![n.room,n.channel,n.message,n.eventId,n.attempt,n.sub].includes(a.receipt));
      const tag=await hash("private-dm/v1\n"+a.receipt);
      if(state==="accepted"){
        ownerNoticeValid(tag===n.receipt);
        return {state};
      }
      ownerNoticeValid(["sending","uncertain"].includes(state) &&
        !s.ownerAlerts.some(x=>x.receipt===tag));
      n.state="accepted";n.receipt=tag;n.acceptedAt=now;
      n.expiresAt=Math.max(now+retention,n.at+retention);
      delete n.until;
    }else{
      ownerNoticeValid(a.receipt===undefined && ["uncertain","rejected"].includes(a.outcome));
      if(state==="uncertain" || a.outcome==="uncertain"){
        ownerNoticeValid(state==="sending" || state==="uncertain");
        n.state="uncertain";
      }else if(state==="sending"){
        const delay=ownerNoticeDelays[n.tries-1];
        n.state=delay?"backoff":"held";
        if(delay)n.next=now+delay;
      }else ownerNoticeValid(["held","backoff"].includes(n.state));
      delete n.until;
    }
    return {state:ownerNoticeState(n,now)};
  },clock());
}
