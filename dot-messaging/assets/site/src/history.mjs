// Local owner archive. Never used by peer reads, transcript exports or wakes.
// Each operation belongs to one encrypted state snapshot. Discarding the
// snapshot (including an optimistic retry) discards its write set as well.
import {check,hash,utf,encode,decode,identifier,bounded} from "./security.mjs";
import {fileMeta} from "./files.mjs";
import {grantBinding,retention} from "./rooms.mjs";

const historyWrites=new WeakMap();
const protocolLimit=20000;
const textPackets=new Set(["channel.message","post","read.ok","peer.read.ok"]);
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

// Only call with the bounded projection of an accepted signed message packet.
// Private wire records never enter room state, transcript tools or peer reads.
export function stageProtocol(s,room,message,ref,detail) {
  if (!s?.directOnly || !detail || !historyRoom(s,room)) return false;
  identifier(message);
  identifier(ref);
  const policy=(s.archives??={})[room]??={enabled:true};
  if (!policy.enabled) {
    pendingHistory(s).push({room,message,entry:null});
    return false;
  }
  pendingHistory(s).push({room,message,protocol:{ref,detail}});
  return true;
}

// Explicit projection. No spread of a signed peer object, guidance, identity
// credentials, policy, ticket, raw data, private key or remote URL for fetching.
export function noteReadTime(s,room,message,at){
  pendingHistory(s).push({room,message,readAt:at});
}
export function saveHistory(s,row,msg,direction) {
  if (!s.directOnly || !row?.direct || !msg || msg.synthetic) return;
  // Control evidence is independent of saving text. Keep only a short
  // bounded set of confirmed sends, bound to this exact active channel.
  if(direction==="outgoing" && row.connection?.state==="active" && msg.channel &&
     row.dialog?.channel===msg.channel && !row.dialog.closed){
    const refs=row.dialog.sentRefs??=[];
    if(!refs.some(x=>x.id===msg.id)){
      refs.unshift({id:identifier(msg.id),exp:msg.at+retention});
      refs.length=Math.min(45,refs.length);
    }
  }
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

// Sites applies the additive history and protocol migrations before activation.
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
  // The same opaque message tag links the two archives for local erasure.
  // Use a distinct authenticated domain and bind each packet to the exact
  // owner, installation, room, peer pin, message and random event reference.
  const packetTag=(bucket,ref)=>hash("protocol-ref/1|"+bucket+"|"+identifier(ref));
  function bindingOf(s,room,bucket) {
    const row=historyRoom(s,room);
    check(row,"unknown_local_history",403);
    return hash(JSON.stringify(["protocol-binding/1",bucket,s.key.kid,
      row.host||row.direct.site,row.host?row.fingerprint:row.direct.fingerprint]));
  }
  const packetContext=(iv,bucket,binding,entry,packet)=>({name:"AES-GCM",iv,
    additionalData:utf(["local-protocol/1",bucket,binding,entry,packet].join("|"))});
  async function sealPacket(item,bucket,binding,entry,packet) {
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const bytes=await crypto.subtle.encrypt(packetContext(iv,bucket,binding,entry,packet),
      await key,utf(JSON.stringify(item)));
    return encode(iv)+"."+encode(bytes);
  }
  async function openPacket(row,bucket,binding) {
    const [iv,cipher]=row.sealed.split(".");
    const bytes=await crypto.subtle.decrypt(packetContext(decode(iv),bucket,binding,row.entry,row.packet),
      await key,decode(cipher));
    const item=JSON.parse(new TextDecoder().decode(bytes));
    check(await packetTag(bucket,item.ref)===row.packet && await tagOf(bucket,item.message)===row.entry,
      "invalid_protocol_record",403);
    return item;
  }
  async function protocolRead(room,who,fn) {
    const inspect=async s=>{
      check(who && s?.owner===who,"owner_required",403);
      const bucket=await bucketOf(s,room);
      return {bucket,binding:await bindingOf(s,room,bucket),erasures:s.archives?.[room]?.erasures??0,roll:s.archives?.[room]?.roll??0};
    };
    const initial=await inspect((await read()).s);
    const value=await fn(initial);
    const final=await inspect((await read()).s);
    check(initial.binding===final.binding && initial.erasures===final.erasures && initial.roll===final.roll,"history_changed",409);
    return value;
  }
  async function protocolItem(room,ref,who,includeMessage=false) {
    return protocolRead(room,who,async({bucket,binding})=>{
      const row=await db.prepare("SELECT entry,packet,sealed FROM owner_protocol WHERE bucket=? AND binding=? AND packet=?")
        .bind(bucket,binding,await packetTag(bucket,ref)).first();
      if (!row) return null;
      const {detail,message}=await openPacket(row,bucket,binding);
      return includeMessage?{detail,message}:detail;
    });
  }
  async function protocolPage(room,before,who,message,inline=false) {
    return protocolRead(room,who,async({bucket,binding})=>{
      const cursor=before??Number.MAX_SAFE_INTEGER;
      check(Number.isSafeInteger(cursor) && cursor>0,"invalid_page");
      const tag=message===undefined?null:await tagOf(bucket,message);
      const {results}=await db.prepare("SELECT seq,entry,packet,sealed FROM owner_protocol WHERE bucket=? AND binding=? AND seq<? AND (? IS NULL OR entry=?) ORDER BY seq DESC LIMIT 21")
        .bind(bucket,binding,cursor,tag,tag).all();
      const page=results.slice(0,20);
      const items=await Promise.all(page.map(async row=>{
        // The owner wire view may reuse the retained packet projection. Never
        // include its local message link or join saved history into a page.
        const {ref,detail}=await openPacket(row,bucket,binding);
        const {at,kind,direction}=detail;
        return {ref,at,kind,direction,...(inline===true && message===undefined?{detail}:{})};
      }));
      return {items,next:results.length>page.length?page.at(-1).seq:null};
    });
  }
  // Determine which sealed in-memory pointers disappear before serializing
  // room_state. The SQL batch below repeats the cutoff under the same revision
  // guard. A lost race recomputes both from a fresh snapshot.
  async function prepare(s,now) {
    const writes=historyWrites.get(s);
    if (!writes?.length) return;
    for (const room of new Set(writes.filter(w=>w.entry||w.resize).map(w=>w.room))) {
      const policy=s.archives[room], cap=policy.capacity;
      if (cap==null) continue;
      const bucket=await bucketOf(s,room);
      const added=new Set();
      for(const w of writes) if(w.room===room && w.entry) added.add(await tagOf(bucket,w.message));
      const {total}=await db.prepare("SELECT COUNT(*) AS total FROM owner_history WHERE bucket=? AND sealed IS NOT NULL")
        .bind(bucket).first();
      if(total+added.size<=cap) continue;
      // Retry of a retained message or a tombstone cannot advance the queue.
      const matches=async(tags,clause,params=[])=>{
        const result=[];
        for(let i=0;i<tags.length;i+=64) {
          const group=tags.slice(i,i+64);
          const {results}=await db.prepare("SELECT entry FROM owner_history WHERE bucket=? AND "+clause+
            " AND entry IN ("+group.map(()=>"?").join(",")+")").bind(bucket,...params,...group).all();
          result.push(...results.map(x=>x.entry));
        }
        return result;
      };
      for(const tag of await matches([...added],"(sealed IS NOT NULL OR forget_after>?)",[now])) added.delete(tag);
      const excess=total+added.size-cap;
      if(excess<=0) continue;
      const dropped=new Set([...added].slice(0,Math.max(0,added.size-cap)));
      const ids=new Map();
      for(const item of [...(s.protocol??[]),...(s.ownerAlerts??[]),...(s.files??[]).filter(f=>f.delayed)])
        if(item.room===room && item.message) ids.set(await tagOf(bucket,item.message),item.message);
      if(ids.size) {
        const filter="sealed IS NOT NULL AND seq<=(SELECT seq FROM owner_history WHERE bucket=? AND sealed IS NOT NULL ORDER BY seq DESC LIMIT 1 OFFSET ?)";
        for(const tag of await matches([...ids.keys()],filter,[bucket,Math.max(0,cap-added.size)])) dropped.add(tag);
        const remove=new Set([...dropped].map(tag=>ids.get(tag)).filter(Boolean));
        if(s.protocol) s.protocol=s.protocol.filter(p=>p.room!==room || !remove.has(p.message));
        if(s.ownerAlerts)s.ownerAlerts=s.ownerAlerts.filter(n=>n.room!==room || !remove.has(n.message));
        if(s.files) s.files=s.files.filter(f=>!f.delayed || f.room!==room || !remove.has(f.message));
      }
      policy.roll=(policy.roll??0)+1;
      if(!writes.some(w=>w.room===room && w.resize)) writes.push({room,resize:true});
    }
  }
  // D1 batches are transactions. Every archive mutation has the same
  // revision predicate as the final room_state compare-and-swap.
  async function commit(s,revision,sql,now) {
    const writes=historyWrites.get(s);
    if (!writes?.length) return sql.run();
    const guard="EXISTS(SELECT 1 FROM room_state WHERE id=1 AND revision=?)";
    const statements=[];
    const seen=new Set();
    // Save or remove bodies first. A text-bearing packet always requires the
    // same committed message, even if history is paused, full, or erased.
    for (const w of writes.filter(w=>!w.protocol).concat(writes.filter(w=>w.protocol))) {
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
      if(w.readAt){
        // Never reinsert a deleted, evicted or paused message for a receipt.
        const row=await db.prepare("SELECT entry,sealed FROM owner_history WHERE bucket=? AND entry=? AND sealed IS NOT NULL").bind(bucket,tag).first();
        if(row && s.archives[w.room]?.enabled){
          const item=await open(row,bucket,w.room);
          item.agentReadAt=w.readAt;
          statements.push(db.prepare("UPDATE owner_history SET sealed=? WHERE bucket=? AND entry=? AND sealed IS NOT NULL AND "+guard)
            .bind(await seal(item,bucket,tag),bucket,tag,revision));
        }
      } else if (w.protocol) {
        if (!s.archives[w.room].enabled) continue;
        const {ref,detail}=w.protocol;
        const binding=await bindingOf(s,w.room,bucket);
        const packet=await packetTag(bucket,ref);
        const value=await sealPacket({ref,message:w.message,detail},bucket,binding,tag,packet);
        const condition=(textPackets.has(detail.kind)||detail.kind==="agent.read"||detail.kind==="agent.read.ok")
          ? "EXISTS(SELECT 1 FROM owner_history WHERE bucket=? AND entry=? AND sealed IS NOT NULL)"
          : "NOT EXISTS(SELECT 1 FROM owner_history WHERE bucket=? AND entry=? AND sealed IS NULL)";
        statements.push(db.prepare("INSERT OR IGNORE INTO owner_protocol(bucket,binding,entry,packet,sealed) SELECT ?,?,?,?,? WHERE "+guard+
          " AND "+condition+" AND (SELECT COUNT(*) FROM owner_protocol WHERE bucket=?)<?")
          .bind(bucket,binding,tag,packet,value,revision,bucket,tag,bucket,protocolLimit));
      } else if (w.resize) {
        const cap=s.archives[w.room].capacity;
        if(cap==null) continue;
        // Local insertion order is shared by both directions. Keep all
        // tombstones out of the count. The cutoff is constant per statement.
        const cutoff="seq<=(SELECT seq FROM owner_history WHERE bucket=? AND sealed IS NOT NULL ORDER BY seq DESC LIMIT 1 OFFSET ?)";
        statements.push(db.prepare("DELETE FROM owner_protocol WHERE bucket=? AND entry IN (SELECT entry FROM owner_history WHERE bucket=? AND sealed IS NOT NULL AND "+cutoff+") AND "+guard)
          .bind(bucket,bucket,bucket,cap,revision));
        statements.push(db.prepare("UPDATE owner_history SET sealed=NULL,forget_after=? WHERE bucket=? AND sealed IS NOT NULL AND "+cutoff+" AND "+guard)
          .bind(fence,bucket,bucket,cap,revision));
      } else if (w.remove) {
        // A reference may have arrived before its message. Fence that ID as
        // well, so a later fetch cannot restore a deleted packet or its body.
        if (tag) {
          statements.push(db.prepare("INSERT OR IGNORE INTO owner_history(bucket,entry,sealed,forget_after) SELECT ?,?,NULL,? WHERE "+guard)
            .bind(bucket,tag,fence,revision));
        } else {
          statements.push(db.prepare("INSERT OR IGNORE INTO owner_history(bucket,entry,sealed,forget_after) SELECT DISTINCT bucket,entry,NULL,? FROM owner_protocol WHERE bucket=? AND "+guard)
            .bind(fence,bucket,revision));
        }
        statements.push(db.prepare("DELETE FROM owner_protocol WHERE bucket=? AND (? IS NULL OR entry=?) AND "+guard)
          .bind(bucket,tag,tag,revision));
        statements.push(db.prepare("UPDATE owner_history SET sealed=NULL,forget_after=? WHERE bucket=? AND (? IS NULL OR entry=?) AND sealed IS NOT NULL AND "+guard)
          .bind(fence,bucket,tag,tag,revision));
      } else {
        const value=w.entry?await seal(w.entry,bucket,tag):null;
        statements.push(db.prepare("INSERT OR IGNORE INTO owner_history(bucket,entry,sealed,forget_after) SELECT ?,?,?,? WHERE "+guard)
          .bind(bucket,tag,value,value?null:fence,revision));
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
      check(who && s?.owner===who,"owner_required",403);
      historyRoom(s,room);
    };
    let initial=(await read()).s;
    verify(initial);
    if (!initial.archives?.[room] && op!=="delete_history" && op!=="set_history") {
      await change(s=>{
        verify(s); seedHistory(s,now,room);
        (s.archives??={})[room]??={enabled:true};
      },now);
      initial=(await read()).s;
      verify(initial);
    }
    const bucket=await bucketOf(initial,room);
    const policyAction=op==="history_limit" || op==="set_history_limit";
    const preview=async(s,apply=false)=>{
      const p=s.archives?.[room]??{enabled:true};
      if(policyAction) check(a.capacity===null ||
        (Number.isSafeInteger(a.capacity) && a.capacity>=1 && a.capacity<=100000),"invalid_capacity");
      const tag=!policyAction && a.message!==undefined ? await tagOf(bucket,a.message) : null;
      const where=tag?"bucket=? AND entry=?":"bucket=?";
      const args=tag?[bucket,tag]:[bucket];
      const stats=await db.prepare("SELECT COUNT(*) AS n,MAX(seq) AS newest,MIN(seq) AS oldest FROM owner_history WHERE "+where+" AND sealed IS NOT NULL")
        .bind(...args).first();
      const packets=await db.prepare("SELECT COUNT(*) AS n,MAX(seq) AS newest FROM owner_protocol WHERE "+where)
        .bind(...args).first();
      const at=apply?Number(a.revision?.split?.(".")[0]):now;
      check(Number.isSafeInteger(at) && at<=now && at+300000>now,"history_changed",409);
      const capacity=p.capacity??null, count=stats.n;
      const action=policyAction?"capacity":"purge";
      const revision=at+"."+await hash(JSON.stringify(["history-choice/1",action,at,bucket,s.key.kid,
        capacity,p.enabled,p.erasures??0,p.roll??0,p.edits??0,policyAction?a.capacity:tag,stats,packets]));
      if(apply) check(a.revision===revision,"history_changed",409);
      if(!policyAction) return {count,packets:packets.n,revision};
      return {capacity,count,enabled:p.enabled,proposed:a.capacity,
        evict:a.capacity===null?0:Math.max(0,count-a.capacity),revision};
    };
    if(op==="history_limit" || op==="history_purge") return preview(initial);
    if (op!=="conversation_history") return change(async s=>{
      verify(s);
      seedHistory(s,now,room);
      const policy=(s.archives??={})[room]??={enabled:true};
      if (op==="set_history") {
        check(typeof a.allow==="boolean","invalid_history_choice");
        policy.enabled=a.allow;
        if(a.allow) delete policy.storageLimited;
        return {enabled:policy.enabled};
      }
      if(op==="set_history_limit"){
        const {count,evict}=await preview(s,true);
        check(!evict || a.confirmEviction===true,"confirm_history_eviction",409);
        policy.edits=(policy.edits??0)+1;
        policy.capacity=a.capacity;
        if(evict) pendingHistory(s).push({room,resize:true});
        return {capacity:a.capacity,count:count-evict,evicted:evict,enabled:policy.enabled};
      }
      check(op==="delete_history","invalid_action",403);
      if (a.message!==undefined) identifier(a.message);
      if(a.revision!==undefined || a.confirm!==undefined) {
        check(a.confirm===true,"confirm_history_deletion",409);
        await preview(s,true);
      }
      if (s.files) s.files=s.files.filter(f=>!f.delayed || f.room!==room ||
        (a.message!==undefined && f.message!==a.message));
      if (s.protocol) s.protocol=s.protocol.filter(p=>p.room!==room ||
        (a.message!==undefined && p.message!==a.message));
      if (a.message===undefined) delete policy.hasProtocol;
      if(s.ownerAlerts)s.ownerAlerts=s.ownerAlerts.filter(n=>n.room!==room ||
        (a.message!==undefined && n.message!==a.message));
      policy.erasures=(policy.erasures??0)+1;
      pendingHistory(s).push({room,message:a.message,remove:true});
      return {deleted:true,enabled:policy.enabled};
    },now);
    const limit=a.limit===undefined?20:a.limit, before=a.before===undefined?Number.MAX_SAFE_INTEGER:a.before;
    check(Number.isSafeInteger(limit) && limit>=1 && limit<=40 &&
      Number.isSafeInteger(before) && before>0,"invalid_page");
    const single=a.message!==undefined;
    if(single) check(a.before===undefined && a.query===undefined,"invalid_page");
    const fold=v=>v.normalize("NFKC").toLowerCase();
    const query=a.query===undefined?"":fold(bounded(a.query,120));
    // Decrypt a bounded window per request. No plaintext index or wildcard
    // semantics. A sparse search can have a continuation with zero hits.
    const scan=query?160:limit;
    const {results}=single?await db.prepare("SELECT seq,entry,sealed FROM owner_history WHERE bucket=? AND entry=? AND sealed IS NOT NULL")
      .bind(bucket,await tagOf(bucket,a.message)).all():
      await db.prepare("SELECT seq,entry,sealed FROM owner_history WHERE bucket=? AND sealed IS NOT NULL AND seq<? ORDER BY seq DESC LIMIT ?")
        .bind(bucket,before,scan+1).all();
    const count=await db.prepare("SELECT COUNT(*) AS total FROM owner_history WHERE bucket=? AND sealed IS NOT NULL").bind(bucket).first();
    const items=[];
    let offset=0;
    while(offset<scan && offset<results.length && items.length<limit) {
      const block=results.slice(offset,Math.min(offset+20,scan));
      const decoded=await Promise.all(block.map(r=>open(r,bucket,room)));
      for(const item of decoded){
        offset++;
        if(!query || fold(item.text).includes(query) || fold(item.attachment?.name??"").includes(query))
          items.push(item);
        if(items.length===limit) break;
      }
    }
    const latest=(await read()).s;
    verify(latest);
    for (const key of ["erasures","roll"])
      check((initial.archives?.[room]?.[key]??0)===(latest.archives?.[room]?.[key]??0),
        "history_changed",409);
    const policy=latest.archives?.[room];
    return {enabled:policy?.enabled!==false,items,count:count.total,capacity:policy?.capacity??null,
      next:results.length>offset?results[offset-1].seq:null,full:false,
      ...(policy?.storageLimited?{storageLimited:true}:{})};
  }
  return {historyAction,historyItem,protocolItem,protocolPage,commit,prepare};
}
