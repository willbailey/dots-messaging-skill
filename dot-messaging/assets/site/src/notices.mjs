import {check,identifier,uid} from "./security.mjs";
import {currentWatch,grantBinding} from "./rooms.mjs";

// A connection notice is a private system mention to the local owner.
// It uses an existing scoped registration and never contains peer text.
// IDs live outside chat history and cannot become parents or transcripts.
function route(s,row,now) {
  const binding=grantBinding(s,row,now);
  if (!binding || !["mentions","all"].includes(row.mode) ||
    (row.host && !currentWatch(row,now))) return null;
  const routes=s.subs.filter(x=>x.room===row.id && x.exp>now &&
    ["mentions","all"].includes(x.mode));
  if (routes.length!==1) return null;
  return {binding,sub:routes[0]};
}
export function currentNotice(s,row,now) {
  const n=row?.notice, guard=row?.noticeGuard;
  if (!n || !guard || n.at+900000<=now) return null;
  const r=route(s,row,now);
  if (!r || r.sub.id!==guard.sub ||
      !Object.keys(guard.binding).every(k=>guard.binding[k]===r.binding[k])) return null;
  if (n.kind==="durable") {
    if (n.state==="pending" ? !!row.connection :
        row.connection?.state!=="active" || row.connection.channel!==guard.key)
      return null;
  } else if (row.connection || (n.state==="active" ?
      row.dialog?.channel!==guard.key || !row.dialog?.ticket || row.dialog.closed :
      !row.host || row.dialog?.channel===guard.key || row.dialog?.ticket)) return null;
  return n;
}
export function sendNotice(s,row,kind,state,a,now) {
  const r=route(s,row,now);
  if (!r || r.binding.scope!==a.scope || r.binding.title!==a.title) return false;
  const key=identifier(a.channel);
  const dedup=kind==="durable" && state==="pending"?r.binding.peer:key;
  const mark=kind+"."+state+"."+dedup;
  if (row.noticeGuard?.mark===mark || s.jobs.length>=120) return false;
  const event=uid(), id=uid();
  const old=row.notice, guard=row.noticeGuard;
  row.notice={kind,state,id,at:now};
  row.noticeGuard={mark,key,sub:r.sub.id,binding:r.binding};
  if (!currentNotice(s,row,now)) {
    row.notice=old; row.noticeGuard=guard; return false;
  }
  s.jobs=s.jobs.filter(x=>!x.control || x.room!==row.id);
  s.jobs.push({id:event,sub:r.sub.id,room:row.id,message:id,control:true,
    at:now,exp:now+120000,attempt:0});
  return true;
}
export function lookupNotice(s,a,now) {
  const row=[...s.rooms,...s.links].find(x=>x.id===a.room);
  if (!a.message || !row?.notice || row.notice.id!==a.message) return null;
  const n=currentNotice(s,row,now);
  check(n,"stale_notice",403);
  return {row,n};
}
export function claimNotice(s,a,now) {
  const hit=lookupNotice(s,a,now);
  check(hit,"unknown_notice",403);
  if (hit.row.noticeGuard.claimed) return {claimed:false};
  hit.row.noticeGuard.claimed=true;
  return {claimed:true};
}
