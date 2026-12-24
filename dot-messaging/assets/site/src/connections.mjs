import {wireSupport,noteSupport,observeSoftware} from "./support.mjs";
import {check,identifier,uid,bounded,consume,rate} from "./security.mjs";
import {getLink,getRoom,grantBinding,discardDialog} from "./rooms.mjs";
import {sendNotice} from "./notices.mjs";
import {audit} from "./store.mjs";

// A local decision is created only by the authenticated owner tool. The
// remote identity is pinned by the earlier two-way proof, never supplied
// by the sync packet. Bind both decisions to the original membership UUID.
function identity(s,row) {
  check(s.directOnly && row?.direct,"not_direct",403);
  const m=row.host ? row : row.members[0];
  check(m && (row.host || (row.members.length===1 && row.direct.site===m.site &&
    row.direct.fingerprint===m.fingerprint)) && s.allowed.includes(row.host || m.site),
    "missing_peer",403);
  return {key:s.key.kid,site:row.host || m.site,fingerprint:m.fingerprint,
    room:row.room || row.id,peer:row.peer || m.id};
}
function matchIdentity(s,row) {
  const id=identity(s,row), c=row.connection;
  if (c) check(Object.keys(id).every(k=>id[k]===c[k]),"peer_changed",403);
  return id;
}
// Owner-only, local guidance for foreground conversations. This stores
// no service credential and is never interpreted by the relay or event task.
export function setSharing(s,a,now,source,binding) {
  const row=s.links.some(l=>l.id===a.room)?getLink(s,a.room):getRoom(s,a.room);
  const id=matchIdentity(s,row), c=row.connection;
  check(c?.state==="active" && c.channel===identifier(a.channel) &&
    id.peer===identifier(a.peer) && id.fingerprint===a.fingerprint &&
    row.dialog?.channel===c.channel && !row.dialog.closed && row.dialog.ticket &&
    grantBinding(s,row,now)?.durable,"active_pair_required",403);
  const policy=a.policy==="" ? "" : bounded(a.policy,500);
  check(a.revision===(row.sharingRevision??"none"),"sharing_changed",409);
  const before=row.sharing?.expiresAt??null;
  const expiresAt=a.expiresAt===undefined?(policy?before:null):a.expiresAt;
  check(expiresAt===null || (policy && Number.isSafeInteger(expiresAt) && expiresAt>now &&
    expiresAt<=8640000000000000),"invalid_expiry");
  if (policy!==(row.sharing?.policy??"") || before!==expiresAt) {
    row.sharingRevision=uid();
    row.sharingEdit={source,binding,updatedAt:now};
    if (policy) row.sharing={policy,revision:row.sharingRevision,...(expiresAt===null?{}:{expiresAt})};
    else delete row.sharing;
    audit(s,policy?"sharing_recorded":"sharing_removed",row.id,id.peer,now,source);
  }
  return {revision:row.sharingRevision??"none"};
}
export function connectionView(c) {
  return c ? {state:c.state,channel:c.channel??null,title:c.title,scope:c.scope} : undefined;
}
export function decide(s,row,a,now) {
  const id=matchIdentity(s,row), c=row.connection;
  const member=row.host ? null : row.members[0];
  const old=row.host ? row.grant : member.status==="active" ? member : null;
  const title=bounded(a.title,60);
  check(id.site===a.site && id.peer===a.peer && id.fingerprint===a.fingerprint &&
    a.title===title && title===(row.host ? old?.topic??title : row.title),"wrong_peer_or_topic",403);
  check(!row.closed && !row.revoked && c?.state!=="revoked" &&
    (!member || ["active","pending"].includes(member.status)),"revoked",403);
  check(["post","negotiate"].includes(a.scope) && (!old || old.scope===a.scope),
    "scope_mismatch",403);
  const steering=a.steering===undefined ? old?.steering??"" : bounded(a.steering,500);
  check(!steering || a.scope==="negotiate" || (a.steering===undefined && row.instructionEdit),"scope_required");
  check(a.muted===undefined || typeof a.muted==="boolean","invalid_mute");
  if (c) {
    check(title===c.title && a.scope===c.scope && steering===c.steering,"decision_changed",409);
    return;
  }
  rate(s,"decision:"+row.id,now,5);
  row.connection={...id,title,scope:a.scope,steering,state:"pending",local:uid()};
  // Pending never changes an existing finite grant. New links can register
  // their local mention task immediately, with no access to messages yet.
  if (row.host && !old) { row.mode="mentions"; row.until=null; }
  if (a.muted===true) {
    row.mode="off";
    if (row.host) row.until=0;
    s.subs=s.subs.filter(x=>x.room!==row.id);
    s.jobs=s.jobs.filter(x=>x.room!==row.id || x.peer);
  }
  audit(s,"peer_approved/"+a.scope,row.id,id.peer,now);
}
function assertion(row) {
  const c=row.connection;
  if (!c) return {state:"waiting",support:wireSupport};
  if (c.state==="revoked") return {state:"revoked"};
  return {state:"approved",support:wireSupport,id:c.local,title:c.title,scope:c.scope,
    ...(row.host ? {watch:row.mode} : {})};
}
function activate(s,row,data,now) {
  const c=row.connection;
  check(c && c.state!=="revoked" && data.state==="approved" &&
    data.title===c.title && data.scope===c.scope,"consent_mismatch",403);
  const other=identifier(data.id);
  if (c.state==="active") {
    check(other===c.other && row.dialog?.channel===c.channel && !row.dialog.closed &&
      grantBinding(s,row,now),"stale_consent",403);
    return;
  }
  check(c.state==="pending" && !row.revoked && !row.closed,"revoked",403);
  const prior=row.host ? row.grant : row.members[0];
  if (!row.host) check(["pending","active"].includes(prior.status),"membership_required",403);
  if (row.host ? prior : prior.status==="active")
    check(prior.scope===c.scope && (!row.host || prior.topic===c.title),"scope_changed",403);
  if(prior?.steering!==c.steering) delete row.instructionEdit;
  const access={durable:true,exp:null,scope:c.scope,steering:c.steering};
  // Both sides explicitly chose conversion. Start a fresh head for this
  // generation, without carrying prior export consent or queued deliveries.
  discardDialog(s,row);
  s.jobs=s.jobs.filter(j=>j.room!==row.id);
  s.grants=s.grants.filter(g=>g.room!==row.id);
  delete row.ongoing;
  if (row.host) {
    row.grant={...access,topic:c.title,since:now};
    row.until=row.mode==="off"?0:null;
  } else {
    check(["off","mentions","all"].includes(data.watch),"watch_required",403);
    Object.assign(prior,access,{status:"active",start:row.seq+1,
      watch:data.watch,until:data.watch==="off"?0:null});
    row.messages=[];
  }
  Object.assign(c,{state:"active",other,channel:row.host?other:c.local});
  const binding=grantBinding(s,row,now);
  check(binding,"invalid_binding",403);
  row.dialog={channel:c.channel,ticket:row.host?c.local:other,acceptStarts:true,
    binding,count:0,last:null,lastFrom:null};
  audit(s,"peer_connected",row.id,c.peer,now);
}
// Keep a terminal record keyed by membership. Retries, late positive receipts
// and legacy APIs must never turn a withdrawal back into an approval.
export function withdraw(s,row,now) {
  delete row.compatibility;
  delete row.observedSoftware;
  delete row.readReceipts;
  delete row.imageReceipt;
  if (row.invitation) {
    const {peer,title,site,fingerprint,key}=row.invitation;
    row.connection={state:"revoked",peer,title,site,fingerprint,key,room:row.id};
    delete row.invitation;
    row.locked=true;
    s.subs=s.subs.filter(x=>x.room!==row.id);
    audit(s,"invitation_revoked",row.id,peer,now);
    return;
  }
  const id=matchIdentity(s,row);
  if (row.connection?.state==="revoked") return;
  const title=row.connection?.title??(row.host?row.grant?.topic:row.title);
  row.connection={...id,state:"revoked",title};
  discardDialog(s,row);
  delete row.ongoing;
  delete row.sharing;
  delete row.sharingRevision;
  delete row.sharingEdit;
  delete row.instructionEdit;
  if (row.host) {
    row.grant=null; row.mode="off"; row.until=0;
  } else {
    row.messages=[];
    const m=row.members[0];
    Object.assign(m,{status:m.status==="blocked"?"blocked":"revoked",scope:"read",
      steering:"",exp:0,durable:false,watch:"off",until:0});
  }
  for (const field of ["grants","jobs","subs","files"])
    if (s[field]) s[field]=s[field].filter(x=>x.room!==row.id);
  audit(s,"peer_revoked",row.id,id.peer,now);
}
export function connectionIncoming(s,p,pin,now) {
  const d=p.data, room=identifier(d.room);
  const row=d.side==="host" ? s.links.find(l=>l.room===room && l.host===p.from && l.peer===d.peer) :
    d.side==="guest" ? getRoom(s,room,false) : null;
  const id=matchIdentity(s,row);
  check(p.from===id.site && pin===id.fingerprint && d.peer===id.peer &&
    p.pub===(row.host?row.pub:row.members[0].pub),"wrong_peer",403);
  if (d.state==="revoked") withdraw(s,row,now);
  else {
    check(d.state==="approved","bad_decision",403);
    if (!row.connection) {
      sendNotice(s,row,"durable","pending",{channel:d.id,title:d.title,scope:d.scope},now);
    } else if (row.connection.state!=="revoked") {
      const wasPending=row.connection.state==="pending";
      activate(s,row,d,now);
      if (wasPending) sendNotice(s,row,"durable","active",row.connection,now);
    }
  }
  noteSupport(row,d,now);
  observeSoftware(row,p,now);
  return assertion(row);
}
export async function connectionAction({db,clock,exchange},op,a) {
  const get=s=>s.links.some(l=>l.id===a.room)?getLink(s,a.room):getRoom(s,a.room,false);
  const snapshot=await db.change(s=>{
    const row=get(s);
    if (row.invitation || (!row.host && !row.members.length && row.connection?.state==="revoked")) {
      const record=row.invitation??row.connection;
      check(op==="revoke_peer" && a.peer===record.peer && a.fingerprint===record.fingerprint,
        "signed_join_required",403);
      if (row.invitation) withdraw(s,row,clock());
      return s;
    }
    const id=matchIdentity(s,row);
    if (op==="connect_peer") decide(s,row,a,clock());
    if (op==="revoke_peer") {
      check(id.peer===a.peer && id.fingerprint===a.fingerprint &&
        row.connection,"confirm_peer",403);
      withdraw(s,row,clock());
    }
    check(row.connection,"owner_approval_required",403);
    return s;
  },clock());
  const row=get(snapshot),c=row.connection;
  if (!row.host && !row.members.length) return connectionView(c);
  if (op==="connect_peer" && c.state==="active") return connectionView(c);
  // Commit locally before network I/O. A lost answer can be reconciled by
  // either owner with sync_peer without replaying a decision or its prompt.
  let receipt;
  try {
    receipt=await exchange(snapshot,c.site,row.host?row.pub:row.members[0].pub,
      "connection.sync",{room:c.room,peer:c.peer,side:row.host?"guest":"host",...assertion(row)});
  } catch {
    return {...connectionView(c),confirmed:false};
  }
  return db.change(s=>{
    consume(s,receipt,clock());
    const current=get(s), id=matchIdentity(s,current), live=current.connection;
    check(live && id.peer===c.peer && id.key===c.key && id.fingerprint===c.fingerprint &&
      live.local===c.local,"changed_decision",403);
    if (receipt.data.state==="revoked") withdraw(s,current,clock());
    else if (receipt.data.state==="approved") activate(s,current,receipt.data,clock());
    else check(receipt.data.state==="waiting" && live.state==="pending","peer_not_ready",409);
    noteSupport(current,receipt.data,clock());
    observeSoftware(current,receipt,clock());
    return {...connectionView(current.connection),confirmed:true};
  },clock());
}
