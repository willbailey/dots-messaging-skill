import { check, uid, identifier, bounded, utf, decode, encode, rate, consume } from "./security.mjs";
import { audit } from "./store.mjs";
import { getRoom, getLink, visible, retention } from "./rooms.mjs";
import { boundChannel } from "./channels.mjs";

// A transfer capability grants one direction on one file. Never put it in
// the channel message, signed peer request, event, transcript or public URL.
export const chunkBytes=192*1024;
const fileRoot="dm-file-v1/";
function fileName(name) {
  check(bounded(name,180)===name && !/[\p{Cc}\p{Bidi_Control}\\/:]/u.test(name) &&
    name!=="." && name!=="..","invalid_filename");
  return name;
}
export function fileMeta(a) {
  check(a && Number.isSafeInteger(a.size) && a.size>=0 &&
    typeof a.sha256==="string" && /^[0-9a-f]{64}$/.test(a.sha256),"invalid_file");
  // Only propagate a supported, signed MIME declaration. A filename alone
  // cannot opt a file into receipt. Old senders remain manual.
  return {attachment:identifier(a.attachment),name:fileName(a.name),size:a.size,sha256:a.sha256,
    ...(a.mime==="image/png"?{mime:"image/png"}:{})};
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
function currentTransfer(s,a,now) {
  const token=identifier(a.token),id=identifier(a.attachment);
  const f=s?.files?.find(x=>x.token===token && x.attachment===id);
  check(f && f.exp>now,"invalid_transfer",403);
  const row=localFileRow(s,f.room);
  boundChannel(s,row,f.channel,now);
  return {row,f};
}
function addTransfer(s,row,c,meta,now,msg) {
  const upload=!msg;
  const exp=Math.min(c.binding.exp??Infinity,upload ? now+3600000 : Math.min(msg.at+retention,now+600000));
  check(exp>now,"expired_transfer",403);
  s.files??=[];
  rate(s,"new_transfer",now,18);
  check(s.files.length<256,"transfer_capacity",429);
  const f={...meta,token:uid(),room:row.id,channel:c.channel,exp,upload};
  if (upload) {
    f.key=encode(crypto.getRandomValues(new Uint8Array(32)));
    f.next=0;
    f.prefix=fileRoot+String(now+3600000+retention).padStart(16,"0")+"/"+meta.attachment+"/";
  } else f.message=msg.id;
  s.files.push(f);
  audit(s,upload?"attachment_staged":"attachment_requested",row.id,meta.attachment,now);
  return {...meta,origin:s.origin,token:f.token,expiresAt:f.exp,chunkBytes};
}
export async function fileTicket(ctx,network,op,a) {
  const {db,bucket,clock}=ctx;
  check(bucket,"attachment_storage_unavailable",503);
  const {s}=await db.read();
  const row=localFileRow(s,a.room);
  boundChannel(s,row,a.channel,clock());
  const upload=op==="begin_attachment";
  let peerMsg;
  if (!upload && row.host) {
    const read=await network.remote(row.id,"read",{message:identifier(a.message)});
    peerMsg=read.untrustedPeerData.untrusted[0];
  }
  return db.change(st=>{
    const now=clock(), local=localFileRow(st,a.room);
    check(st.key.kid===s.key.kid && st.owner===s.owner,"changed_identity",403);
    const c=boundChannel(st,local,a.channel,now);
    if (upload) return addTransfer(st,local,c,fileMeta({...a,attachment:uid()}),now);
    const msg=local.host ? peerMsg : visible(local,null,a,now)[0];
    check(msg?.attachment && msg.id===a.message && msg.channel===c.channel &&
      msg.from===(local.host?"host":c.binding.peer) && msg.at+retention>now,
      "attachment_unavailable",403);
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
async function readStored(bucket,f,index) {
  const length=expectedPart(f,index);
  const item=await bucket.get(partKey(f,index));
  check(item,"chunk_unavailable",404);
  const bytes=await partCipher(f,index,new Uint8Array(await item.arrayBuffer()),false);
  check(bytes.length===length,"wrong_length");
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
function peerFile(st,p,now) {
  const d=p.data;
  const row=st.links.find(l=>l.room===d.room && l.peer===d.peer &&
    l.host===p.from && l.pub===p.pub) ?? getRoom(st,d.room);
  const c=boundChannel(st,row,d.channel,now);
  check(c.binding.site===p.from && c.binding.peer===d.peer &&
    (row.host ? row.pub : row.members[0].pub)===p.pub && c.ticket===d.ticket,
    "not_peer",403);
  const f=localUpload(st,row,c,d.attachment,now);
  check(f.message===identifier(d.message) && f.sha256===d.sha256,"wrong_attachment",403);
  verifyReference(row,f,now);
  return f;
}
function verifyReference(row,f,now) {
  if (!row.host) check(row.messages.some(m=>m.id===f.message && m.channel===f.channel &&
    m.attachment?.attachment===f.attachment && m.at+retention>now),"attachment_evicted",403);
}
export async function servePart({bucket,db,clock},p,change) {
  check(bucket,"attachment_storage_unavailable",503);
  const f=await change(st=>peerFile(st,p,clock()));
  const data=await readStored(bucket,f,p.data.index);
  const {s}=await db.read();
  check(p.exp>clock() && peerFile(s,p,clock()).key===f.key,"transfer_changed",403);
  return {...data,attachment:f.attachment,message:f.message};
}
export async function transferPart(ctx,a,exchange) {
  const {db,clock,bucket}=ctx;
  check(bucket,"attachment_storage_unavailable",503);
  const {s}=await db.read();
  const {row,f}=currentTransfer(s,a,clock());
  const allowed=f.upload?["attachment","token","index","data"]:["attachment","token","index"];
  check(Object.keys(a).length===allowed.length && allowed.every(k=>Object.hasOwn(a,k)),
    "invalid_transfer_request");
  if (f.upload) return uploadPart(ctx,a,f);
  const index=a.index;
  const c=boundChannel(s,row,f.channel,clock());
  verifyReference(row,f,clock());
  const {reply}=await fetchPiece(s,row,c,f,index,exchange);
  const d=reply.data;
  return db.change(st=>{
    consume(st,reply,clock());
    const current=currentTransfer(st,a,clock());
    check(current.row.dialog.ticket===c.ticket && current.f.message===f.message,"changed",403);
    verifyReference(current.row,f,clock());
    return {index,data:d.data,sha256:d.sha256};
  },clock());
}
// One signed protocol for both a requested original and an internal preview.
// Neither path accepts a callback URL, storage key, or content from an event.
export async function fetchPiece(s,row,c,f,index,exchange) {
  const length=expectedPart(f,index);
  const reply=await exchange(s,c.binding.site,row.host?row.pub:row.members[0].pub,
    "file.read",{room:c.binding.channel,peer:c.binding.peer,channel:c.channel,ticket:c.ticket,
      message:f.message,attachment:f.attachment,sha256:f.sha256,index});
  const d=reply.data;
  check(d.attachment===f.attachment && d.message===f.message && d.index===index &&
    typeof d.data==="string" && d.data.length===4*Math.ceil(length/3),"wrong_piece",403);
  const bytes=decode(d.data);
  check(bytes.length===length && await rawHash(bytes)===d.sha256,"corrupt_piece",403);
  return {reply,bytes};
}
// Sealed key expiry is independent of physical object collection.
export async function sweepFiles(bucket,now) {
  const page=await bucket.list({prefix:fileRoot,limit:256});
  const old=page.objects.filter(x=>x.key.startsWith(fileRoot) &&
    Number(x.key.slice(fileRoot.length).split("/")[0])<=now);
  if (old.length) await bucket.delete(old.map(x=>x.key));
}
