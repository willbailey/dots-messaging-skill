import { check, uid, identifier, bounded, utf, decode, encode, rate, consume, hash } from "./security.mjs";
import { inlinePng } from "./png.mjs";
import { audit } from "./store.mjs";
import { getRoom, getLink, visible, retention } from "./rooms.mjs";
import { boundChannel } from "./channels.mjs";

// A transfer capability grants one direction on one file. Never put it in
// the channel message, signed peer request, event, transcript or public URL.
export const chunkBytes=192*1024;
const fileRoot="dm-file-v1/";
export const pullsPerMinute=240;
// The read window intersects at most 16 different one-minute buckets.
// This is an outer transport bound, not a promise of available disk or time.
export function fileBounds(ctx) {
  const ceiling=(Math.ceil(retention/60000)+1)*pullsPerMinute*chunkBytes;
  const configured=Number(ctx.fileMax??ceiling);
  // Invalid file settings disable transfers without interrupting text.
  const enabled=ctx.bucket && Number.isSafeInteger(configured) && configured>0;
  return {chunkBytes,partsPerMinute:pullsPerMinute,readWindowMs:retention,
    maxBytes:enabled?Math.min(configured,ceiling):0};
}
function matchFileBounds(ctx,other) {
  const limits=fileBounds(ctx);
  if (!other) return {...limits,negotiated:false};
  check(other.chunkBytes===chunkBytes && other.readWindowMs===retention &&
    Number.isSafeInteger(other.partsPerMinute) && other.partsPerMinute>0 &&
    Number.isSafeInteger(other.maxBytes) && other.maxBytes>=0,"incompatible_file_limits",409);
  return {...limits,negotiated:true,partsPerMinute:Math.min(limits.partsPerMinute,other.partsPerMinute),
    maxBytes:Math.min(limits.maxBytes,other.maxBytes)};
}
function enforceFileBounds(size,limits) {
  check(limits.maxBytes>0 && size<=limits.maxBytes,"file_exceeds_transfer_window",413);
}
// Cancelling an upload ends peer pulls but preserves an explicitly kept
// owner copy. Cancelling a download invalidates its local helper tickets.
// A sender cannot erase any copy already saved by the recipient.
export function cancelAttachment(s,a,now) {
  const row=localFileRow(s,identifier(a.room));
  const c=boundChannel(s,row,identifier(a.channel),now);
  const id=identifier(a.attachment);
  const live=f=>f.room===row.id && f.channel===c.channel && f.attachment===id;
  const previous=s.files??[];
  s.files=previous.filter(f=>!live(f));
  const kept=s.keptFiles?.find(f=>live(f) && f.remote);
  if (kept) {
    kept.remote=false;
    kept.cancelled=true;
  }
  const offer=c.offer?.attachment===id;
  if (offer) c.offer={turn:c.offer.turn,message:c.offer.message};
  if (offer || kept || previous.length!==s.files.length) audit(s,"attachment_cancelled",row.id,id,now);
  return {cancelled:true};
}
function fileName(name) {
  check(bounded(name,180)===name && !/[\p{Cc}\p{Bidi_Control}\\/:]/u.test(name) &&
    name!=="." && name!=="..","invalid_filename");
  return name;
}
export function fileMeta(a) {
  check(a && Number.isSafeInteger(a.size) && a.size>=0 &&
    typeof a.sha256==="string" && /^[0-9a-f]{64}$/.test(a.sha256),"invalid_file");
  // MIME is an untrusted hint. Only known labels can travel on the wire.
  // Unknown formats still use the same opaque attachment transfer.
  return {attachment:identifier(a.attachment),name:fileName(a.name),size:a.size,sha256:a.sha256,
    ...(["image/png","text/plain","application/pdf","application/octet-stream"].includes(a.mime)?{mime:a.mime}:{})};
}
function fileParts(f) { return Math.max(1,Math.ceil(f.size/chunkBytes)); }
function expectedPart(f,index) {
  check(Number.isSafeInteger(index) && index>=0 && index<fileParts(f),"invalid_index");
  return Math.min(chunkBytes,f.size-index*chunkBytes);
}
export async function rawHash(bytes) {
  const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
  return Array.from(digest,x=>x.toString(16).padStart(2,"0")).join("");
}
function localFileRow(s,room) {
  return s.links.some(l=>l.id===room)?getLink(s,room):getRoom(s,room);
}

// Kept originals are a separate owner-only index inside the sealed local
// state. They neither count as in-flight transfers nor copy message text.
// Channel/ticket identify the two approvals. Transport epochs can change
// during a same-grant migration; a new grant never inherits these rights.
const keptCount=64, keptBytes=1024*1024*1024;
function fileGrant(s,c) {
  const b=c.binding;
  return {localKey:s.key.kid,peer:b.peer,peerSite:b.site,fingerprint:b.fingerprint,
    room:b.channel,channel:c.channel,ticket:c.ticket,title:b.title,scope:b.scope,exp:b.exp};
}
function sameFileGrant(s,c,g) {
  const live=fileGrant(s,c);
  return g && Object.keys(live).every(k=>g[k]===live[k]) &&
    (!c.peer || c.peer.phase==="active");
}
function sameOriginal(f,a) {
  return f.room===a.room && f.channel===a.channel && f.message===a.message &&
    f.attachment===a.attachment && f.sha256===a.sha256;
}
function keptOriginal(s,a) {
  return s.keptFiles?.find(f=>sameOriginal(f,a));
}
function sentOriginal(s,a,now) {
  return s.files?.find(f=>f.upload && sameOriginal(f,a) &&
    f.exp>now && !f.token && f.next===fileParts(f));
}
function delayedAvailable(s,kept,now) {
  if (!kept.remote || kept.cancelled) return false;
  try {
    const row=localFileRow(s,kept.room);
    const c=boundChannel(s,row,kept.channel,now);
    return sameFileGrant(s,c,kept.grant);
  } catch { return false; } // Revoked, expired, removed or otherwise closed.
}
function sentGrant(s,a,now) {
  const row=localFileRow(s,a.room), c=boundChannel(s,row,a.channel,now);
  check(!c.peer || (c.peer.phase==="active" && c.peer.pending?.id!==a.message),
    "transport_not_ready",409);
  const kept=keptOriginal(s,a), sent=sentOriginal(s,a,now);
  check(kept ? sameFileGrant(s,c,kept.grant) : sent,"original_unavailable",403);
  check(a.allow!==false || !kept?.remote,"cancel_attachment_required",409);
  if (a.allow===true && kept && !kept.remote) {
    // Adding peer access is a fresh approval for this exact live upload.
    // Neither an owner-only copy nor a stale retry can revive a cancelled key.
    check(!kept.cancelled && sent?.key===kept.key && sent.prefix===kept.prefix,
      "original_unavailable",403);
  }
  return {c,kept,sent,legacyLink:row.host && !c.peer,pub:row.host?row.pub:row.members[0].pub};
}
function prefixDeadline(prefix) {
  return Number(prefix.slice(fileRoot.length).split("/")[0]);
}
export async function retainedAction(ctx,network,op,a) {
  const {db,bucket,clock}=ctx;
  identifier(a.room);
  const {s}=await db.read();
  check(s.directOnly && s.owner,"direct_only",403);
  check(a.allow===undefined || (op==="retain_original" && typeof a.allow==="boolean"),
    "invalid_original_permission");
  if (op==="retained_originals") {
    const items=(s.keptFiles??[]).filter(f=>f.room===a.room).slice(-keptCount)
      .map(f=>({room:f.room,channel:f.channel,message:f.message,attachment:f.attachment,
        name:f.name,size:f.size,sha256:f.sha256,delayed:delayedAvailable(s,f,clock())}));
    return {items};
  }
  for (const k of ["channel","message","attachment"]) identifier(a[k]);
  check(typeof a.sha256==="string" && /^[a-f0-9]{64}$/.test(a.sha256),"invalid_file");
  check(["retain_original","get_original","delete_original"].includes(op),"invalid_operation");
  let grant, verified=false;
  if (op==="retain_original") {
    check(bucket,"attachment_storage_unavailable",503);
    const {c,pub,legacyLink,kept}=sentGrant(s,a,clock());
    grant=fileGrant(s,c);
    check(await hash(pub)===grant.fingerprint,"pin_changed",403);
    // Keeping a private copy never initiates a peer request. Adding
    // delayed retrieval requires fresh signed evidence of current consent.
    if (a.allow===true && !kept?.remote) {
      const proof=await network.channel(legacyLink?"channel_status":"verify_peer",
        {room:a.room,channel:a.channel});
      check(legacyLink ? proof.channel===a.channel && proof.open===true : proof.confirmed===true,
        "peer_unavailable",403);
      verified=true;
    }
  }
  return db.change(st=>{
    const now=clock();
    check(st.directOnly && st.owner===s.owner && st.key.kid===s.key.kid,"changed_identity",403);
    if (op==="retain_original") {
      const {c,kept,sent}=sentGrant(st,a,now);
      check(sameFileGrant(st,c,grant),"changed_grant",403);
      const extend=a.allow===true && !kept?.remote;
      check(!extend || verified,"original_changed",409);
      if (!kept) {
        const originals=(st.keptFiles??=[]);
        check(originals.length<keptCount &&
          originals.reduce((n,x)=>n+x.size,sent.size)<=keptBytes,"original_capacity",429);
        // Never race a bucket collection or resurrect an expired object.
        check(prefixDeadline(sent.prefix)>Math.max(now,st.fileSweepThrough??0),"expired_transfer",403);
        originals.push({...fileMeta(sent),room:a.room,channel:a.channel,message:a.message,
          grant,remote:extend,key:sent.key,prefix:sent.prefix,keptAt:now});
        audit(st,"original_retained",a.room,a.attachment,now);
      } else if (extend) kept.remote=true;
      if (extend) audit(st,"original_shared",a.room,a.attachment,now);
      return {retained:true,delayed:extend || kept?.remote===true};
    }
    const kept=keptOriginal(st,a);
    if (op==="delete_original") {
      check(kept || sentOriginal(st,a,now),"original_unavailable",403);
      // Destroy all local copies of this sealed key before reporting success.
      st.keptFiles=(st.keptFiles??[]).filter(f=>!sameOriginal(f,a));
      st.files=(st.files??[]).filter(f=>!sameOriginal(f,a));
      st.originalTickets=(st.originalTickets??[]).filter(t=>!sameOriginal(t,a));
      audit(st,"original_deleted",a.room,a.attachment,now);
      return {deleted:true};
    }
    // Local retrieval of a kept copy survives revocation or link removal.
    // The private helper gets an expiring capability, never the file key.
    check(bucket && kept,"original_unavailable",403);
    enforceFileBounds(kept.size,fileBounds(ctx));
    rate(st,"new_transfer",now,18);
    const tickets=st.originalTickets=(st.originalTickets??[]).filter(t=>t.exp>now);
    check(tickets.length<32,"transfer_capacity",429);
    const token=uid(), exp=now+600000;
    tickets.push({room:kept.room,channel:kept.channel,message:kept.message,
      attachment:kept.attachment,sha256:kept.sha256,owner:st.owner,kid:st.key.kid,token,exp});
    audit(st,"original_requested",a.room,a.attachment,now);
    return {...fileMeta(kept),origin:st.origin,token,expiresAt:exp,chunkBytes};
  },clock());
}
function privateOriginal(s,a,now) {
  const ticket=s.originalTickets?.find(t=>t.token===a.token && t.attachment===a.attachment);
  if (!ticket) return;
  const kept=keptOriginal(s,ticket);
  check(s.directOnly && ticket.exp>now && ticket.owner===s.owner && ticket.kid===s.key.kid &&
    kept && Object.keys(a).length===3 && Object.hasOwn(a,"index"),"invalid_transfer",403);
  return kept;
}

function currentTransfer(s,a,now) {
  const token=identifier(a.token),id=identifier(a.attachment);
  const f=s?.files?.find(x=>x.token===token && x.attachment===id);
  check(f && f.exp>now,"invalid_transfer",403);
  const row=localFileRow(s,f.room);
  const c=boundChannel(s,row,f.channel,now);
  if (f.delayed) check(sameFileGrant(s,c,f.grant),"changed_grant",403);
  return {row,f};
}
function addTransfer(s,row,c,meta,now,msg,grant) {
  const upload=!msg;
  const deadline=grant ? now+600000 : upload ? now+3600000 : Math.min(msg.at+retention,now+600000);
  const exp=Math.min(c.binding.exp??Infinity,deadline);
  check(exp>now,"expired_transfer",403);
  s.files??=[];
  rate(s,"new_transfer",now,18);
  check(s.files.length<256,"transfer_capacity",429);
  const f={...meta,token:uid(),room:row.id,channel:c.channel,exp,upload};
  if (upload) {
    f.key=encode(crypto.getRandomValues(new Uint8Array(32)));
    f.next=0;
    f.prefix=fileRoot+String(now+3600000+retention).padStart(16,"0")+"/"+meta.attachment+"/";
  } else {
    f.message=msg.id;
    if (grant) Object.assign(f,{delayed:true,grant});
  }
  s.files.push(f);
  audit(s,upload?"attachment_staged":"attachment_requested",row.id,meta.attachment,now);
  return {...meta,origin:s.origin,token:f.token,expiresAt:f.exp,chunkBytes};
}

// A private history record identifies a past incoming offer. It is never
// sufficient evidence of present sender consent. Probe the original pinned
// Site before issuing any ticket beyond the normal live message window.
async function historyAttachment(db,row,c,message,now) {
  const hit=await db.historyItem?.(row.id,identifier(message));
  check(hit && hit.direction==="incoming" && hit.room===row.id && hit.message===message &&
    hit.channel===c.channel && hit.peerSite===c.binding.site &&
    hit.fingerprint===c.binding.fingerprint && hit.attachment &&
    Number.isSafeInteger(hit.at) && hit.at<=now+5000,"attachment_unavailable",403);
  return fileMeta(hit.attachment);
}
function fileRequestData(c,f) {
  return {room:c.binding.channel,peer:c.binding.peer,channel:c.channel,ticket:c.ticket,
    message:f.message,attachment:f.attachment,sha256:f.sha256,
    ...(f.delayed?{retained:true,epoch:c.peer?.epoch??null}:{})};
}
async function confirmHistory(db,row,c,f,now) {
  const meta=await historyAttachment(db,row,c,f.message,now);
  check(JSON.stringify(meta)===JSON.stringify(fileMeta(f)),"attachment_changed",403);
}
async function delayedTicket(ctx,network,s,row,c,message,limits) {
  const {db,clock}=ctx;
  const meta=await historyAttachment(db,row,c,message,clock()), grant=fileGrant(s,c);
  enforceFileBounds(meta.size,limits);
  const pub=row.host?row.pub:row.members[0].pub;
  check(await hash(pub)===grant.fingerprint,"pin_changed",403);
  const f={...meta,message,delayed:true};
  const data=fileRequestData(c,f);
  const proof=await network.fileProbe(s,grant.peerSite,pub,data);
  check(proof.from===grant.peerSite && proof.pub===pub &&
    proof.data.size===meta.size && Object.keys(data).every(k=>proof.data[k]===data[k]),
    "wrong_attachment",403);
  await confirmHistory(db,row,c,f,clock());
  return db.change(st=>{
    const now=clock(), local=localFileRow(st,row.id);
    consume(st,proof,now);
    const live=boundChannel(st,local,c.channel,now);
    check(st.owner===s.owner && sameFileGrant(st,live,grant) &&
      (local.host?local.pub:local.members[0].pub)===pub && live.peer?.epoch===c.peer?.epoch,
      "changed_grant",403);
    return addTransfer(st,local,live,meta,now,{id:message},grant);
  },clock());
}

export async function fileTicket(ctx,network,op,a,guard) {
  const {db,bucket,clock}=ctx;
  check(bucket,"attachment_storage_unavailable",503);
  const {s}=await db.read();
  guard?.(s);
  const row=localFileRow(s,a.room);
  const prior=boundChannel(s,row,a.channel,clock());
  check(!prior.peer || prior.peer.phase==="active","transport_not_ready",409);
  const upload=op==="begin_attachment";
  const remote=prior.peer && (upload || op==="attachment_limits") ?
    await network.peer("file_limits",{room:row.id,channel:a.channel}) : null;
  const limits=matchFileBounds(ctx,remote);
  if (op==="attachment_limits") return limits;
  let peerMsg;
  if (!upload) {
    check(op==="get_attachment","invalid_operation");
    const id=identifier(a.message);
    if (prior.peer) {
      if (!prior.peer.log.some(m=>m.id===id && m.at+retention>clock()))
        return delayedTicket(ctx,network,s,row,prior,id,limits);
      const read=await network.peer("messages",{room:a.room,channel:a.channel,message:id});
      peerMsg=(read.untrusted??read.untrustedPeerData.untrusted)[0];
    } else if (row.host) {
      const read=await network.remote(row.id,"read",{message:id});
      peerMsg=read.untrustedPeerData.untrusted[0];
      if (!peerMsg) return delayedTicket(ctx,network,s,row,prior,id,limits);
    } else if (!row.messages.some(m=>m.id===id && m.at+retention>clock())) {
      return delayedTicket(ctx,network,s,row,prior,id,limits);
    }
  }
  return db.change(st=>{
    const now=clock(), local=localFileRow(st,a.room);
    guard?.(st);
    check(st.key.kid===s.key.kid && st.owner===s.owner,"changed_identity",403);
    const c=boundChannel(st,local,a.channel,now);
    check(prior.ticket===c.ticket && prior.peer?.epoch===c.peer?.epoch,"transport_changed",409);
    if (upload) {
      const meta=fileMeta({...a,attachment:uid()});
      enforceFileBounds(meta.size,limits);
      return addTransfer(st,local,c,meta,now);
    }
    const msg=local.host || c.peer ? peerMsg : visible(local,null,a,now)[0];
    check(msg?.attachment && msg.id===a.message && msg.channel===c.channel &&
      msg.from===(local.host?"host":c.binding.peer) && msg.at+retention>now,
      "attachment_unavailable",403);
    enforceFileBounds(msg.attachment.size,limits);
    return addTransfer(st,local,c,fileMeta(msg.attachment),now,msg);
  },clock());
}
function localUpload(s,row,c,id,now) {
  const f=s.files?.find(x=>x.upload && x.attachment===identifier(id) &&
    x.room===row.id && x.channel===c.channel);
  check(f && f.exp>now && f.next===fileParts(f),"upload_incomplete",403);
  return f;
}
export function stagedFile(s,row,c,a,now) {
  const f=localUpload(s,row,c,a.attachment,now);
  check(!f.message || (f.clientId===a.clientId && f.turn===a.turn),
    "attachment_already_sent",409);
  return fileMeta(f);
}
export function bindFile(s,row,c,a,message,now) {
  const f=localUpload(s,row,c,a.attachment,now);
  check(!f.message || (f.message===message && f.clientId===a.clientId && f.turn===a.turn),
    "attachment_already_sent",409);
  if (!f.message) {
    f.message=identifier(message);
    f.clientId=identifier(a.clientId);
    f.turn=a.turn;
    f.exp=Math.min(now+retention,c.binding.exp??Infinity);
    delete f.token;
  }
}
function partKey(f,index) { return f.prefix+index; }
async function partCipher(f,index,bytes,writing) {
  const key=await crypto.subtle.importKey("raw",decode(f.key),"AES-GCM",false,["encrypt","decrypt"]);
  const iv=writing?crypto.getRandomValues(new Uint8Array(12)):bytes.slice(0,12);
  const params={name:"AES-GCM",iv,additionalData:utf(JSON.stringify([f.channel,f.attachment,f.sha256,index]))};
  if (!writing) return new Uint8Array(await crypto.subtle.decrypt(params,key,bytes.subarray(12)));
  const encrypted=new Uint8Array(await crypto.subtle.encrypt(params,key,bytes));
  const out=new Uint8Array(iv.length+encrypted.length);
  out.set(iv); out.set(encrypted,iv.length);
  return out;
}
async function readStored(bucket,f,index,raw=false) {
  const length=expectedPart(f,index);
  const item=await bucket.get(partKey(f,index));
  check(item,"chunk_unavailable",404);
  const bytes=await partCipher(f,index,new Uint8Array(await item.arrayBuffer()),false);
  check(bytes.length===length,"wrong_length");
  if (raw) return bytes;
  return {index,sha256:await rawHash(bytes),data:encode(bytes)};
}
async function uploadPart(ctx,a,file) {
  const {db,clock,bucket}=ctx;
  const index=a.index,length=expectedPart(file,index);
  check(typeof a.data==="string" && a.data.length===4*Math.ceil(length/3),"bad_chunk");
  const bytes=decode(a.data);
  check(bytes.length===length,"bad_chunk");
  const sha256=await rawHash(bytes);
  if (file.size<=chunkBytes) check(sha256===file.sha256,"digest_mismatch");
  // Reserve the digest before object I/O. A crash can resume this index, but a
  // competing writer cannot replace the chosen bytes or advance twice.
  const retry=await db.change(s=>{
    const {f}=currentTransfer(s,a,clock());
    check(f.upload && index<=f.next,"out_of_order",409);
    if (index<f.next) return true;
    check(!f.pending || f.pending===sha256,"chunk_conflict",409);
    f.pending=sha256;
    return false;
  },clock());
  if (retry) {
    const saved=await readStored(bucket,file,index);
    check(saved.sha256===sha256,"chunk_conflict",409);
  } else {
    await bucket.put(partKey(file,index),await partCipher(file,index,bytes,true));
  }
  return db.change(s=>{
    const {f}=currentTransfer(s,a,clock());
    if (index===f.next) {
      check(f.pending===sha256,"chunk_conflict",409);
      f.next++;
      delete f.pending;
    }
    return {index,sha256};
  },clock());
}
// Signed peer pull from the sender. No caller-selected storage URLs.
// Delayed requests can only use an explicitly retained key and the same
// approval pair. A retained local copy alone never implies peer access.
function peerFile(st,p,now,pin) {
  const d=p.data;
  const row=st.links.find(l=>l.room===d.room && l.peer===d.peer &&
    l.host===p.from && l.pub===p.pub) ?? getRoom(st,d.room);
  const c=boundChannel(st,row,d.channel,now);
  check(p.exp>now && c.binding.site===p.from && c.binding.peer===d.peer &&
    c.binding.channel===d.room && c.binding.fingerprint===pin &&
    (row.host ? row.pub : row.members[0].pub)===p.pub && c.ticket===d.ticket,
    "not_peer",403);
  if (p.kind==="file.probe" || d.retained===true) {
    const kept=keptOriginal(st,{...d,room:row.id});
    check(d.retained===true && kept?.remote && !kept.cancelled && sameFileGrant(st,c,kept.grant) &&
      d.epoch===(c.peer?.epoch??null),"original_unavailable",403);
    return kept;
  }
  const f=localUpload(st,row,c,d.attachment,now);
  check(f.message===identifier(d.message) && f.sha256===d.sha256,"wrong_attachment",403);
  verifyReference(row,f,now);
  return f;
}
function verifyReference(row,f,now) {
  if (f.delayed) return; // Verified against private history and the signed sender instead.
  if (row.dialog?.peer) {
    const x=row.dialog.peer, m=x.log.find(item=>item.id===f.message);
    check(x.phase==="active" && m && m.at+retention>now &&
      (f.upload ? m.body?.attachment?.attachment===f.attachment :
        m.role===(row.host?"host":"guest")),"attachment_evicted",403);
  } else if (!row.host) check(row.messages.some(m=>m.id===f.message && m.channel===f.channel &&
    m.attachment?.attachment===f.attachment && m.at+retention>now),"attachment_evicted",403);
}
export async function servePart(ctx,p,change) {
  const {bucket,db,clock}=ctx;
  check(bucket,"attachment_storage_unavailable",503);
  const pin=await hash(p.pub);
  const f=await change(st=>peerFile(st,p,clock(),pin));
  if (p.data.retained===true) enforceFileBounds(f.size,fileBounds(ctx));
  if (p.kind==="file.probe") {
    const d=p.data;
    return {room:d.room,peer:d.peer,channel:f.channel,ticket:f.grant.ticket,
      retained:true,epoch:d.epoch,message:f.message,attachment:f.attachment,
      sha256:f.sha256,size:f.size};
  }
  const data=await readStored(bucket,f,p.data.index);
  const {s}=await db.read();
  check(peerFile(s,p,clock(),pin).key===f.key,"transfer_changed",403);
  return {...data,attachment:f.attachment,message:f.message};
}
export async function transferPart(ctx,a,exchange) {
  const {db,clock,bucket}=ctx;
  check(bucket,"attachment_storage_unavailable",503);
  const {s}=await db.read();
  const original=privateOriginal(s,a,clock());
  if (original) {
    enforceFileBounds(original.size,fileBounds(ctx));
    const data=await readStored(bucket,original,a.index);
    const after=await db.read();
    check(privateOriginal(after.s,a,clock())?.key===original.key,"invalid_transfer",403);
    return data;
  }
  const {row,f}=currentTransfer(s,a,clock());
  const allowed=f.upload?["attachment","token","index","data"]:["attachment","token","index"];
  check(Object.keys(a).length===allowed.length && allowed.every(k=>Object.hasOwn(a,k)),
    "invalid_transfer_request");
  if (f.upload) return uploadPart(ctx,a,f);
  enforceFileBounds(f.size,fileBounds(ctx));
  const index=a.index;
  const c=boundChannel(s,row,f.channel,clock());
  verifyReference(row,f,clock());
  if (f.delayed) await confirmHistory(db,row,c,f,clock());
  const {reply}=await fetchPiece(s,row,c,f,index,exchange);
  if (f.delayed) await confirmHistory(db,row,c,f,clock());
  const d=reply.data;
  return db.change(st=>{
    consume(st,reply,clock());
    const current=currentTransfer(st,a,clock());
    check(current.row.dialog.ticket===c.ticket && current.f.message===f.message &&
      reply.from===current.row.dialog.binding.site &&
      reply.pub===(current.row.host?current.row.pub:current.row.members[0].pub),"changed",403);
    verifyReference(current.row,f,clock());
    return {index,data:d.data,sha256:d.sha256};
  },clock());
}
// One signed protocol for both a requested original and an internal preview.
// Neither path accepts a callback URL, storage key, or content from an event.
export async function fetchPiece(s,row,c,f,index,exchange) {
  const length=expectedPart(f,index);
  const pub=row.host?row.pub:row.members[0].pub;
  check(await hash(pub)===c.binding.fingerprint,"pin_changed",403);
  const reply=await exchange(s,c.binding.site,pub,
    "file.read",{...fileRequestData(c,f),index});
  const d=reply.data;
  check(d.attachment===f.attachment && d.message===f.message && d.index===index &&
    typeof d.data==="string" && d.data.length===4*Math.ceil(length/3),"wrong_piece",403);
  const bytes=decode(d.data);
  check(bytes.length===length && await rawHash(bytes)===d.sha256,"corrupt_piece",403);
  return {reply,bytes};
}
// Prefix deadlines are later than the last legal retention decision.
// Serialize the cutoff with that decision so a stale CAS cannot retain
// an original after its encrypted chunks were selected for collection.
export async function sweepFiles(bucket,now,db) {
  if (!db) return; // No authoritative index, no safe deletion.
  const {s}=await db.read();
  if (!s) return;
  const unkept=(state,keys)=>{
    const keep=new Set((state.keptFiles??[]).map(f=>f.prefix));
    return keys.filter(k=>!keep.has(k.slice(0,k.lastIndexOf("/")+1)));
  };
  // A provider may give us fewer than the requested 1,000 keys. Bound
  // each run and resume after the last scanned key if retained prefixes
  // span many pages. Never rewrite the state merely for visiting a page.
  const start=s.fileSweepAfter;
  let pageArgs=start?{startAfter:start}:{}, after;
  for (let i=0;i<8;i++) {
    const page=await bucket.list({prefix:fileRoot,limit:1000,...pageArgs});
    const expired=page.objects.map(x=>x.key).filter(k=>
      k.startsWith(fileRoot) && prefixDeadline(k)<=now);
    if (!expired.length) { after=undefined; break; }
    const candidates=unkept(s,expired);
    if (candidates.length) {
      const remove=await db.change(st=>{
        const keys=unkept(st,candidates);
        if (keys.length) st.fileSweepThrough=Math.max(st.fileSweepThrough??0,...keys.map(prefixDeadline));
        if (st.fileSweepAfter===start) delete st.fileSweepAfter;
        return keys;
      },now);
      if (remove.length) await bucket.delete(remove);
      return;
    }
    const last=expired.at(-1);
    if (!page.truncated || last===after || last===start) { after=undefined; break; }
    after=last;
    pageArgs=page.cursor?{cursor:page.cursor}:{startAfter:last};
  }
  if (after!==start) await db.change(st=>{
    if (st.fileSweepAfter!==start) return;
    if (after) st.fileSweepAfter=after;
    else delete st.fileSweepAfter;
  },now);
}

// The browser handles a single bounded download in memory. Larger files still
// use the normal resumable helper. This is never a peer protocol size limit.
const browserFileLimit=5*1024*1024;
function savedSource(ctx,s,item,now) {
  const meta=fileMeta(item.attachment), room=identifier(item.room);
  const request={room,channel:identifier(item.channel),message:identifier(item.message),...meta};
  check(s.directOnly && s.owner && Number.isSafeInteger(item.at) && item.at<=now+5000,"file_unavailable",403);
  const row=[...s.rooms,...s.links].find(r=>r.id===room);
  check(row?.direct && item.peerSite===(row.host || row.direct.site) &&
    item.fingerprint===(row.host?row.fingerprint:row.direct.fingerprint),"pin_changed",403);
  const sent=item.direction==="outgoing", kept=sent && keptOriginal(s,request);
  check(sent || item.direction==="incoming","file_unavailable",403);
  const original=sent && (kept || sentOriginal(s,request,now));
  if(sent) {
    check(original,"original_expired",404);
    check(JSON.stringify(fileMeta(original))===JSON.stringify(meta),"wrong_attachment",403);
  }
  // A separately saved *local* original remains the sender's own copy even
  // after revocation. No channel or remote access is conferred by that copy.
  let grant=kept?.grant, epoch;
  if (!kept) {
    const c=boundChannel(s,localFileRow(s,room),request.channel,now);
    check(!c.peer || (c.peer.phase==="active" && c.peer.pending?.id!==item.message),
      "transport_not_ready",409);
    grant=fileGrant(s,c);
    epoch=c.peer?.epoch;
  }
  check(grant && grant.channel===request.channel && grant.localKey===s.key.kid &&
    grant.peerSite===item.peerSite && grant.fingerprint===item.fingerprint,"changed_grant",403);
  enforceFileBounds(meta.size,fileBounds(ctx));
  const preview=meta.mime==="image/png" && /\.png$/i.test(meta.name) && meta.size>=57;
  const policy=s.archives?.[room];
  const binding=JSON.stringify([s.owner,s.origin,s.key.kid,policy?.erasures??0,policy?.roll??0,
    grant,epoch,original?.prefix,original?.key,!!kept,request]);
  return {request,original,preview,binding,state:kept?"retained":sent?"available":"check"};
}

// A saved incoming offer says nothing about the sender's current retention
// policy. Never probe the sender, read bytes, or issue a ticket on page load.
export function savedFileStatus(ctx,s,item) {
  try {
    const source=savedSource(ctx,s,item,ctx.clock());
    if (source.request.size>browserFileLimit) return {state:"large",preview:false,download:false};
    return {state:source.state,preview:source.preview,download:true};
  } catch(error) {
    return {state:error.message==="original_expired"?"expired":"unavailable",preview:false,download:false};
  }
}

export async function savedFile(ctx,network,room,who,{message,mode}) {
  const {db,bucket,clock}=ctx;
  const {s}=await db.read();
  check(who && s?.directOnly && s.owner===who,"owner_required",403);
  check(["download","preview","inline"].includes(mode),"invalid_mode");
  const item=await db.historyItem(room,identifier(message));
  check(item?.room===room && item.message===message && item.attachment,"file_unavailable",404);
  const {request,original,binding,preview}=savedSource(ctx,s,item,clock());
  check(request.size<=browserFileLimit,"use_transfer_helper",413);
  // A page render can read an existing local original only. Never fall
  // through to a remote request on an incoming offer, even after a race.
  const automatic=mode==="inline", render=mode!=="download";
  check(!automatic || !!original,"local_original_required",403);
  check(!render || preview,"unsupported_png",415);
  const guard=st=>{
    check(st?.directOnly && st.owner===who && savedSource(ctx,st,item,clock()).binding===binding,
      "file_changed",409);
  };
  await db.change(st=>{
    guard(st);
    if(automatic) rate(st,"local_thumbnail",clock(),30);
    else rate(st,"browser_file",clock(),6);
  },clock());
  const bytes=new Uint8Array(request.size), proofs=[];
  let ticket;
  const transfer=st=>{
    guard(st);
    const now=clock(), {row,f}=currentTransfer(st,ticket,now);
    check(!f.upload && sameOriginal(f,request) &&
      JSON.stringify(fileMeta(f))===JSON.stringify(fileMeta(request)),"wrong_attachment",403);
    verifyReference(row,f,now);
    return {row,f,c:boundChannel(st,row,f.channel,now)};
  };
  const release=st=>{
    st.files=st.files.filter(f=>f.upload || f.token!==ticket.token);
  };
  try {
    if (!original) {
      // This explicit foreground click uses the very same signed probe,
      // pin, live grant, delayed-original consent and expiry as the helper.
      ticket=await fileTicket(ctx,network,"get_attachment",{room,message,channel:request.channel},guard);
    }
    const parts=fileParts(request);
    for (let i=0;i<parts;i+=4) {
      const {s:live}=await db.read();
      if (original) guard(live);
      const remote=original?null:transfer(live);
      await Promise.all(Array.from({length:Math.min(4,parts-i)},async(_,offset)=>{
        const index=i+offset;
        if (original) {
          bytes.set(await readStored(bucket,original,index,true),index*chunkBytes);
        } else {
          const {reply,bytes:piece}=await network.imagePiece(live,remote.row,remote.c,remote.f,index);
          proofs.push({id:reply.id,exp:reply.exp});
          bytes.set(piece,index*chunkBytes);
        }
      }));
    }
    check(await rawHash(bytes)===request.sha256,"digest_mismatch",403);
    let output=bytes;
    if (render) {
      try { output=(await inlinePng(bytes)).preview; }
      catch { check(false,"unsupported_png",415); }
    }
    const sha256=render?await rawHash(output):request.sha256;
    check(JSON.stringify(await db.historyItem(room,message))===JSON.stringify(item),"history_changed",409);
    await db.change(st=>{
      if (ticket) {
        transfer(st);
        for (const proof of proofs) consume(st,proof,clock());
        release(st);
      } else guard(st);
      if(!automatic) audit(st,render?"saved_file_preview":"saved_file_download",room,message,clock());
    },clock());
    ticket=null;
    return {data:encode(output),sha256};
  } finally {
    // Retire this private ticket even on malformed images, expiry or failure.
    // If storage is down, the unreachable token expires on its normal clock.
    if (ticket) await db.change(st=>{
      if(st?.owner===who && st.key.kid===s.key.kid && st.files) release(st);
    },clock()).catch(()=>{});
  }
}
