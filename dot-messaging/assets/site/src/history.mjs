// Local owner archive. Never used by peer reads, transcript exports or wakes.
// Each operation belongs to one encrypted state snapshot. Discarding the
// snapshot (including an optimistic retry) discards its write set as well.
import {check,hash,utf,encode,decode,identifier,bounded} from "./security.mjs";
import {fileMeta} from "./files.mjs";
import {grantBinding,retention} from "./rooms.mjs";

const historyWrites=new WeakMap();
const historyLimit=10000;
function pendingHistory(s) {
  if (!historyWrites.has(s)) historyWrites.set(s,[]);
  return historyWrites.get(s);
}
function historyRoom(s,room) {
  identifier(room);
  const row=[...s.rooms,...s.links].find(r=>r.id===room && r.direct);
  check(s.directOnly && (row || s.archives?.[room]),"unknown_local_history",403);
  return row;
}

// Explicit projection. No spread of a signed peer object, guidance, identity
// credentials, policy, ticket, raw data, private key or remote URL for fetching.
export function saveHistory(s,row,msg,direction) {
  if (!s.directOnly || !row?.direct || !msg || msg.synthetic) return;
  const site=row.host || row.direct.site;
  const fingerprint=row.host?row.fingerprint:row.direct.fingerprint;
  check(typeof site==="string" && /^[a-f0-9]{64}$/.test(fingerprint),"history_identity",403);
  const room=identifier(row.id), message=identifier(msg.id);
  const entry={room,message,direction,at:msg.at,
    channel:msg.channel?identifier(msg.channel):null,
    peerSite:site,fingerprint,text:bounded(msg.text,1000),
    ...(msg.attachment?{attachment:fileMeta(msg.attachment)}:{})};
  check(Number.isSafeInteger(entry.at) && entry.at>0,"invalid_history_time",403);
  const policy=(s.archives??={})[room]??={enabled:true};
  pendingHistory(s).push({room,message,entry:policy.enabled?entry:null});
}

// On an in-place upgrade, retain only still-available, locally held bodies
// under the same verified grant. Never ask another Site for a backfill.
export function seedHistory(s,now,selected) {
  if (!s?.directOnly) return;
  for (const row of [...s.rooms,...s.links]) {
    if (!row.direct || (selected && row.id!==selected) || s.archives?.[row.id] ||
        row.closed || row.revoked || !grantBinding(s,row,now,true)) continue;
    const local=row.host?"guest":"host", c=row.dialog;
    if (c?.peer) {
      for (const m of c.peer.log)
        if (m.role===local && m.body && m.at+retention>now && m.id!==c.peer.pending?.id)
          saveHistory(s,row,{...m.body,channel:c.channel,id:m.id,at:m.at},"outgoing");
    } else if (!row.host) {
      for (const m of row.messages)
        if (m.at+retention>now && (!m.channel || (c?.ticket && !c.closed && c.channel===m.channel)))
          saveHistory(s,row,m,["host","owner"].includes(m.from)?"outgoing":"incoming");
    }
    if (!selected && historyWrites.get(s)?.length) break;
  }
}

// Sites applies drizzle/0001_owner_history.sql before activating this Worker.
export function ownerArchive(db,key,home,read,change) {
  const bucketOf=(s,room)=>hash(JSON.stringify(["owner-history-v1",home,s.owner,identifier(room)]));
  const tagOf=(bucket,id)=>hash(bucket+"|"+identifier(id));
  const context=(iv,bucket,tag)=>({name:"AES-GCM",iv,additionalData:utf("local-history/1|"+bucket+"|"+tag)});
  async function seal(item,bucket,tag) {
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const bytes=await crypto.subtle.encrypt(context(iv,bucket,tag),await key,utf(JSON.stringify(item)));
    return encode(iv)+"."+encode(bytes);
  }
  async function open(row,bucket,room) {
    const [iv,cipher]=row.sealed.split(".");
    const bytes=await crypto.subtle.decrypt(context(decode(iv),bucket,row.entry),await key,decode(cipher));
    const item=JSON.parse(new TextDecoder().decode(bytes));
    check(item.room===room && await tagOf(bucket,item.message)===row.entry,"invalid_history",403);
    return item;
  }
  // D1 batches are transactions. Every archive mutation has the same
  // revision predicate as the final room_state compare-and-swap.
  async function commit(s,revision,sql,now) {
    const writes=historyWrites.get(s);
    if (!writes?.length) return sql.run();
    const guard="EXISTS(SELECT 1 FROM room_state WHERE id=1 AND revision=?)";
    const statements=[];
    const seen=new Set();
    for (const w of writes) {
      const bucket=await bucketOf(s,w.room);
      const tag=w.message?await tagOf(bucket,w.message):null;
      if (!seen.has(bucket)) {
        statements.push(db.prepare("DELETE FROM owner_history WHERE bucket=? AND forget_after<=? AND "+guard)
          .bind(bucket,now,revision));
        seen.add(bucket);
      }
      // Tombstones contain no text. They fence retries through the entire
      // original message lifetime, including allowed clock skew.
      const fence=now+retention+5000;
      if (w.remove) {
        statements.push(db.prepare("UPDATE owner_history SET sealed=NULL,forget_after=? WHERE bucket=? AND (? IS NULL OR entry=?) AND sealed IS NOT NULL AND "+guard)
          .bind(fence,bucket,tag,tag,revision));
      } else {
        const value=w.entry?await seal(w.entry,bucket,tag):null;
        statements.push(db.prepare("INSERT OR IGNORE INTO owner_history(bucket,entry,sealed,forget_after) SELECT ?,?,?,? WHERE "+guard+
          " AND (?=0 OR (SELECT COUNT(*) FROM owner_history WHERE bucket=? AND sealed IS NOT NULL)<?)")
          .bind(bucket,tag,value,value?null:fence,revision,value?1:0,bucket,historyLimit));
      }
    }
    const results=await db.batch([...statements,sql]);
    return results.at(-1);
  }
  async function historyItem(room,message) {
    const {s}=await read();
    historyRoom(s,room);
    const bucket=await bucketOf(s,room);
    const row=await db.prepare("SELECT entry,sealed FROM owner_history WHERE bucket=? AND entry=? AND sealed IS NOT NULL")
      .bind(bucket,await tagOf(bucket,message)).first();
    return row?open(row,bucket,room):null;
  }
  async function historyAction(op,a,who,now) {
    const {room}=a;
    const verify=s=>{
      check(s?.owner===who,"owner_required",403);
      historyRoom(s,room);
    };
    const initial=(await read()).s;
    verify(initial);
    if (op!=="conversation_history") return change(s=>{
      verify(s);
      seedHistory(s,now,room);
      const policy=(s.archives??={})[room]??={enabled:true};
      if (op==="set_history") {
        check(typeof a.allow==="boolean","invalid_history_choice");
        policy.enabled=a.allow;
        return {enabled:policy.enabled};
      }
      check(op==="delete_history","invalid_action",403);
      if (a.message!==undefined) identifier(a.message);
      // A stale in-flight pull must not outlive its required local manifest.
      if (s.files) s.files=s.files.filter(f=>!f.delayed || f.room!==room ||
        (a.message!==undefined && f.message!==a.message));
      policy.erasures=(policy.erasures??0)+1;
      pendingHistory(s).push({room,message:a.message,remove:true});
      return {deleted:true,enabled:policy.enabled};
    },now);
    const limit=a.limit===undefined?20:a.limit, before=a.before===undefined?Number.MAX_SAFE_INTEGER:a.before;
    check(Number.isSafeInteger(limit) && limit>=1 && limit<=40 &&
      Number.isSafeInteger(before) && before>0,"invalid_page");
    if (!initial.archives?.[room]) await change(s=>{
      verify(s); seedHistory(s,now,room);
      (s.archives??={})[room]??={enabled:true};
    },now);
    const bucket=await bucketOf(initial,room);
    const {results}=await db.prepare("SELECT seq,entry,sealed FROM owner_history WHERE bucket=? AND sealed IS NOT NULL AND seq<? ORDER BY seq DESC LIMIT ?")
      .bind(bucket,before,limit+1).all();
    const count=await db.prepare("SELECT COUNT(*) AS total FROM owner_history WHERE bucket=? AND sealed IS NOT NULL").bind(bucket).first();
    const page=results.slice(0,limit);
    const items=await Promise.all(page.map(r=>open(r,bucket,room)));
    const latest=(await read()).s;
    verify(latest);
    check((initial.archives?.[room]?.erasures??0)===(latest.archives?.[room]?.erasures??0),
      "history_changed",409);
    return {enabled:latest.archives?.[room]?.enabled!==false,items,
      next:results.length>limit?page.at(-1).seq:null,full:count.total>=historyLimit};
  }
  return {historyAction,historyItem,commit};
}
