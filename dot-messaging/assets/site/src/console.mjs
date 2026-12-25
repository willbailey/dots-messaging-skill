import {bounded, check, hash, identifier, rate, uid} from "./security.mjs";

// The Test console is a local event route, never a room, member or grant.
// Use a domain-separated, installation-bound ID in the UUID shape required
// by room.message. Knowledge of the route never authenticates a caller.
export async function consoleRoom(s) {
  check(s?.directOnly && s.owner && s.key?.kid, "owner_required", 403);
  const h=await hash(JSON.stringify(["dot-messaging/test/1",s.origin,s.owner,s.key.kid]));
  const room=[h.slice(0,8),h.slice(8,12),"4"+h.slice(13,16),
    "89ab"[parseInt(h[16],16)%4]+h.slice(17,20),h.slice(20,32)].join("-");
  check(room!==s.inviteRoute && !s.rooms.some(r=>r.id===room || r.members.some(m=>m.id===room)) &&
    !s.links.some(l=>[l.id,l.room,l.peer].includes(room)), "console_unavailable",409);
  return room;
}

const consoleLifetime=15*60000;
function consoleSubscription(s,room,now) {
  return s.subs.find(x=>x.room===room && x.mode==="mentions" && x.exp>now && x.consoleEpoch);
}
function consoleItems(s,sub,now) {
  if(!sub)return [];
  return (s.consoleMessages??[]).filter(m=>m.epoch===sub.consoleEpoch && m.at+consoleLifetime>now);
}

// Encrypted alongside the existing local state only. Drop rows on the
// first mutation after expiry and immediately on cancellation/key rotation.
export function pruneConsole(s,now) {
  if(!s.consoleMessages)return;
  const sub=s.subs.find(x=>x.consoleEpoch && x.mode==="mentions" && x.exp>now);
  const items=consoleItems(s,sub,now);
  if(items.length)s.consoleMessages=items;
  else delete s.consoleMessages;
  s.jobs=s.jobs.filter(j=>!j.console || items.some(m=>m.id===j.message && !m.reply));
}

export function consoleWake(s,job,sub,now) {
  return !!(job.console && sub.consoleEpoch && sub.mode==="mentions" && job.sub===sub.id &&
    job.room===sub.room && consoleItems(s,sub,now).some(m=>m.id===job.message && !m.reply));
}

export async function consoleAction(s,who,op,args,now) {
  check(who && s?.owner===who && s.directOnly,"owner_required",403);
  const room=await consoleRoom(s);
  const sub=consoleSubscription(s,room,now);
  const status={room,subscribed:!!sub};
  if(op==="console_status")return status;
  const items=consoleItems(s,sub,now);
  if(op==="console_view"){
    check(Object.keys(args).length===1,"unexpected_arguments");
    const messages=items.map(({id,at,text,reply})=>({id,at,text,...(reply?{reply:{at:reply.at,text:reply.text}}:{})}));
    return {...status,messages};
  }
  check(sub,"console_subscription_required",409);
  if(op==="console_send"){
    check(Object.keys(args).length===3,"unexpected_arguments");
    const clientId=identifier(args.clientId), text=bounded(args.text,500);
    const previous=items.find(m=>m.clientId===clientId);
    if(previous){
      check(previous.text===text,"console_conflict",409);
      return previous.event;
    }
    // An evicted message cannot re-trigger its event within the retry window.
    const key="console:"+clientId;
    check(!s.seen[key],"console_expired",409);
    rate(s,"console_send",now,6);
    check(s.jobs.length<120,"delivery_backpressure",503);
    const id=uid(), event=uid();
    s.seen[key]=now+consoleLifetime;
    items.push({id,event,at:now,text,clientId,epoch:sub.consoleEpoch});
    s.consoleMessages=items.slice(-20);
    s.jobs.push({id:event,room,message:id,sub:sub.id,console:true,attempt:0,
      at:now,exp:Math.min(sub.exp,now+consoleLifetime)});
    return event;
  }
  check(identifier(args.room)===room,"console_unavailable",403);
  const message=identifier(args.message);
  const item=items.find(m=>m.id===message);
  check(item,"console_unavailable",403);
  if(op==="console_read")return {room,message,at:item.at,untrusted:{text:item.text},replied:!!item.reply};
  check(op==="console_reply","unexpected_arguments");
  const text=bounded(args.text,500);
  if(item.reply)check(item.reply.text===text,"console_conflict",409);
  else {
    rate(s,"console_reply",now,20);
    item.reply={at:now,text};
  }
  // Terminal. No post, permission change, protocol packet, or follow-up job.
  return {room,message,replied:true};
}
