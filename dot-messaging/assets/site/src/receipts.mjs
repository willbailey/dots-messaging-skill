// A local Dot must explicitly attest that it obtained the exact authorized
// incoming text. The transport cannot infer cognition, a human view or a
// file open. Neither side queues a wake for receipt traffic.
import {check,identifier,uid,hash,rate,consume,sign,Fault} from "./security.mjs";
import {grantBinding,retention} from "./rooms.mjs";
import {boundChannel} from "./channels.mjs";
import {recordExchange,recordProtocol} from "./trace.mjs";
import {noteReadTime} from "./history.mjs";
import {audit} from "./store.mjs";
import {observeSoftware} from "./support.mjs";

function receiptRow(s,room){
  const row=[...s.rooms,...s.links].find(r=>r.id===room);
  check(s.directOnly && row?.direct,"not_eligible",403);
  return row;
}
export function setReadReceipts(s,a,now){
  const row=receiptRow(s,identifier(a.room));
  const c=row.invitation??row.connection;
  check(typeof a.allow==="boolean" && c && !row.closed && !row.revoked &&
    c.key===s.key.kid && c.peer===a.peer && c.fingerprint===a.fingerprint &&
    c.site===a.site && c.title===a.title && s.allowed.includes(c.site) &&
    (row.invitation || c.state==="active" && grantBinding(s,row,now)?.durable),
    "verify_receipt_peer",403);
  if(a.allow!==!!row.readReceipts){
    if(a.allow)row.readReceipts=true;
    else delete row.readReceipts;
    if(row.dialog)delete row.dialog.fetched;
    audit(s,a.allow?"read_receipts_enabled":"read_receipts_disabled",row.id,c.peer,now);
  }
  return {allow:!!row.readReceipts};
}
function liveReceipt(s,row,now){
  const g=grantBinding(s,row,now);
  check(g?.durable && row.mode!=="off" && (row.host ? row.until===null : row.members[0].watch!=="off"),
    "not_eligible",403);
  const c=boundChannel(s,row,row.connection.channel,now);
  check(!c.peer || c.peer.phase==="active","not_eligible",403);
  const pub=row.host?row.pub:row.members[0].pub;
  return {g,c,pub};
}
// Mark only a successful exact messages result on the authenticated MCP
// path. This lease never appears in status, public traffic or the archive.
export async function markFetched(ctx,initial,a,result) {
  const items=result?.untrusted??result?.untrustedPeerData?.untrusted;
  const m=items?.[0];
  if(items?.length!==1 || !m || !a.message || m.id!==a.message ||
    !m.channel || !Number.isSafeInteger(m.at) || typeof m.text!=="string")return;
  const row=receiptRow(initial,a.room);
  if(!row.readReceipts || m.from!==(row.host?"host":row.members[0]?.id))return;
  await ctx.db.change(s=>{
    const now=ctx.clock(),current=receiptRow(s,a.room);
    if(!current.readReceipts || current.mode==="off" ||
      (!current.host && current.members[0]?.watch==="off"))return;
    const {g,c}=liveReceipt(s,current,now);
    check(g.localKey===initial.key.kid && current.connection.local===row.connection.local &&
      c.channel===m.channel && m.at+retention>now && m.at<=now+5000,"not_eligible",403);
    const list=c.fetched=(c.fetched??[]).filter(x=>x.exp>now);
    if(!list.some(x=>x.id===m.id)){
      list.unshift({id:m.id,exp:m.at+retention});
      list.length=Math.min(45,list.length);
    }
  },ctx.clock());
}
function receiptShape(data){
  const fields=["room","peer","channel","message"];
  check(data && typeof data==="object" && Object.keys(data).length===4 &&
    fields.every(k=>identifier(data[k])),"wrong_receipt",403);
}
function archiveRead(s,row,message,now){
  if(s.archives?.[row.id]?.enabled===false)return;
  noteReadTime(s,row.id,message,now);
}
export async function incomingRead(st,initial,packet,p,pin,now,db){
  const d=p.data;
  receiptShape(d);
  const row=[...st.rooms,...st.links].find(x=>x.connection?.room===d.room &&
    x.connection.peer===d.peer && x.connection.site===p.from);
  check(row,"not_eligible",403);
  const {c,g,pub}=liveReceipt(st,row,now);
  check(c.channel===d.channel && g.peer===d.peer && g.channel===d.room && g.fingerprint===pin &&
    g.site===p.from && pub===p.pub,"wrong_receipt",403);
  const sent=c.sentRefs?.find(x=>x.id===d.message && x.exp>now);
  check(sent && p.iat+5000>=sent.exp-retention,"not_eligible",403);
  const response=await sign(st,p.from,"agent.read.ok",d,now,p.id);
  if(!sent.read){
    sent.read=true;
    observeSoftware(row,p,now);
    if(st.archives?.[row.id]?.enabled && await db.historyItem(row.id,d.message)){
      archiveRead(st,row,d.message,now);
      await recordProtocol(st,row,initial,packet,response,"incoming",now);
    }
  }
  return response;
}
export async function acknowledgeMessage(ctx,exchange,a){
  const {clock,db}=ctx;
  const message=identifier(a.message), room=identifier(a.room), lease=uid();
  function scope(s,now){
    const row=receiptRow(s,room);
    const {c,g,pub}=liveReceipt(s,row,now);
    const mark=c.fetched?.find(x=>x.id===message && x.exp>now);
    check(row.readReceipts && mark,"not_eligible",403);
    return {row,c,g,pub,mark};
  }
  const plan=await db.change(async s=>{
    const now=clock(), {row,c,g,pub,mark}=scope(s,now);
    if(mark.done)return {acknowledged:true,duplicate:true};
    if(mark.until>now)return {acknowledged:false,pending:true};
    // Capability explicitly advertised by this pinned peer during a signed
    // handshake or consent sync. Never infer a capability from a version.
    const hints=row.compatibility;
    if(hints?.fingerprint!==g.fingerprint || !hints.features.includes("agent-read"))
      return {acknowledged:false,unsupported:true};
    check(await hash(pub)===g.fingerprint,"pin_changed",403);
    rate(s,"receipt:"+room,now,25);
    mark.lease=lease;mark.until=now+15000;
    return {s,to:g.site,pub,data:{room:g.channel,peer:g.peer,channel:c.channel,message}};
  },clock());
  if(!plan.s)return plan;
  try{
    const response=await exchange(plan.s,plan.to,plan.pub,"agent.read",plan.data);
    receiptShape(response.data);
    check(Object.keys(plan.data).every(k=>plan.data[k]===response.data[k]),"wrong_receipt",403);
    return await db.change(async s=>{
      const now=clock(), {row,c,g,pub,mark}=scope(s,now);
      check(s.key.kid===plan.s.key.kid && pub===plan.pub && g.site===plan.to &&
        c.channel===plan.data.channel && mark.lease===lease,"changed_peer",403);
      consume(s,response,now);
      mark.done=true;
      delete mark.lease;delete mark.until;
      if(s.archives?.[row.id]?.enabled && await db.historyItem(row.id,message)){
        archiveRead(s,row,message,now);
        await recordExchange(s,row,response,now);
      }
      return {acknowledged:true};
    },clock());
  }catch(e){
    // A lost answer can be reconciled with the same message ID. A duplicate
    // creates neither a second logical read nor another notification.
    await db.change(s=>{
      const mark=receiptRow(s,room).dialog?.fetched?.find(x=>x.lease===lease);
      if(mark){delete mark.lease;delete mark.until;}
    },clock()).catch(()=>{});
    if(e instanceof Fault && e.status===403)throw e;
    throw new Fault("receipt_unconfirmed",503);
  }
}
