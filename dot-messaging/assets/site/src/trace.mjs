// Only validated, authorized message operations reach the archive. Transport
// verification alone is insufficient. Never mutate a signed payload to log it.
import {uid,identifier,hash} from "./security.mjs";
import {grantBinding,retention} from "./rooms.mjs";
import {stageProtocol} from "./history.mjs";
import {projectPacket} from "./packet.mjs";
import {observeSoftware} from "./support.mjs";

const protocolPairs = new WeakMap();
const protocolKinds = new Set(["channel.message","notice","post","read","peer.deliver","peer.read","agent.read"]);

// Keep wire strings off objects used by the app, tools and network. A reply is
// only an index into this ephemeral map until the operation is committed.
export function rememberExchange(initial,request,response,proof) {
  if (!initial.directOnly || !protocolKinds.has(proof.kind.slice(0,-3))) return;
  const pair={initial,request,response,proof};
  protocolPairs.set(proof,pair);
  if (proof.kind==="notice.ok" && proof.data && typeof proof.data==="object")
    protocolPairs.set(proof.data,pair);
}
export async function recordExchange(s,row,proof,now) {
  const pair=protocolPairs.get(proof);
  if (!pair || s.owner!==pair.initial.owner || s.key.kid!==pair.initial.key.kid) return;
  // notice.ok is indexed by its payload too. Use only the verified envelope.
  observeSoftware(row,pair.proof,now);
  await recordProtocol(s,row,pair.initial,pair.request,pair.response,"outgoing",now);
}
export async function recordProtocol(s,row,initial,request,response,direction,now) {
  if (!row?.direct || !s.directOnly || s.owner!==initial.owner || s.key.kid!==initial.key.kid ||
    row.closed || row.revoked || row.connection?.state==="revoked") return;
  const room=row.id, old=initial.archives?.[room], current=s.archives?.[room];
  if (old?.enabled===false || current?.enabled===false ||
      (old?.erasures??0)!==(current?.erasures??0)) return;
  const grant=grantBinding(s,row,now,true);
  if (!grant) return;
  const req=JSON.parse(request.body),res=JSON.parse(response.body),d=req.data;
  if (!protocolKinds.has(req.kind) || d.room!==grant.channel || d.peer!==grant.peer ||
    req.id!==res.reply || res.kind!==req.kind+".ok" ||
    (d.channel!==undefined && d.channel!==row.dialog?.channel)) return;
  const [local,remote]=direction==="incoming"?[res,req]:[req,res];
  if (remote.from!==grant.site || local.to!==grant.site || local.from!==s.origin ||
      remote.to!==s.origin || local.pub!==s.key.pub || await hash(remote.pub)!==grant.fingerprint) return;
  const message=d.message ?? d.ref?.id ?? res.data?.id;
  // Correlate only the exact message assigned by the operation. A malicious
  // extension field must never substitute the ID of an unrelated saved item.
  if (req.kind==="post" || req.kind==="channel.message") {
    if (message!==res.data?.id) return;
  } else if (req.kind==="peer.deliver") {
    if (message!==d.ref?.id || message!==res.data?.receipt?.id || d.ref.at+retention<=now) return;
  } else if (req.kind==="read") {
    if (res.data?.untrusted?.length!==1 || res.data.untrusted[0]?.id!==message) return;
  } else if (req.kind==="peer.read") {
    if (message!==res.data?.message) return;
  } else if (req.kind==="agent.read") {
    if (!grant.durable || !row.dialog?.ticket || row.dialog.closed ||
        !["room","peer","channel","message"].every(k=>d[k]===res.data?.[k])) return;
  } else if (message!==res.data?.received) return;
  if (typeof message!=="string") return;
  try { identifier(message); } catch { return; }
  const pair=await Promise.all([projectPacket(request,direction,now),
    projectPacket(response,direction==="incoming"?"outgoing":"incoming",now)]);
  if (pair.some(p=>!p)) return;
  const jobs=req.kind==="agent.read"?[]:s.jobs.filter(j=>j.room===room && j.message===message).map(j=>j.id);
  for (const detail of pair) {
    const ref=uid();
    if (!stageProtocol(s,room,message,ref,detail)) continue;
    ((s.archives??={})[room]??={enabled:true}).hasProtocol=true;
    const recent=s.protocol??=[];
    recent.unshift({room,message,ref,kind:detail.kind,direction:detail.direction,at:now,
      ...(detail===pair[0] && jobs.length?{jobs}:{})});
    if (recent.length>40) recent.length=40;
  }
}
