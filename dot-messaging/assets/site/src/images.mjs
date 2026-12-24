import { check, identifier, uid, rate, consume, encode } from "./security.mjs";
import { getLink, getRoom, visible, currentWatch, retention } from "./rooms.mjs";
import { boundChannel } from "./channels.mjs";
import { fileMeta, rawHash, chunkBytes } from "./files.mjs";
import { safePng } from "./png.mjs";
import { audit } from "./store.mjs";

function imageRow(s, room) {
  return s.links.some(l=>l.id===room) ? getLink(s,room) : getRoom(s,room);
}

// A local decision can be recorded alongside an invitation before the guest
// joins. No bytes may move until the durable connection is actually active.
export function setImageReceipt(s,a,now) {
  const row=imageRow(s,a.room), c=row.invitation ?? row.connection;
  check(s.directOnly && row.direct && c && (row.invitation ||
    ["pending","active"].includes(c.state)) && !row.revoked &&
    c.key===s.key.kid && c.peer===identifier(a.peer) && c.title===a.title &&
    c.fingerprint===a.fingerprint && c.site===(row.host || row.direct.site) &&
    c.fingerprint===(row.host ? row.fingerprint : row.direct.fingerprint) &&
    s.allowed.includes(c.site) && typeof a.allow==="boolean","wrong_image_peer",403);
  if (c.state==="active" && a.allow)
    check(boundChannel(s,row,c.channel,now).binding.durable,"durable_required",403);
  check(a.revision===(row.imageReceipt?.revision??"none"),"receipt_changed",409);
  if (a.allow!==row.imageReceipt?.allow) {
    row.imageReceipt={allow:a.allow,revision:uid()};
    audit(s,a.allow?"png_enabled":"png_disabled",row.id,c.peer,now);
  }
  return row.imageReceipt;
}

// Deliberately narrower than a foreground read. Recheck the subscription
// and the exact, latest addressed channel turn, including after remote I/O.
function offerRoute(s,a,now) {
  const row=imageRow(s,a.room), c=boundChannel(s,row,a.channel,now);
  const routes=s.subs.filter(x=>x.room===row.id && x.exp>now &&
    ["all","mentions"].includes(x.mode));
  check(routes.length===1 && ["all","mentions"].includes(row.mode) &&
    (!row.host || currentWatch(row,now)) && !row.revoked &&
    (!row.connection || (c.binding.durable && row.connection.state==="active")),
    "offer_inactive",403);
  return {row,c,sub:routes[0].id};
}
async function remoteOffer(network,a,peer) {
  const data=peer ? await network.peer("messages",a) : await network.remote(a.room,"read",{message:a.message});
  const msg=(data.untrusted??data.untrustedPeerData.untrusted)[0];
  const head=await network.channel("channel_status",{room:a.room,channel:a.channel});
  check(head.open && head.channel===a.channel && head.last===a.message &&
    head.count===msg?.turn,"offer_superseded",403);
  return msg;
}
function checkedOffer(row,c,a,now,remote) {
  const msg=row.host || c.peer ? remote : visible(row,null,{message:a.message},now)[0];
  check(msg?.attachment && msg.id===identifier(a.message) && msg.channel===c.channel &&
    msg.from===(row.host?"host":c.binding.peer) && msg.mention===(row.host?row.peer:"host") &&
    msg.terminal===false && !msg.synthetic && !msg.negotiate &&
    Number.isSafeInteger(msg.at) && msg.at+retention>now &&
    Number.isSafeInteger(msg.turn) && msg.turn>0 &&
    ((row.host && !c.peer) || (c.last===msg.id && c.count===msg.turn)),"offer_unavailable",403);
  return msg;
}
// Local text only. Keep the specific decision intelligible even when the
// task has no access to this guide. Never quote a filename or peer caption.
function offerQuestion(kind,size) {
  const label=kind==="other" ? "A file of unknown type" : "A file labeled "+kind.toUpperCase();
  return label+" ("+size+" bytes) is waiting. Save this one privately for review?";
}
export async function claimOffer({db,clock},network,a) {
  const {s}=await db.read();
  const {row,c,sub}=offerRoute(s,a,clock());
  identifier(a.message);
  if (c.offer?.message===a.message) return {claimed:false};
  const remote=row.host || c.peer ? await remoteOffer(network,a,!!c.peer) : null;
  return db.change(st=>{
    const now=clock(), live=offerRoute(st,a,now);
    check(live.sub===sub && live.c.ticket===c.ticket,"route_changed",403);
    const msg=checkedOffer(live.row,live.c,a,now,remote);
    if (live.c.offer?.message===msg.id || live.c.offer?.turn>=msg.turn) return {claimed:false};
    const f=fileMeta(msg.attachment);
    const ext=/\.(png|jpe?g|gif|webp|pdf|svg|txt|zip|mp4|heic)$/i.exec(f.name);
    const kind=ext?ext[1].toLowerCase():"other";
    const policy=live.row.imageReceipt;
    const eligible=!!(live.c.binding.durable && policy?.allow===true &&
      kind==="png" && f.mime==="image/png" && f.size>=57 && f.size<=5*1024*1024);
    const revision=eligible ? policy.revision : null;
    // Keep only one claim for the monotonically increasing head. No token,
    // filename or other peer-controlled string is returned to the task.
    live.c.offer={message:msg.id,turn:msg.turn,sub,revision,attachment:f.attachment,
      size:f.size,sha256:f.sha256,exp:Math.min(msg.at+retention,now+120000)};
    return {claimed:true,kind,size:f.size,eligible,revision,
      ...(!eligible?{question:offerQuestion(kind,f.size)}:{})};
  },clock());
}

function imagePermit(s,a,now,started) {
  const live=offerRoute(s,a,now), {row,c,sub}=live, f=c.offer;
  check(f && f.sub===sub && f.message===identifier(a.message) && f.exp>now &&
    c.binding.durable && row.imageReceipt?.allow===true && f.revision===identifier(a.revision) &&
    f.revision===row.imageReceipt.revision && !!f.started===started &&
    ((row.host && !c.peer) || c.last===f.message),"image_not_authorized",403);
  return {...live,f};
}
function matchImage(f,msg) {
  const x=fileMeta(msg.attachment);
  check(x.attachment===f.attachment && x.sha256===f.sha256 && x.size===f.size &&
    msg.turn===f.turn && x.mime==="image/png" && /\.png$/i.test(x.name),"offer_changed",403);
}

export async function receiveImage({db,clock},network,a) {
  // A one-use, two-minute server-side reservation. Never mint an original
  // download ticket, return peer bytes, or make a public storage URL.
  const initial=await db.change(s=>{
    const {row,c,f}=imagePermit(s,a,clock(),false);
    rate(s,"png_receipt",clock(),6);
    f.started=true;
    return {guest:!!row.host,peer:!!c.peer,ticket:c.ticket,offer:f};
  },clock());
  const expected=initial.offer;
  const guard=(s,now)=>{
    const live=imagePermit(s,a,now,true);
    check(live.c.ticket===initial.ticket && live.f.attachment===expected.attachment &&
      live.f.sha256===expected.sha256 && live.f.size===expected.size,"offer_changed",403);
    return live;
  };
  const verifyHead=async()=>{
    const remote=initial.guest||initial.peer?await remoteOffer(network,a,initial.peer):null;
    const {s}=await db.read(), now=clock(), {row,c}=guard(s,now);
    matchImage(expected,checkedOffer(row,c,a,now,remote));
  };
  await verifyHead();
  const bytes=new Uint8Array(expected.size), proofs=[];
  const parts=Math.ceil(bytes.length/chunkBytes);
  // Bounded fan-out. The sender also rechecks the grant, channel ticket and
  // pinned recipient before and after every encrypted object read.
  for (let i=0;i<parts;i+=4) {
    const {s}=await db.read(), {row,c,f}=guard(s,clock());
    await Promise.all(Array.from({length:Math.min(parts-i,4)}, async (_,j)=>{
      const {reply,bytes:piece}=await network.imagePiece(s,row,c,f,i+j);
      bytes.set(piece,(i+j)*chunkBytes);
      proofs.push({id:reply.id,exp:reply.exp});
    }));
  }
  check(await rawHash(bytes)===expected.sha256,"digest_mismatch",403);
  let image;
  try { image=await safePng(bytes); }
  catch { image=null; }
  await verifyHead();
  await db.change(s=>{
    const now=clock(), {row}=guard(s,now);
    for (const proof of proofs) consume(s,proof,now);
    audit(s,image?"png_verified":"png_unsupported",row.id,a.message,now);
  },clock());
  if (!image) return {verified:false,reason:"unsupported_png",
    question:"I couldn’t validate the PNG ("+bytes.length+" bytes) for preview. Save the unopened original privately for review?"};
  return {verified:true,width:image.width,height:image.height,size:bytes.length,
    mime:"image/png",untrustedPreview:true,preview:encode(image.preview)};
}
