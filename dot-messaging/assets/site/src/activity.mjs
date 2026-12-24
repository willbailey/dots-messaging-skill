import { check, origin, bounded, hash, Fault } from "./security.mjs";
import { currentAccess, grantBinding } from "./rooms.mjs";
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

export async function ownerActivity(s, who, now) {
  check(who && s?.directOnly && s.owner === who, "owner_required", 403);
  const rows = [...s.rooms, ...s.links].filter(row => row.direct).slice(0, 26);
  const indices = new Map(rows.map((row, i) => [row.id, i]));
  const channels = await Promise.all(rows.map(row => activityChannel(s, row, now)));
  const events = [], seen = new Set(), earlier = new Set();
  // The existing ring is newest first. Keep that order for equal timestamps.
  const recent = s.audit.slice(0,120).filter(a =>
    Number.isSafeInteger(a.at) && a.at >= 0 && a.at <= now && typeof a.action === "string"
  ).sort((a,b) => b.at - a.at);
  for (const {action, room, subject, at} of recent) {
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
    if (events.length < 40) events.push({at, ...entry, channel});
    if (!row) continue;
    row.lastActivityAt ??= at;
    if (["peer_connected","channel_approved","peer_revoked","channel_closed","transport_active","reset"].includes(action))
      earlier.add(channel);
    if (outcome && !earlier.has(channel) && row.status === "active")
      row.delivery ??= {outcome, at};
  }
  return {asOf:now, channels, events};
}
