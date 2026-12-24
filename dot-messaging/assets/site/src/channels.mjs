import {saveHistory} from "./history.mjs";
import {recordExchange} from "./trace.mjs";
import {check, uid, identifier, bounded, rate, consume, utf} from "./security.mjs";
import {stagedFile,bindFile,fileMeta} from "./files.mjs";
import {sendNotice} from "./notices.mjs";
import {audit} from "./store.mjs";
import {
  grantBinding, confirmAccess, getRoom, getLink, appendMessage, discardDialog, retention
} from "./rooms.mjs";

// One channel per pair of local/remote grants. The host serializes the head.
// Channel IDs distinguish reopenings. No message quota or additional clock.
function channelBinding(s, row, now) {
  const b = grantBinding(s,row,now);
  check(b, "channel_access_required",403);
  // Authorization is independent of renewable MCP delivery leases.
  if (b.durable) {
    check(row.dialog?.channel===row.connection.channel && row.dialog.ticket===
      (row.host ? row.connection.local : row.connection.other),"stale_connection",403);
    return b;
  }
  const watch = row.host ? row : row.members[0];
  check(row.mode !== "off" && watch.watch !== "off" && watch.until > now &&
    s.subs.some(x=>x.room === row.id && x.exp > now && x.mode !== "off"),
    "channel_muted",403);
  return b;
}
export function boundChannel(s,row,id,now,pending=false) {
  const b = channelBinding(s,row,now), c = row.dialog;
  check(c && c.channel === identifier(id) && !c.closed && (pending || c.ticket) &&
    Object.keys(b).every(k=>c.binding?.[k] === (c.peer && k==="localKey" ? "p2p:"+b[k] : b[k])), "channel_closed",403);
  return c;
}
function channelView(s,row,now,expected) {
  const c = row.dialog;
  if (expected !== undefined) check(c?.channel===identifier(expected),"wrong_channel",403);
  if (!c || c.closed) return {channel:c?.channel ?? null,open:false};
  boundChannel(s,row,c.channel,now,true);
  const open = !!c.ticket;
  return {channel:c.channel,title:c.binding.title,open,acceptStarts:c.acceptStarts,
    ...(c.binding.durable ? {lastFrom:c.lastFrom} : {}),
    count:c.count,last:c.last,next: c.binding.durable && open ? "either" : !open ? null : !c.count ?
      (c.acceptStarts ? "either" : "host") : (c.lastFrom === "host" ? "guest" : "host")};
}
function approveOpen(s,row,a,now,offer) {
  check(!row.connection,"use_durable_controls",403);
  const binding = confirmAccess(s,row,a,now);
  channelBinding(s,row,now);
  const id = identifier(a.channel);
  check(a.acceptStarts === undefined || typeof a.acceptStarts === "boolean", "start_choice");
  const guest = !!row.host;
  if (guest) check(offer?.channel === id && offer.title === binding.title &&
    typeof offer.acceptStarts === "boolean" && a.acceptStarts===undefined,
    "offer_mismatch",403);
  const acceptStarts = guest ? offer.acceptStarts : a.acceptStarts === true;
  if (row.dialog?.channel === id) {
    const current = boundChannel(s,row,id,now,true);
    check(current.acceptStarts === acceptStarts,"channel_changed",409);
    return current;
  }
  // Only a newly signed, different host offer can supersede a stale guest link.
  check(!row.dialog || row.dialog.closed || (guest && !offer.open),"channel_already_open",409);
  const mark = "channel:"+row.id+":"+id;
  check(!s.seen[mark],"old_channel",409);
  if (guest) check(offer.open === false && offer.count === 0, "offer_closed",403);
  rate(s,"open:"+row.id,now,6);
  discardDialog(s,row);
  s.seen[mark]=binding.exp;
  audit(s,"channel_approved",row.id,id,now);
  row.dialog = {binding,channel:id,acceptStarts,ticket:guest ? uid() : null,
    count:0,last:null,lastFrom:null};
  return row.dialog;
}
function channelClose(s,row,a,now) {
  check(!row.connection,"use_durable_controls",403);
  check(row.dialog?.channel === identifier(a.channel),"wrong_channel",403);
  if (!row.dialog.closed) {
    discardDialog(s,row);
    audit(s,"channel_closed",row.id,a.channel,now);
  }
  return {channel:a.channel,open:false};
}
function transcriptRange(a) {
  check(Number.isSafeInteger(a.first) && Number.isSafeInteger(a.last) &&
    a.first >= 1 && a.last >= a.first, "invalid_range");
  return {first:a.first,last:a.last};
}
function shareRange(s,row,c,a,now) {
  c.share=transcriptRange(a);
  audit(s,"transcript_approved",row.id,c.channel,now);
  return {channel:c.channel,...c.share};
}
function canShare(c,a) {
  const {first,last}=transcriptRange(a);
  check(c.share?.first===first && c.share.last===last, "transcript_consent_required",403);
}
function channelTranscript(row,c,a,now) {
  canShare(c,a);
  check(c.count>=a.last,"awaiting_turns",409);
  const untrusted=row.messages.filter(m=>m.channel===c.channel && m.turn>=a.first &&
    m.turn<=a.last && m.at+retention>now).map(m=>({
      id:m.id,turn:m.turn,from:m.from==="host"?"host":"guest",text:m.text
    }));
  return {channel:c.channel,untrusted,complete:untrusted.length===a.last-a.first+1};
}
// A verified remote response still contains untrusted participant data.
function projectTranscript(d,a,durable) {
  check(d.channel===a.channel && Array.isArray(d.untrusted) && d.untrusted.length<=45,
    "wrong_transcript",403);
  const ids=new Set();
  let prev=a.first-1, role;
  const untrusted=d.untrusted.map(m=>{
    check(Number.isSafeInteger(m.turn) && m.turn>prev && m.turn<=a.last &&
      ["host","guest"].includes(m.from),"wrong_turn",403);
    check(!ids.has(m.id) && (durable || !role || ((m.turn-prev)%2===0)===(m.from===role)),
      "inconsistent_transcript",403);
    ids.add(m.id);
    role=m.from;
    prev=m.turn;
    return {id:identifier(m.id),turn:m.turn,from:m.from,text:bounded(m.text,500)};
  });
  return {channel:a.channel,untrusted,complete:d.complete===true && untrusted.length===a.last-a.first+1};
}
function channelPost(s,row,c,a,now,side) {
  check(!c.peer,"transport_changed",409);
  const actor=side==="host" ? "host" : c.binding.peer;
  const to=side==="host" ? c.binding.peer : "host";
  const clientId=identifier(a.clientId), text=bounded(a.text,500);
  // Keep a full 45-message transcript inside the signed transport byte limit.
  check(utf(JSON.stringify(JSON.stringify(text))).length<=1100,"message_too_large");
  check(Number.isSafeInteger(a.turn) && a.turn>0,"invalid_turn");
  const parent=a.turn===1 ? null : identifier(a.reply);
  check(a.turn>1 || a.reply===undefined,"unexpected_parent");
  const attachment=a.attachment===undefined?null:
    (side==="host"?stagedFile(s,row,c,a,now):fileMeta(a.attachment));
  const initiate=a.initiate===true, negotiate=a.negotiate===true;
  check(a.initiate===undefined || (typeof a.initiate==="boolean" && c.binding.durable),"invalid_initiation",403);
  check(a.negotiate===undefined || (typeof a.negotiate==="boolean" && c.binding.durable &&
    c.binding.scope==="negotiate"),"negotiation_denied",403);
  const prior=row.messages.find(m=>m.clientId===clientId && m.from===actor);
  if (prior) {
    check(prior.channel===c.channel && prior.turn===a.turn && prior.text===text && !!prior.initiate===initiate && prior.negotiate===negotiate &&
      JSON.stringify(prior.attachment??null)===JSON.stringify(attachment) && prior.reply===parent,"id_conflict",409);
    return {id:prior.id,turn:prior.turn};
  }
  // A retry older than the sliding buffer still cannot advance the old turn.
  check(a.turn===c.count+1 && parent===c.last && (initiate || c.lastFrom!==side),
    "stale_or_wrong_turn",409);
  check(c.count || side==="host" || c.acceptStarts, "host_must_start",403);
  rate(s,"post:"+actor,now,12);
  const id=uid();
  if (attachment && side==="host") bindFile(s,row,c,a,id,now);
  c.last=id; c.lastFrom=side; c.count=a.turn;
  // Both actors are present even on turn one. Older Workers will treat any
  // retained channel messages as terminal under the ordinary loop guard.
  appendMessage(s,row,{id,...(attachment?{attachment}:{}),seq:++row.seq,from:actor,text,at:now,mention:to,
    root:c.channel,channel:c.channel,turn:c.count,reply:parent,clientId,
    negotiate,...(initiate?{initiate:true}:{}),privateTo:null,path:[to,actor]},now);
  return {id,turn:c.count};
}

// Called only after the relay has authenticated the exact signed Site and key,
// consumed the nonce and verified the channel member in this same transaction.
export function channelIncoming(s,row,kind,a,now) {
  check(s.directOnly && row.direct,"direct_only",403);
  check(!row.dialog?.peer,"transport_changed",409);
  if (kind==="channel.offer") {
    check(row.host && !row.connection,"wrong_link",403);
    const b=grantBinding(s,row,now);
    check(b && b.title===a.title && b.scope===a.scope,"wrong_offer",403);
    const queued=sendNotice(s,row,"legacy","pending",a,now);
    return {channel:identifier(a.channel),queued};
  }
  if (kind==="channel.status") return channelView(s,row,now,a.channel);
  if (kind==="channel.close") return channelClose(s,row,a,now);
  const c=boundChannel(s,row,a.channel,now,kind==="channel.accept");
  if (kind==="channel.accept") {
    check(!row.connection,"use_durable_controls",403);
    check(a.title===c.binding.title && c.acceptStarts===a.acceptStarts &&
      (!c.ticket || c.ticket===a.ticket),"offer_changed",403);
    const first=!c.ticket;
    c.ticket=identifier(a.ticket);
    if (first) sendNotice(s,row,"legacy","active",{...c.binding,channel:c.channel},now);
    return channelView(s,row,now,c.channel);
  }
  check(c.ticket===a.ticket,"wrong_approval",403);
  if (kind==="channel.probe") {
    check(row.host && a.title===c.binding.title,"wrong_link",403);
    if (a.transcript===true) canShare(c,a);
    return {channel:c.channel,confirmed:true};
  }
  if (kind==="channel.message") return channelPost(s,row,c,a,now,"guest");
  check(kind==="channel.transcript","bad_action");
  return channelTranscript(row,c,a,now);
}
export function channelRead(s,row,msg,now,ticket) {
  check(!row.dialog?.peer,"transport_changed",409);
  if (!msg?.channel) return;
  const c=boundChannel(s,row,msg.channel,now);
  if (!row.host) check(c.ticket===ticket,"wrong_approval",403);
}

// Host commits are serialized by storage.change. A host write or export must
// first obtain a new signed, request-bound proof of the guest's local approval.
// Never hold a storage mutation open during a network request.
export async function channelAction(ctx,op,a) {
  const {db,clock,exchange}=ctx;
  const {s}=await db.read();
  const guest=s.links.some(l=>l.id===a.room);
  const rowOf=st=>guest ? getLink(st,a.room) : getRoom(st,a.room,false);
  const row=rowOf(s);
  check(s.directOnly && row.direct,"direct_only",403);
  check(!row.dialog?.peer,"transport_changed",409);
  const run=fn=>db.change(st=>{
    const latest=rowOf(st);
    check(!latest.dialog?.peer,"transport_changed",409);
    check(st.owner===s.owner && st.key.kid===s.key.kid &&
      (guest ? latest.pub===row.pub && latest.peer===row.peer && latest.room===row.room :
        latest.direct.fingerprint===row.direct.fingerprint), "identity_changed",403);
    return fn(st,latest,clock());
  },clock());
  const remote=(kind,params)=>exchange(s,row.host,row.pub,kind,
    {room:row.room,peer:row.peer,...params});
  if (op==="close_channel") {
    const closed=await run((st,r,now)=>channelClose(st,r,a,now));
    if (guest) {
      try {
        const receipt=await remote("channel.close",{channel:a.channel});
        await run((st,r,now)=>{
          consume(st,receipt,now);
          check(receipt.data.open===false && receipt.data.channel===a.channel);
        });
      } catch { return {...closed,remoteConfirmed:false}; }
    }
    return closed;
  }
  if (op==="approve_transcript")
    return run((st,r,now)=>shareRange(st,r,boundChannel(st,r,a.channel,now),a,now));
  if (!guest) {
    if (op==="channel_status") return channelView(s,row,clock(),a.channel);
    if (op==="open_channel" || op==="sync_offer") {
      const result=await run((st,r,now)=>{
        if (op==="open_channel") approveOpen(st,r,a,now);
        return channelView(st,r,now,a.channel);
      });
      if (result.open) return result;
      const {s:latest}=await db.read(), live=rowOf(latest);
      const current=boundChannel(latest,live,a.channel,clock(),true);
      check(!live.connection && !current.ticket && latest.key.kid===s.key.kid,"offer_changed",409);
      let confirmed=false,queued=false;
      try {
        const proof=await exchange(latest,current.binding.site,live.members[0].pub,"channel.offer",{
          room:row.id,peer:current.binding.peer,channel:a.channel,
          title:current.binding.title,scope:current.binding.scope
        });
        await run((st,r,now)=>{
          consume(st,proof,now);
          boundChannel(st,r,a.channel,now,true);
          check(proof.data.channel===a.channel,"offer_changed",403);
        });
        confirmed=true; queued=proof.data.queued===true;
      } catch { /* A legacy Site may not yet support status mentions. */ }
      return op==="sync_offer"?{...result,confirmed,queued}:result;
    }
    const c=boundChannel(s,row,a.channel,clock());
    const transcript=op==="channel_transcript";
    if (transcript) canShare(c,a);
    const proof=await exchange(s,c.binding.site,row.members[0].pub,"channel.probe",{
      room:row.id,peer:c.binding.peer,channel:c.channel,ticket:c.ticket,
      title:c.binding.title,transcript,...(transcript?transcriptRange(a):{})
    });
    return run((st,r,now)=>{
      consume(st,proof,now);
      if(a.attachment!==undefined) check(proof.data.fileTransfer===true,"peer_upgrade_required",403);
      const curr=boundChannel(st,r,a.channel,now);
      check(curr.ticket===c.ticket && proof.data.channel===c.channel &&
        proof.data.confirmed===true,"changed_approval",403);
      if (op==="verify_peer") return {confirmed:true};
      return transcript ? channelTranscript(r,curr,a,now) :
        channelPost(st,r,curr,a,now,"host");
    });
  }
  const before=channelBinding(s,row,clock());
  const verified=(response,fn)=>run((st,r,now)=>{
    consume(st,response,now);
    const b=channelBinding(st,r,now);
    check(Object.keys(before).every(k=>before[k]===b[k]),"grant_changed",403);
    return fn(st,r,now,response.data);
  });
  if (op==="channel_status" || op==="open_channel") {
    if (op==="open_channel") confirmAccess(s,row,a,clock());
    const status=await remote("channel.status",{channel:a.channel});
    const current=await verified(status,(st,r,now,data)=>{
      if (op==="open_channel") return approveOpen(st,r,a,now,data);
      if (data.channel===null) return {channel:null,open:false};
      const channel=identifier(data.channel);
      check(!a.channel || channel===a.channel,"wrong_channel",403);
      if (!data.title || (r.dialog?.closed && r.dialog.channel===channel))
        return {channel,open:false};
      if (data.open) boundChannel(st,r,channel,now);
      return projectChannel(data,before.title,before.durable);
    });
    if (op==="channel_status") return current;
    const receipt=await remote("channel.accept",{channel:current.channel,
      ticket:current.ticket,title:current.binding.title,acceptStarts:current.acceptStarts});
    return verified(receipt,(st,r,now,data)=>{
      const live=boundChannel(st,r,current.channel,now);
      check(live.ticket===current.ticket && data.channel===current.channel &&
        data.open===true && data.acceptStarts===live.acceptStarts,"not_open",403);
      return projectChannel(data,live.binding.title);
    });
  }
  const c=boundChannel(s,row,a.channel,clock());
  const transcript=op==="channel_transcript";
  if (transcript) canShare(c,a);
  // Check the host still recognizes this opening *before* sending any text.
  // Host-side transactions recheck the same head and credentials on arrival.
  let attachment;
  if (!transcript) {
    const preflight=await remote("channel.status",{channel:c.channel});
    await verified(preflight,(st,r,now,data)=>{
      const live=boundChannel(st,r,c.channel,now);
      const info=projectChannel(data,live.binding.title,live.binding.durable);
      check(a.initiate===undefined || (live.binding.durable && typeof a.initiate==="boolean"),"invalid_initiation",403);
      check(a.negotiate===undefined || (live.binding.durable && live.binding.scope==="negotiate" &&
        typeof a.negotiate==="boolean"),"negotiation_denied",403);
      if (a.attachment!==undefined) {
        check(data.fileTransfer===true,"peer_upgrade_required",403);
        attachment=stagedFile(st,r,live,a,now);
      }
      check(live.ticket===c.ticket && info.open && info.channel===c.channel &&
        info.acceptStarts===live.acceptStarts,"channel_closed",403);
      check(Number.isSafeInteger(a.turn) && a.turn>=1 && (a.turn<=info.count ||
        (a.turn===info.count+1 && ["either","guest"].includes(info.next) &&
          (info.lastFrom!=="guest" || a.initiate===true) &&
          (info.count ? a.reply===info.last : a.reply===undefined))),
        "stale_or_wrong_turn",409);
    });
  }
  const response=await remote(transcript?"channel.transcript":"channel.message",{
    channel:c.channel,ticket:c.ticket,...(transcript?transcriptRange(a):{
      ...(attachment?{attachment}:{}),text:bounded(a.text,500),turn:a.turn,reply:a.reply,clientId:identifier(a.clientId),
      ...(c.binding.durable?{initiate:a.initiate,negotiate:a.negotiate}:{})
    })
  });
  return verified(response,async(st,r,now,data)=>{
    const live=boundChannel(st,r,a.channel,now);
    check(live.ticket===c.ticket,"approval_changed",403);
    if (transcript) {
      canShare(live,a);
      return projectTranscript(data,a,live.binding.durable);
    }
    check(data.turn===a.turn,"wrong_turn",403);
    if (attachment) bindFile(st,r,live,a,data.id,now);
    saveHistory(st,r,{id:identifier(data.id),at:now,channel:live.channel,text:a.text,attachment},"outgoing");
    await recordExchange(st,r,response,now);
    return {id:identifier(data.id),turn:a.turn};
  });
}
function projectChannel(d,title,durable=false) {
  if (durable) check(d.next==="either" &&
    (d.count ? ["host","guest"].includes(d.lastFrom) : d.lastFrom===null),"wrong_head",403);
  check(typeof d.open==="boolean" && d.title===title && typeof d.acceptStarts==="boolean" &&
    Number.isSafeInteger(d.count) && d.count>=0 &&
    [null,"host","guest","either"].includes(d.next),"wrong_offer",403);
  return {channel:identifier(d.channel),title,open:d.open,acceptStarts:d.acceptStarts,
    count:d.count,last:d.count?identifier(d.last):null,next:d.next,...(durable?{lastFrom:d.lastFrom}:{})};
}
