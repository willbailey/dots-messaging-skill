import {newestDirectRows} from "./store.mjs";
import {savedFile,savedFileStatus} from "./files.mjs";
import { check, origin, bounded, hash, Fault,identifier } from "./security.mjs";
import { currentAccess, grantBinding, status } from "./rooms.mjs";
import { boundChannel } from "./channels.mjs";
import { peerSupport } from "./support.mjs";

// Never expose the audit subject, raw action, room ID, configuration or
// transport payload. Unknown actions stay private until explicitly mapped.
const activityKinds = {
  connection: {
    enrolled: "Site connected", create_direct: "Invitation created",
    requested: "Peer verified", host_verified: "Host verified",
    peer_connected: "Connection activated", channel_closed: "Channel closed",
    transport_prepared: "Peer-to-peer upgrade started",
    transport_active: "Peer-to-peer activated",
    settings: "Channel settings changed", site_allowed: "Site allowed",
    site_removed: "Site removed", rotate_key: "Identity rotated",
    send_once: "Conversation started", "ongoing/start": "Conversation started",
    "ongoing/peer_start": "Peer started a conversation",
  },
  permission: {
    "approve/read": "Read access granted", "approve/post": "Messaging access granted",
    "approve/negotiate": "Negotiation access granted", "link/approve": "Local access granted",
    "link/revoke": "Local access revoked", peer_revoked: "Connection revoked",
    invitation_revoked: "Invitation withdrawn", revoke: "Access revoked",
    block: "Peer blocked", deny: "Request declined", reset: "Previous decision cleared",
    "peer_approved/post": "Ongoing messaging approved",
    "peer_approved/negotiate": "Ongoing negotiation approved",
    channel_approved: "Channel approved", transcript_approved: "Transcript range approved",
    incoming_edited:"Incoming instructions edited", incoming_reset:"Incoming instructions reset",
    instructions_edited:"Connection instructions edited", instructions_reset:"Connection instructions reset",
    sharing_recorded: "Sharing policy recorded", sharing_removed: "Sharing policy removed",
    start_granted: "One conversation approved", "ongoing/off": "Ongoing approval removed",
    "ongoing/replies": "Ongoing replies approved",
    "ongoing/start_and_reply": "Starts and replies approved",
    "ongoing/start_and_reply/peer_starts": "Two-way starts approved",
    png_enabled: "Private PNG previews enabled", png_disabled: "Private PNG previews disabled",
  },
  delivery: {peer_expired:"Delivery window expired"},
  notification: {
    subscribed: "Notifications connected", refreshed: "Notifications renewed",
    unsubscribed: "Notifications disconnected", cancel_subscription: "Notifications cancelled",
    "watch/mentions": "Peer chose mentions", "watch/all": "Peer chose all messages",
    "watch/off": "Peer muted notifications", "remote_watch/mentions": "Mentions enabled",
    "remote_watch/all": "All notifications enabled", "remote_watch/off": "Notifications muted",
  },
  attachment: {
    original_shared:"Later file downloads enabled", original_retained:"Original kept privately", original_deleted:"Retained original deleted",
    original_requested:"Private original requested",
    attachment_cancelled: "Transfer cancelled", attachment_staged: "Attachment staged", attachment_requested: "Download requested",
    png_verified: "PNG preview verified", png_unsupported: "PNG preview unavailable",
  },
};
const activityLabels = new Map(Object.entries(activityKinds).flatMap(([kind, actions]) =>
  Object.entries(actions).map(([action, label]) => [action, {kind, label}])));

// This is a local snapshot, never a network probe. Check the saved proof
// and reuse the messaging guard for active status. A card alone is no proof.
async function activityChannel(s, row, now) {
  const view = {
    origin:null, topic:null, status:"unverified", durable:false, scope:null,
    expiresAt:null, lastActivityAt:null, delivery:null,
  };
  const guest = typeof row.host === "string";
  const peer = guest ? row : row.members?.[0];
  const access = guest ? row.grant : peer;
  const c = row.connection;
  if (row.revoked || c?.state === "revoked" ||
      (!guest && ["revoked","blocked","denied"].includes(peer?.status))) {
    view.status = "revoked";
    return view;
  }
  if (row.closed) view.status = "closed";
  if (!peer || (!guest && (row.members.length !== 1 || peer.kind !== "dot" ||
      row.direct.site !== peer.site || row.direct.fingerprint !== peer.fingerprint))) return view;
  try {
    const site = origin(guest ? row.host : peer.site);
    if (site === s.origin || !s.allowed.includes(site) || typeof peer.pub !== "string" ||
        await hash(peer.pub) !== peer.fingerprint) return view;
    if (c && (c.key !== s.key.kid || c.fingerprint !== peer.fingerprint ||
        c.site !== site || c.room !== (guest ? row.room : row.id) ||
        c.peer !== (guest ? row.peer : peer.id))) return view;
    const topic = guest ? access?.topic ?? c?.title : row.title;
    if (topic != null) view.topic = bounded(topic, 60);
    view.origin = site;
    if(row.observedSoftware && Number.isSafeInteger(row.observedSoftware.at) &&
      row.observedSoftware.at<=now && /^\d+\.\d+\.\d+$/.test(row.observedSoftware.version))
      view.peerSoftware={version:row.observedSoftware.version,at:row.observedSoftware.at};
    if (row.closed) return view;
    const pending = c?.state === "pending" || !access || (!guest && peer.status === "pending");
    if (!currentAccess(access, now)) {
      view.status = pending ? "pending" : "expired";
      return view;
    }
    const binding = grantBinding(s, row, now, true);
    if (binding || (guest && access.scope === "read" && !access.durable)) {
      view.scope = access.scope;
      view.durable = !!binding?.durable;
      view.expiresAt = access.exp;
      if (pending && !view.durable) view.conversionPending = true;
    }
    const d = row.dialog;
    view.status = pending ? "pending" : d?.closed ? "closed" : "paused";
    if (d?.channel && !d.closed) {
      const dialog = boundChannel(s, row, d.channel, now, true);
      view.status = dialog.ticket ? "active" : "pending";
      // An advertised capability only indicates readiness. The committed
      // local handoff takes precedence, even after the hint expires.
      if (view.durable && view.status === "active") {
        if(row.readReceipts)view.readReceipts=true;
        const ack=s.protocol?.find(p=>p.room===row.id && p.kind==="agent.read");
        if(ack)view.agentRead={direction:ack.direction,at:ack.at};
        if (dialog.peer) view.transport = dialog.peer.phase === "active" ? "p2p" : "upgrading";
        else view.transport = peerSupport(row,now)?.features.includes("p2p") ? "available" : "legacy";
      }
    }
  } catch (e) {
    // Invalid or lapsed local bindings never appear open.
    if (!(e instanceof Fault)) throw e;
  }
  return view;
}

// Event links are selectors scoped to the signed-in owner and the exact
// installation identities. They are not a grant or a public download URL.
async function protocolArchive(s,row,view) {
  if (view.status!=="active" || !s.archives?.[row.id]?.hasProtocol) return null;
  return hash(JSON.stringify(["owner-packet-list/1",s.origin,s.owner,s.key.kid,row.id,
    view.origin,row.host?row.fingerprint:row.direct.fingerprint]));
}
export async function ownerPackets(db,s,who,input,clock) {
  check(who && s?.directOnly && s.owner===who,"owner_required",403);
  const list=input.op==="protocol_page";
  const allowed=list?["op","archive","before","inline"]:["op","ref"];
  check(Object.keys(input).every(k=>allowed.includes(k)),"unexpected_arguments");
  const inline=Object.hasOwn(input,"inline");
  check(!inline || input.inline===true,"invalid_inline");
  check(list ? typeof input.archive==="string" :
    typeof input.ref==="string" && input.ref.length===101 && input.ref[64]===".","invalid_reference");
  const archive=list?input.archive:input.ref.slice(0,64);
  check(/^[a-f0-9]{64}$/.test(archive),"invalid_reference");
  const search=async state=>{
    check(state?.directOnly && state.owner===who,"owner_required",403);
    for(const row of [...state.rooms,...state.links].filter(row=>row.direct).slice(0,26)){
      if (!state.archives?.[row.id]?.hasProtocol) continue;
      const view=await activityChannel(state,row,clock());
      if (await protocolArchive(state,row,view)===archive) return row;
    }
    check(false,"protocol_unavailable",404);
  };
  const row=await search(s), room=row.id;
  let result;
  if (list) {
    const page=await db.protocolPage(room,input.before,who,undefined,inline);
    result={items:page.items.map(item=>({...item,ref:archive+"."+item.ref})),next:page.next};
  } else {
    const packet=await db.protocolItem(room,input.ref.slice(65),who,true);
    check(packet,"protocol_unavailable",404);
    result=packet.detail;
    const local=await db.historyItem(room,packet.message);
    if (local && local.peerSite===(row.host||row.direct.site) &&
      local.fingerprint===(row.host?row.fingerprint:row.direct.fingerprint)) {
      const file=local.attachment;
      result={...result,saved:{message:packet.message,text:local.text,...(file?{attachment:{
        name:file.name,size:file.size,sha256:file.sha256}}:{})}};
    }
  }
  const latest=(await db.read()).s;
  check((await search(latest)).id===room &&
    s.archives[room].erasures===latest.archives[room].erasures && s.archives[room].roll===latest.archives[room].roll,"history_changed",409);
  return result;
}

export async function historySelector(s,row){
  return hash(JSON.stringify(["private-conversation/1",s.owner,s.origin,s.key.kid,row.id,
    row.host || row.direct.site,row.host?row.fingerprint:row.direct.fingerprint]));
}
// Connection detail and local identity are fetched only on owner disclosure.
// Reuse the same pin-bound selector as history, even when saving is off.
// Never return the complete room_status, transport tickets or subscription IDs.
function accessDetail(s,room,now) {
  const state=status(s,now);
  const host=state.rooms.some(r=>r.id===room);
  const source=(host?state.rooms:state.links).find(r=>r.id===room);
  check(source?.direct,"connection_unavailable",404);
  const pick=(value,fields)=>value && Object.fromEntries(fields.filter(f=>Object.hasOwn(value,f)).map(f=>[f,value[f]]));
  const grant=g=>pick(g,["id","scope","topic","exp","site","fingerprint","status","expired"]);
  const row=pick(source,["id","title","mode","closed","readReceipts"]);
  row.direct=host?pick(source.direct,["site","fingerprint"]):true;
  if(host)row.members=source.members.map(grant);
  else Object.assign(row,{host:source.host,peer:source.peer,fingerprint:source.fingerprint,grant:grant(source.grant)});
  row.connection=pick(source.connection,["title","state","scope","channel"]);
  row.invitation=pick(source.invitation,["peer","scope"]);
  row.channel=pick(source.channel,["open"]);
  row.ongoing=pick(source.ongoing,["mode","exp","acceptStarts"]);
  const subscribed=state.subscriptions.some(x=>x.room===room && x.exp>now);
  return {row,host,subscribed};
}
const ownerHistoryFields={
  access_detail:[],site_identity:[],
  conversation_history:["before","limit","query","message"],
  message_protocol:["message","before"],saved_file:["message","mode"],
  history_purge:["message"],delete_history:["message","revision","confirm"]
};
export function historyEndpoint(op) {
  return typeof op==="string" && Object.hasOwn(ownerHistoryFields,op);
}
export async function ownerHistory(ctx,network,s,who,input) {
  const {db,clock}=ctx, {op,selector,...args}=input;
  check(who && s?.directOnly && s.owner===who,"owner_required",403);
  if(op==="site_identity"){
    check(Object.keys(input).length===1,"unexpected_arguments");
    return {origin:s.origin,fingerprint:s.key.kid};
  }
  check(typeof selector==="string" && /^[a-f0-9]{64}$/.test(selector) &&
    Object.keys(args).every(k=>ownerHistoryFields[op].includes(k)),"unexpected_arguments");
  const rows=[...s.rooms,...s.links].filter(r=>r.direct).slice(0,26);
  const row=rows[(await Promise.all(rows.map(r=>historySelector(s,r)))).indexOf(selector)];
  check(row,"history_unavailable",404);
  const room=row.id;
  if(op==="access_detail")return accessDetail(s,room,clock());
  if(op==="delete_history") check(args.confirm===true && typeof args.revision==="string","confirmation_required",409);
  const verify=async()=>{
    const st=(await db.read()).s;
    const live=[...st.rooms,...st.links].find(r=>r.id===room);
    check(who===st.owner && live?.direct && await historySelector(st,live)===selector,"history_changed",409);
    for(const key of ["erasures","roll"])
      check((st.archives?.[room]?.[key]??0)===(s.archives?.[room]?.[key]??0),"history_changed",409);
    return {st,live};
  };
  if(op==="message_protocol"){
    const message=identifier(args.message);
    const archive=await protocolArchive(s,row,await activityChannel(s,row,clock()));
    if(!archive) return {items:[],next:null};
    check(await db.historyItem(room,message),"message_unavailable",404);
    const page=await db.protocolPage(room,args.before,who,message);
    const {st,live}=await verify();
    check(await protocolArchive(st,live,await activityChannel(st,live,clock()))===archive,"history_changed",409);
    return {...page,items:page.items.map(item=>({...item,ref:archive+"."+item.ref}))};
  }
  if(op==="saved_file"){
    identifier(args.message);
    check(["download","preview","inline"].includes(args.mode),"invalid_mode");
    const file=await savedFile(ctx,network,room,who,input);
    await verify();
    return file;
  }
  const data=await db.historyAction(op,{room,...args},who,clock());
  if(op==="conversation_history") {
    const {st}=await verify();
    data.items=data.items.map(item=>{
      const {message,at,direction,text,attachment}=item;
      return {message,at,direction,text,...(item.agentReadAt?{agentReadAt:item.agentReadAt}:{}),...(attachment?{attachment,file:savedFileStatus(ctx,st,item)}:{})};
    });
  }
  return data;
}

export async function ownerActivity(s, who, now) {
  check(who && s?.directOnly && s.owner === who, "owner_required", 403);
  // Assign event indices and history selectors in display order.
  const rows = newestDirectRows(s);
  const indices = new Map(rows.map((row, i) => [row.id, i]));
  const channels = await Promise.all(rows.map(row => activityChannel(s, row, now)));
  await Promise.all(rows.map(async(row,i)=>{
    const archive=await protocolArchive(s,row,channels[i]);
    if (archive) channels[i].archive=archive;
    const policy=s.archives?.[row.id];
    if (channels[i].status==="active" || policy)
      channels[i].history={selector:await historySelector(s,row),capacity:policy?.capacity??null,
        ...((policy?.erasures||policy?.roll)?{generation:[policy.erasures??0,policy.roll??0]}:{}),
        ...(policy?.storageLimited?{storageLimited:true}:{})};
    else channels[i].accessSelector=await historySelector(s,row);
  }));
  const events = [], seen = new Set(), earlier = new Set();
  // The existing ring is newest first. Keep that order for equal timestamps.
  const recent = s.audit.slice(0,120).filter(a =>
    Number.isSafeInteger(a.at) && a.at >= 0 && a.at <= now && typeof a.action === "string"
  ).sort((a,b) => b.at - a.at);
  for (const {action, room, subject, at, source} of recent) {
    const channel = room === null ? null : indices.get(room);
    if (channel === undefined) continue;
    const row = channels[channel];
    const peerReceipt = action === "peer_delivered";
    const outcome = peerReceipt || /^accepted\/2\d\d$/.test(action) ? "accepted" :
      /^stopped\/[1-5]\d\d$/.test(action) ? "stopped" : null;
    const entry = outcome ? {kind:"delivery", label:peerReceipt ? "Peer Site accepted delivery" :
      outcome === "accepted" ? "Delivery accepted" : "Delivery stopped"} : activityLabels.get(action);
    if (!entry) continue;
    // A Site receipt and a webhook outcome are separate transport facts.
    // Collapse retries within each kind without changing delivery status.
    const category = peerReceipt ? "/receipt/" : outcome ? "/job/" : null;
    const key = category && typeof subject === "string" && subject
      ? channel + category + subject : channel + "/" + at + "/" + action;
    if (seen.has(key)) continue;
    seen.add(key);
    if (events.length < 40) {
      const packet=outcome && row?.archive && s.protocol?.find(p=>p.room===room &&
        (peerReceipt ? p.kind==="peer.deliver" && p.message===subject : p.jobs?.includes(subject)));
      const provenance=source==="owner_site"?"Owner Site":source==="owner_chat"?"Owner chat":null;
      events.push({at,...entry,channel,...(provenance?{label:entry.label+" · "+provenance}:{}),...(packet?{protocol:row.archive+"."+packet.ref,direction:packet.direction,method:packet.kind}:{})});
    }
    if (!row) continue;
    row.lastActivityAt ??= at;
    if (["peer_connected","channel_approved","peer_revoked","channel_closed","transport_active","reset"].includes(action))
      earlier.add(channel);
    if (outcome && !earlier.has(channel) && row.status === "active")
      row.delivery ??= {outcome, at};
  }
  for (const p of s.protocol??[]) {
    const channel=indices.get(p.room), row=channels[channel];
    if (!row?.archive || p.at>now) continue;
    events.push({at:p.at,kind:"protocol",channel,protocol:row.archive+"."+p.ref,direction:p.direction,method:p.kind,
      label:(p.direction==="incoming"?"Received · ":"Sent · ")+p.kind});
    row.lastActivityAt=Math.max(row.lastActivityAt??0,p.at);
  }
  events.sort((a,b)=>b.at-a.at);
  return {asOf:now, channels, events:events.slice(0,40)};
}
