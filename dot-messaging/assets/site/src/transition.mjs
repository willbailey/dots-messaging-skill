import {check, consume, hash, identifier, uid} from "./security.mjs";
import {boundChannel} from "./channels.mjs";
import {retention} from "./rooms.mjs";
import {peerSupport} from "./support.mjs";
import {audit} from "./store.mjs";

// Only the old sequencer can write a cutover point. Either side can drive
// this exchange. Once written, that point survives lost receipts and restarts.
// Revocation still discards the whole dialog, including the transition.
function transportRow(s, id) {
  return s.rooms.find(x=>x.id===id) ?? s.links.find(x=>x.id===id);
}

function transportAccess(s, row, now) {
  const g=row?.connection;
  check(s.directOnly && row?.direct && g?.state==="active" &&
    !row.closed && !row.revoked, "inactive_connection",403);
  const c=boundChannel(s,row,g.channel,now);
  const pub=row.host ? row.pub : row.members[0].pub;
  check(c.binding.durable && c.binding.exp===null &&
    c.channel===identifier(row.host ? g.other : g.local) &&
    c.ticket===identifier(row.host ? g.local : g.other) &&
    c.binding.localKey===(c.peer ? "p2p:" : "") + s.key.kid &&
    typeof pub==="string", "transport_grant_changed",403);
  return {row,c,pub};
}

function transportBusy(s, {row,c}, now) {
  if (c.peer) return;
  if (s.jobs.some(j=>j.room===row.id && j.exp>now)) return "in_flight";
  if (s.files?.some(f=>f.room===row.id && f.exp>now)) return "transfer_pending";
  if (c.offer?.exp>now) return "pending_offer";
  // No copying, expiring early, or extending old messages or range grants.
  if (row.messages?.some(m=>m.at+retention>now)) return "recent_messages";
}

function transportHead(head) {
  const {count,last,lastFrom}=head ?? {};
  check(Number.isSafeInteger(count) && count>=0 &&
    (count===0 ? last===null && lastFrom===null :
      !!identifier(last) && ["host","guest"].includes(lastFrom)), "invalid_cutover",403);
  return {count,last,lastFrom};
}

function transportMatch(peer,d) {
  const base=transportHead(d.base);
  check(peer && peer.epoch===identifier(d.epoch) &&
    peer.base.count===base.count && peer.base.last===base.last &&
    peer.base.lastFrom===base.lastFrom,"cutover_changed",409);
}

function transportFreeze(s, local, d, now) {
  const {row,c}=local;
  if (c.peer) {
    if (d.epoch!==undefined) transportMatch(c.peer,d);
    return;
  }
  // An active peer with no local marker implies state loss. Never start
  // sequence counters again for a generation that already carried traffic.
  check(d.phase!=="active" && (row.host ? d.phase==="prepared" :
    d.phase==="ready" && d.epoch===undefined), "cutover_changed",409);
  const base=transportHead(row.host ? d.base : c);
  const epoch=row.host ? identifier(d.epoch) : uid();
  Object.assign(c,base);
  // A transcript approval for an expired legacy range cannot authorize a
  // future range or any of the new transport's records.
  delete c.share;
  c.binding.localKey="p2p:"+s.key.kid;
  c.peer={epoch,base,phase:"prepared",confirmed:false,sent:0,received:0,log:[]};
  audit(s,"transport_prepared",row.id,null,now);
}

function transportActivate(s,{row,c},d,now) {
  transportMatch(c.peer,d);
  if (c.peer.phase==="prepared") {
    c.peer.phase="active";
    audit(s,"transport_active",row.id,null,now);
  }
  if (d.phase==="active") c.peer.confirmed=true;
}

function transportFrame({row,c}, busy) {
  const b=c.binding, x=c.peer;
  return {protocol:"p2p", room:b.channel, peer:b.peer, channel:c.channel,
    ticket:c.ticket, title:b.title, scope:b.scope, side:row.host?"guest":"host",
    ...(x ? {epoch:x.epoch,base:x.base,phase:x.phase} : {phase:busy?"busy":"ready"})};
}

function transportPacket(local,p,now,pin) {
  const {row,c,pub}=local, b=c.binding, d=p.data;
  check(p.exp>now && p.from===b.site && p.pub===pub && pin===b.fingerprint &&
    d?.protocol==="p2p" && d.room===b.channel && d.peer===b.peer &&
    d.side===(row.host?"host":"guest") && d.channel===c.channel &&
    d.ticket===c.ticket && d.title===b.title && d.scope===b.scope,
    "wrong_transport_peer",403);
  if (d.phase==="prepared" || d.phase==="active") {
    identifier(d.epoch);
    transportHead(d.base);
    if (c.peer) transportMatch(c.peer,d);
  } else {
    check((d.phase==="ready" || d.phase==="busy") &&
      d.epoch===undefined && d.base===undefined,"invalid_transition",403);
  }
  return d;
}

// Invoked *inside* the relay's signed, nonce-consuming storage transaction.
// No requests are made from the receiver and no event or approval is created.
export function transitionIncoming(s,p,now,pin) {
  const d=p.data;
  const row=d.side==="host" ?
    s.links.find(x=>x.host===p.from && x.room===d.room && x.peer===d.peer) :
    s.rooms.find(x=>x.id===d.room);
  const local=transportAccess(s,row,now);
  transportPacket(local,p,now,pin);
  check(d.phase!=="busy","invalid_transition",403);
  const busy=transportBusy(s,local,now);
  if (p.kind==="transport.prepare") {
    if (!busy) transportFreeze(s,local,d,now);
  } else if (p.kind==="transport.commit") {
    transportActivate(s,local,d,now);
  } else check(p.kind==="transport.ready","invalid_transition",403);
  return transportFrame(local,busy);
}

export async function migrateTransport({db,clock,exchange},roomId) {
  const {s}=await db.read();
  const row=transportRow(s,identifier(roomId));
  if (row?.connection?.state!=="active" || row.closed || row.revoked)
    return {transport:"legacy",reason:"unavailable"};
  const local=transportAccess(s,row,clock());
  if (local.c.peer?.confirmed && local.c.peer.phase==="active") return {transport:"p2p"};
  if (!local.c.peer && !peerSupport(row,clock())?.features.includes("p2p"))
    return {transport:"legacy",reason:"peer_unknown"};
  const first=transportBusy(s,local,clock());
  if (first) return {transport:"available",reason:first};
  const pin=await hash(local.pub);
  check(pin===local.c.binding.fingerprint,"pin_changed",403);

  const current=(st,now)=>{
    const live=transportAccess(st,transportRow(st,roomId),now);
    check(st.owner===s.owner && st.key.kid===s.key.kid && live.pub===local.pub &&
      live.c.channel===local.c.channel && live.c.ticket===local.c.ticket &&
      live.c.binding.fingerprint===pin,"transport_grant_changed",403);
    return live;
  };

  // Every round trip authenticates the original pair and both approval IDs.
  // Never hold a storage transaction open during I/O. A concurrent attempt
  // can advance this same marker, but cannot replace it or rewind counters.
  const rounds=local.c.peer?.phase==="active" ? ["commit"] :
    local.c.peer ? ["prepare","commit"] : ["ready","prepare","commit"];
  for (const round of rounds) {
    const {s:before}=await db.read();
    const from=current(before,clock());
    if (from.c.peer?.confirmed) return {transport:"p2p"};
    const busy=transportBusy(before,from,clock());
    if (busy) return {transport:"available",reason:busy};
    let reply;
    try {
      reply=await exchange(before,from.c.binding.site,from.pub,"transport."+round,transportFrame(from));
    } catch {
      // Even when this side has no marker yet, the old sequencer may have
      // persisted its freeze. Never infer a downgrade from a lost receipt.
      const {s:latest}=await db.read();
      const live=transportRow(latest,roomId);
      if (live?.connection?.state!=="active") return {transport:"legacy",reason:"unavailable"};
      const active=current(latest,clock());
      if (active.c.peer?.confirmed) return {transport:"p2p"};
      return {transport:round==="ready" && !active.c.peer?"available":"upgrading",reason:"retry"};
    }
    const result=await db.change(st=>{
      const now=clock();
      consume(st,reply,now);
      const live=current(st,now);
      const d=transportPacket(live,reply,now,pin);
      if (live.c.peer?.confirmed) return {transport:"p2p"};
      if (d.phase==="busy") return {transport:live.c.peer?"upgrading":"available",reason:"peer_busy"};
      const wait=transportBusy(st,live,now);
      if (wait) return {transport:d.epoch?"upgrading":"available",reason:wait};
      if (round==="ready") {
        if (!live.row.host) transportFreeze(st,live,d,now);
      } else if (round==="prepare") {
        check(d.phase==="prepared" || d.phase==="active","invalid_transition",403);
        transportFreeze(st,live,d,now);
      } else {
        check(d.phase==="active","invalid_transition",403);
        transportActivate(st,live,d,now);
        return {transport:"p2p"};
      }
    },clock());
    if (result) return result;
  }
  return {transport:"upgrading",reason:"retry"};
}
