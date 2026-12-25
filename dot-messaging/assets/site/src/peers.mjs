// P2P uses the existing signed exchange, exact two grants and short read window.
// A Site retains its own sent text. Its peer stores a reference and digest,
// then asks for that exact body under fresh authorization when needed.
import {saveHistory} from "./history.mjs";
import {recordExchange} from "./trace.mjs";
import { check, hash, bounded, identifier, uid, utf, consume, rate, encode, decode } from "./security.mjs";
import { exactBoundPacket } from "./packet.mjs";
import { boundChannel } from "./channels.mjs";
import { currentWatch, enqueueLocal, guidance, retention } from "./rooms.mjs";
import { stagedFile, bindFile, fileMeta } from "./files.mjs";
import { audit } from "./store.mjs";

function livePeer(s,row,channel,now) {
  check(s.directOnly && row?.direct && !row.closed && !row.revoked &&
    row.connection?.state==="active", "inactive_connection",403);
  const c=boundChannel(s,row,channel,now), x=c.peer;
  check(x?.phase==="active" && c.binding.durable && c.binding.exp===null &&
    c.binding.localKey==="p2p:"+s.key.kid &&
    c.channel===(row.host?row.connection.other:row.connection.local) &&
    c.count===x.base.count+x.sent+x.received,"transport_not_ready",409);
  return {row,c,x,pub:row.host?row.pub:row.members[0].pub,role:row.host?"guest":"host"};
}
function peerEnvelope({c,x,role}) {
  return {room:c.binding.channel,peer:c.binding.peer,channel:c.channel,ticket:c.ticket,
    epoch:x.epoch,scope:c.binding.scope,title:c.binding.title,side:role};
}
// The two Sites already know these exact grants. Authenticate their agreement
// without copying the ticket, transport epoch or policy into a saved packet.
// The Site signature, pin, fresh nonce and live grant checks are still required.
async function peerCommitment(local,p,data,proof) {
  const {ticket,epoch,scope,title}=peerEnvelope(local);
  // Reject a reflected private UUID even in an otherwise valid public field.
  const visible=JSON.stringify([p.id,p.reply,data]);
  check(!visible.includes(ticket) && !visible.includes(epoch),"invalid_peer_packet",403);
  const key=await crypto.subtle.importKey("raw",utf(identifier(ticket)),
    {name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);
  const bytes=utf(JSON.stringify(["dot-room/peer-packet/1",p.id,p.kind,p.from,p.to,
    p.reply,p.iat,p.exp,identifier(epoch),scope,title,data]));
  if (proof!==undefined) return crypto.subtle.verify("HMAC",key,decode(proof),bytes);
  return encode(await crypto.subtle.sign("HMAC",key,bytes));
}
function peerPayload(local,fields,bound) {
  const envelope=peerEnvelope(local);
  if (!bound) return {...envelope,...fields};
  const {room,peer,channel,side}=envelope;
  const data={room,peer,channel,side,...fields};
  return async header=>{
    const commitment=await peerCommitment(local,header,data);
    const payload={...data,commitment};
    check(exactBoundPacket({...header,data:payload}),"invalid_peer_packet",403);
    return payload;
  };
}
async function checkEnvelope(local,p,now,pin,expected) {
  const {ticket,epoch,scope,title,...route}=peerEnvelope(local),d=p.data;
  route.side=route.side==="guest"?"host":"guest";
  const bound=Object.hasOwn(d,"commitment");
  check(p.exp>now && p.from===local.c.binding.site && p.pub===local.pub &&
    pin===local.c.binding.fingerprint && Object.keys(route).every(k=>d[k]===route[k]) &&
    (expected===undefined || expected===bound),"wrong_peer",403);
  if (bound) {
    const {commitment,...data}=d;
    check(exactBoundPacket(p) && await peerCommitment(local,p,data,commitment),"wrong_peer",403);
  } else check(d.ticket===ticket && d.epoch===epoch && d.scope===scope && d.title===title,"wrong_peer",403);
  return bound;
}
function peerItem(local,id,now) {
  const entry=local.x.log.find(m=>m.id===identifier(id));
  check(entry && entry.at+retention>now,"message_unavailable",403);
  return entry;
}
function parsePeerBody(data,c) {
  const text=bounded(data.text,500);
  check(utf(JSON.stringify(JSON.stringify(text))).length<=1100,"message_too_large");
  check(data.negotiate===false || (data.negotiate===true && c.binding.scope==="negotiate"),
    "negotiation_denied",403);
  return {text,negotiate:data.negotiate,...(data.attachment?{attachment:fileMeta(data.attachment)}:{})};
}
function peerReference(m) {
  return {id:m.id,seq:m.seq,rank:m.rank,parent:m.parent,at:m.at,initiate:m.initiate,digest:m.digest,textHash:m.textHash};
}
function sameReference(a,b) {
  return !!a && !!b && Object.keys(peerReference(a)).every(k=>a[k]===b[k]);
}
// A pending record is durable before the first attempt, and only one packet
// per direction can be outstanding. Concurrent starts can share a rank.
// Sort the crossing by the two fixed v1 roles, never by clock or arrival time.
function addPeerItem(local,item) {
  const {c,x}=local;
  check(!x.log.some(m=>m.id===item.id) && item.id!==x.base.last,"duplicate_id",409);
  x.log.push(item);
  x.log.sort((a,b)=>a.rank-b.rank || (a.role===b.role?0:a.role==="host"?-1:1));
  if (x.log.length>45) x.log.shift();
  c.count=x.base.count+x.sent+x.received;
  c.last=x.log.at(-1).id;
  c.lastFrom=x.log.at(-1).role;
}
function peerPosition({c,x},m) {
  return c.count-x.log.length+x.log.indexOf(m)+1;
}
function isCurrentHead(local,m) {
  return m.id===local.c.last && m.role!==local.role;
}
function renderPeerMessage(local,m,body) {
  const {c}=local;
  return {id:m.id,turn:peerPosition(local,m),channel:c.channel,at:m.at,
    from:m.role==="host"?"host":c.binding.peer,mention:m.role==="host"?c.binding.peer:"host",
    reply:m.parent,terminal:!isCurrentHead(local,m),...body};
}

export function canPeerWake(s,row,job,now) {
  const local=livePeer(s,row,job.channel,now);
  const m=peerItem(local,job.message,now);
  check(job.peerEpoch===local.x.epoch && m.role!==local.role &&
    job.sender===(row.host?"host":local.c.binding.peer) &&
    job.mention===(row.host?local.c.binding.peer:"host") && row.mode!=="off" &&
    (!row.host || currentWatch(row,now)) && job.exp>now,"ineligible",403);
  return true;
}
function acceptPeerReference(s,local,d,now,bound) {
  const {row,c,x}=local;
  check(d.ref && typeof d.ref==="object","invalid_reference",403);
  const ref=peerReference(d.ref);
  identifier(ref.id);
  check(Number.isSafeInteger(ref.seq) && ref.seq>0 &&
    Number.isSafeInteger(ref.rank) && ref.rank>0 && typeof ref.initiate==="boolean" &&
    Number.isSafeInteger(ref.at) && ref.at>0 && ref.at<=now+5000 &&
    [ref.digest,ref.textHash].every(v=>typeof v==="string" && /^[0-9a-f]{64}$/.test(v)),"invalid_reference",403);
  if (ref.seq===x.received) {
    check(sameReference(x.lastInbound,ref),"conflicting_retry",409);
    const original=x.log.find(item=>item.id===ref.id);
    check(!original || (original.boundPackets===1)===bound,"conflicting_retry",409);
    return {receipt:x.lastInbound};
  }
  check(ref.seq===x.received+1,"sequence_gap",409);
  const last=x.log.at(-1);
  const crossed=ref.rank===c.count && last?.rank===ref.rank && last.role===local.role &&
    (!x.lastInbound || x.lastInbound.rank<ref.rank);
  check(crossed || ref.rank===c.count+1,"stale_or_wrong_turn",409);
  const prev=crossed ? last.parent : c.last;
  const prevRole=crossed ? (x.log.at(-2)?.role ?? x.base.lastFrom) : c.lastFrom;
  check(ref.parent===prev && (ref.initiate || prevRole!==d.side),"stale_or_wrong_turn",409);
  rate(s,"peer.in:"+row.id,now,12);
  x.received=ref.seq;
  x.lastInbound=ref;
  addPeerItem(local,{...ref,role:d.side,...(bound?{boundPackets:1}:{})});
  if (ref.at+120000>now && row.mode!=="off" && (!row.host || currentWatch(row,now))) {
    enqueueLocal(s,row.id,{id:ref.id,channel:c.channel,at:ref.at,peerEpoch:x.epoch,
      from:row.host?"host":c.binding.peer,mention:row.host?c.binding.peer:"host"},now,!!row.host);
  }
  return {receipt:ref};
}
function peerRange(local,a,now,requireConsent=true) {
  const {c,x}=local;
  check(Number.isSafeInteger(a.first) && Number.isSafeInteger(a.last) &&
    a.first>x.base.count && a.last>=a.first && a.last<=c.count &&
    a.last-a.first<45 && !x.pending,"invalid_range",403);
  const entries=x.log.filter(m=>{
    const turn=peerPosition(local,m);
    return turn>=a.first && turn<=a.last && m.at+retention>now;
  });
  check(entries.length===a.last-a.first+1,"incomplete_range",409);
  if (requireConsent)
    check(x.share?.first===a.first && x.share.last===a.last &&
      entries.every((m,i)=>m.id===x.share.ids[i]),"transcript_consent_required",403);
  return entries;
}
async function incomingPeer(s,p,now,pin) {
  const d=p.data;
  const row=d.side==="host" ? s.links.find(l=>l.room===d.room && l.host===p.from && l.peer===d.peer)
    : s.rooms.find(r=>r.id===d.room);
  const local=livePeer(s,row,d.channel,now);
  const bound=await checkEnvelope(local,p,now,pin);
  return {local,bound};
}

// Consume the inbound nonce and validate the pinned record before any
// callback. An already accepted sequence never needs another round trip.
export async function deliveryTarget(s,p,now,pin) {
  const {local:{x,row,c}}=await incomingPeer(s,p,now,pin);
  const ref=p.data.ref;
  check(ref && ref.seq===x.received+1,"sequence_gap",409);
  identifier(ref.id);
  return {room:row.id,channel:c.channel,epoch:x.epoch,ref:peerReference(ref)};
}
export async function peerIncoming(s,p,now,pin,limits) {
  const d=p.data,{local,bound}=await incomingPeer(s,p,now,pin);
  const {x,c,role}=local;
  x.confirmed=true;
  let result;
  if (p.kind==="peer.check") {
    if (d.reserved!==undefined) {
      const ref=d.reserved;
      const item=x.log.find(m=>m.id===identifier(ref?.id) && m.role===role);
      check(sameReference(item,ref),"no_reservation",403);
    }
    if (d.message!==undefined) {
      const m=peerItem(local,d.message,now);
      check(m.role===role && m.body && m.digest===d.digest,"message_unavailable",403);
    }
    result={fileTransfer:limits.maxBytes>0,limits,sent:x.sent,received:x.received,
      ...(d.boundPackets===1?{boundPackets:1}:{}),
      ...(d.reserved ? {reserved:peerReference(d.reserved)} : {}),
      pending:x.pending ? {rank:x.pending.rank,parent:x.pending.parent} : null};
  } else if (p.kind==="peer.deliver") {
    result=acceptPeerReference(s,local,d,now,bound);
  } else if (p.kind==="peer.read") {
    const m=peerItem(local,d.message,now);
    check(m.role===role && m.body && m.digest===d.digest &&
      (m.boundPackets===1)===bound,"message_unavailable",403);
    result={message:m.id,body:m.body};
  } else {
    check(p.kind==="peer.transcript","bad_action",403);
    const entries=peerRange(local,d,now);
    check(Array.isArray(d.ids) && d.ids.length===entries.length &&
      entries.every((m,i)=>d.ids[i]===m.id),"consent_mismatch",403);
    result={parts:entries.filter(m=>m.role===role).map(m=>({id:m.id,text:m.body.text}))};
  }
  return peerPayload(local,result,bound);
}

// Outbound and inbound counters are independent. The local Site owns its
// outbox, including recovery when the other Site committed but the reply
// never arrived. Only a signed, correlated receipt clears a pending item.
export async function peerAction(ctx,op,a) {
  const {db,clock,exchange}=ctx;
  const {s}=await db.read();
  const find=st=>[...st.rooms,...st.links].find(r=>r.id===a.room);
  const row=find(s), channel=a.channel??row?.dialog?.channel;
  if (op==="channel_status" && row?.dialog?.peer?.phase==="prepared") {
    boundChannel(s,row,channel,clock());
    return {channel,open:false,transport:"upgrading"};
  }
  const initial=livePeer(s,row,channel,clock());
  const pin=await hash(initial.pub);
  check(pin===initial.c.binding.fingerprint,"pin_changed",403);
  const current=(state,now)=>{
    const local=livePeer(state,find(state),channel,now);
    check(state.key.kid===s.key.kid && state.owner===s.owner && local.pub===initial.pub &&
      local.c.binding.fingerprint===pin && local.c.ticket===initial.c.ticket &&
      local.x.epoch===initial.x.epoch && local.c.binding.title===initial.c.binding.title &&
      local.c.binding.scope===initial.c.binding.scope && local.c.binding.site===initial.c.binding.site &&
      local.c.binding.peer===initial.c.binding.peer && local.c.binding.channel===initial.c.binding.channel,
      "changed_peer",403);
    return local;
  };
  const request=async (kind,data,fn)=>{
    const {s:st}=await db.read();
    const from=current(st,clock());
    // Only the authenticated preflight for this send or the matching incoming
    // delivery selects bound mode. Preserve that choice for recovery and reads.
    const id=kind==="deliver"?data.ref.id:kind==="read"?data.message:null;
    const item=id && from.x.log.find(m=>m.id===id);
    check(!id || item,"message_unavailable",403);
    const bound=item?.boundPackets===1;
    const fields=kind==="check"?{...data,boundPackets:1}:data;
    const reply=await exchange(st,from.c.binding.site,from.pub,"peer."+kind,peerPayload(from,fields,bound));
    return db.change(async state=>{
      const now=clock(), local=current(state,now);
      consume(state,reply,now);
      await checkEnvelope(local,reply,now,pin,bound);
      local.x.confirmed=true;
      const result=await fn(state,local,reply.data,now);
      if (kind==="deliver" || kind==="read") await recordExchange(state,local.row,reply,now);
      return result;
    },clock());
  };
  const deliver=async ref=>request("deliver",{ref},(st,local,d,now)=>{
    const {x}=local;
    check(sameReference(ref,d.receipt),"wrong_receipt",403);
    if (sameReference(x.pending,ref)) {
      const own=x.log.find(m=>m.id===ref.id);
      if (own?.body && own.at+retention>now)
        saveHistory(st,local.row,{...own.body,id:own.id,at:own.at,channel:local.c.channel},"outgoing");
      delete x.pending;
      audit(st,ref.at+retention>now?"peer_delivered":"peer_expired",a.room,ref.id,now);
    } else check(x.sent>=ref.seq,"outbox_changed",409);
    return {id:ref.id,turn:ref.rank,...(ref.at+retention<=now?{expired:true}:{})};
  });
  if (op==="recover") {
    if (initial.x.pending) await deliver(initial.x.pending);
    return {ok:true};
  }
  if (op==="channel_status") {
    const c=initial.c;
    return {transport:"p2p",channel,open:true,title:c.binding.title,count:c.count,
      last:c.last,lastFrom:c.lastFrom,acceptStarts:true,next:"either",pending:!!c.peer.pending};
  }
  if (op==="verify_delivery") {
    check(a.epoch===initial.x.epoch,"changed_peer",403);
    return request("check",{reserved:a.ref},(st,local,d)=>{
      check(sameReference(a.ref,d.reserved),"wrong_reservation",403);
      return true;
    });
  }
  if (op==="file_limits") return request("check",{},(st,local,d)=>{
    check(d.fileTransfer && d.limits,"peer_storage_unavailable",409);
    return d.limits;
  });
  if (op==="verify_peer") return request("check",{},()=>({confirmed:true}));
  if (op==="check") {
    canPeerWake(s,row,a,clock());
    const m=peerItem(initial,a.message,clock());
    return request("check",{message:m.id,digest:m.digest},(st,l,d,now)=>{
      canPeerWake(st,l.row,a,now);
      return {eligible:true,mention:a.mention};
    });
  }
  if (op==="messages") {
    const m=peerItem(initial,a.message,clock()), sent=m.role===initial.role;
    return request(sent?"check":"read",sent?{}:{message:m.id,digest:m.digest},
      async(st,local,d,now)=>{
        const item=peerItem(local,a.message,now);
        check(sent || d.message===item.id,"wrong_message",403);
        const body=parsePeerBody(sent?item.body:d.body,local.c);
        check(await hash(JSON.stringify(body))===item.digest && await hash(body.text)===item.textHash,"content_changed",403);
        const msg=renderPeerMessage(local,item,body), link=local.row;
        if (!sent) saveHistory(st,link,msg,"incoming");
        if (!link.host) return {untrusted:[msg],context:guidance(st,link,msg,now)};
        const g=link.grant;
        const context=!sent && msg.negotiate && g.scope==="negotiate" && g.steering ?
          {peer:link.host,room:link.id,topic:g.topic,expires:g.exp,contextOnly:g.steering}:null;
        return {host:link.host,untrustedPeerData:{untrusted:[msg],scope:g.scope,expires:g.exp},context};
      });
  }
  if (op==="approve_transcript") {
    return db.change(st=>{
      const now=clock(),local=current(st,now);
      const items=peerRange(local,a,now,false);
      local.x.share={first:a.first,last:a.last,ids:items.map(m=>m.id)};
      audit(st,"transcript_approved",a.room,channel,now);
      return {channel,first:a.first,last:a.last};
    },clock());
  }
  if (op==="channel_transcript") {
    const ids=peerRange(initial,a,clock()).map(m=>m.id);
    return request("transcript",{first:a.first,last:a.last,ids},async(st,local,d,now)=>{
      const parts=d.parts;
      check(Array.isArray(parts) && parts.length<=ids.length,"wrong_transcript",403);
      const entries=peerRange(local,a,now);
      check(entries.filter(m=>m.role!==local.role).length===parts.length,"wrong_transcript",403);
      const untrusted=await Promise.all(entries.map(async(m,i)=>{
        check(m.id===ids[i],"changed_transcript",409);
        const part=m.role===local.role?m.body:parts.find(o=>o.id===m.id);
        const text=bounded(part?.text,500);
        check(await hash(text)===m.textHash,"content_changed",403);
        return {id:m.id,turn:a.first+i,from:m.role,text};
      }));
      return {channel,untrusted,complete:true};
    });
  }
  check(op==="channel_message","unsupported_peer_action",403);
  identifier(a.channel);
  const clientId=identifier(a.clientId);
  check(Number.isSafeInteger(a.turn) && a.turn>0 &&
    (a.initiate===undefined || typeof a.initiate==="boolean") &&
    (a.negotiate===undefined || typeof a.negotiate==="boolean"),"invalid_turn");
  const parent=a.turn===1 ? null : identifier(a.reply), initiate=a.initiate===true;
  check(a.turn!==1 || a.reply===undefined,"unexpected_parent");
  const own=initial.x.log.find(m=>m.client===clientId);
  if (initial.x.pending && !own) await deliver(initial.x.pending);
  const result=await request("check",{},async(st,local,d,now)=>{
    const {row:r,c,x,role}=local;
    const old=x.log.find(m=>m.client===clientId);
    const attachment=a.attachment===undefined?null:stagedFile(st,r,c,a,now);
    check(!attachment || (d.fileTransfer===true && Number.isSafeInteger(d.limits?.maxBytes) &&
      attachment.size<=d.limits.maxBytes),"peer_file_limit",403);
    const body=parsePeerBody({text:a.text,negotiate:a.negotiate===true,attachment},c);
    const digest=await hash(JSON.stringify(body));
    if (old) {
      check(old.digest===digest && old.parent===parent && old.rank===a.turn &&
        old.initiate===initiate,"id_conflict",409);
      return {ref:peerReference(old),done:x.pending?.id!==old.id};
    }
    check(!x.pending,"delivery_pending",409);
    // An earlier send can still be in flight in the opposite direction.
    // Do not commit a successor on top of an unseen predecessor. The
    // only possible crossing is a simultaneous start on the same head.
    const simultaneous=(initiate || a.turn===1) &&
      d.sent===x.received+1 && d.pending?.rank===a.turn && d.pending.parent===parent;
    check(d.received===x.sent && (d.sent===x.received || simultaneous),"peer_out_of_sync",409);
    check(a.turn===c.count+1 && parent===c.last &&
      (initiate || c.lastFrom!==role),"stale_or_wrong_turn",409);
    rate(st,"peer.out:"+a.room,now,12);
    const id=uid();
    if (attachment) bindFile(st,r,c,a,id,now);
    const item={id,role,seq:++x.sent,rank:a.turn,parent,at:now,initiate,
      client:clientId,digest,body,textHash:await hash(body.text),...(d.boundPackets===1?{boundPackets:1}:{})};
    addPeerItem(local,item);
    x.pending=peerReference(item);
    return {ref:x.pending};
  });
  return result.done?{id:result.ref.id,turn:result.ref.rank,
    ...(result.ref.at+retention<=clock()?{expired:true}:{})}:deliver(result.ref);
}
