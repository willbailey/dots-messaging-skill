import {saveHistory} from "./history.mjs";
import {wireSupport,peerSupport,checkFeature} from "./support.mjs";
import {
  check,
  identifier,
  bounded,
  uid,
  rate,
  origin,
  keys,
  Fault,
} from "./security.mjs";
import {currentNotice} from "./notices.mjs";
import {trackOwnerEvent} from "./alerts.mjs";
import {connectionView,withdraw,decide} from "./connections.mjs";

// Null has no special meaning on legacy state. Only explicit, locally
// activated grants use it. Packets, jobs and subscriptions always expire.
export function currentAccess(a,now) {
  return a?.durable===true ? a.exp===null : Number.isSafeInteger(a?.exp) && a.exp>now;
}
export function currentWatch(row,now) {
  return row.connection?.state==="active" ? row.until===null : row.until>now;
}
import { audit } from "./store.mjs";

export function getRoom(s, id, open = true) {
  const r = s.rooms.find((x) => x.id === identifier(id));
  check(r && (!open || !r.closed), "room_unavailable", 403);
  return r;
}
export function getLink(s, id) {
  const l = s.links.find((x) => x.id === identifier(id));
  check(l && s.allowed.includes(l.host), "link_unavailable", 403);
  return l;
}
export function member(r, id, now) {
  const m = r.members.find((x) => x.id === id);
  check(m && m.status === "active" && currentAccess(m,now), "membership_required", 403);
  return m;
}
export function join(s, r, details, now) {
  check(!r.locked && r.connection?.state!=="revoked", "requests_closed", 403);
  if (r.direct)
    check(
      details.kind === "dot" &&
        details.site === r.direct.site &&
        details.fingerprint === r.direct.fingerprint,
      "wrong_recipient",
      403,
    );
  const existing = r.members.find((x) => x.principal === details.principal);
  if (existing) {
    check(
      !["blocked", "denied", "revoked"].includes(existing.status),
      "request_denied",
      403,
    );
    check(existing.pub === details.pub, "pin_changed", 403);
    return existing.id;
  }
  check(r.members.length < 40, "member_limit", 409);
  const id = r.invitation?.peer ?? uid();
  r.members.push({
    ...details,
    id,
    status: "pending",
    watch: "off",
    scope: "read",
    steering: "",
    exp: 0,
  });
  audit(s, "requested", r.id, id, now);
  // We reach this branch only after the reciprocal signed join succeeds.
  if (r.invitation) {
    const offer=r.invitation;
    check(offer.key===s.key.kid && offer.site===details.site &&
      offer.fingerprint===details.fingerprint && offer.title===r.title,"invitation_changed",403);
    delete r.invitation;
    decide(s,r,offer,now);
  }
  return id;
}
export function watchMode(mode) {
  check(["off", "all", "mentions"].includes(mode), "invalid_filter");
  return mode;
}
export function guidance(s, r, msg, now) {
  const m = r.members.find((x) => x.id === msg.from);
  if (
    !msg.negotiate ||
    !m ||
    m.status !== "active" ||
    !currentAccess(m,now) ||
    m.scope !== "negotiate" ||
    !m.steering
  )
    return null;
  return {
    peer: m.id,
    room: r.id,
    topic: r.title,
    expires: m.exp,
    contextOnly: m.steering,
  };
}
export const retention = 15 * 60 * 1000;
export function directPeer(r, now) {
  const m = member(r, r.members[0]?.id, now);
  check(
    !r.closed &&
      r.direct &&
      m.site === r.direct.site &&
      m.fingerprint === r.direct.fingerprint,
    "direct_unavailable",
    403,
  );
  return m;
}
export function linkGrant(link, now) {
  check(link.direct && currentAccess(link.grant,now), "local_approval_required", 403);
  return link.grant;
}
function permission(a, now) {
  check(
    ["read", "post", "negotiate"].includes(a.scope) &&
      Number.isInteger(a.days) &&
      a.days >= 1 &&
      a.days <= 90,
    "invalid_scope",
  );
  const steering = a.steering ? bounded(a.steering, 500) : "";
  check(!steering || a.scope === "negotiate", "scope_required");
  return { scope: a.scope, steering, exp: now + a.days * 86400000 };
}
// Local, owner-only standing approval. Old encrypted snapshots have no such field.
// Do not copy these records into messages, federation packets or event payloads.
export function grantBinding(s, row, now, allowRead = false) {
  if (!s.directOnly || !row?.direct) return null;
  const guest = typeof row.host === "string";
  const access = guest ? row.grant : row.members[0];
  if (!currentAccess(access,now)) return null;
  if (access.durable===true) {
    const c=row.connection;
    if (c?.state!=="active" || c.key!==s.key.kid || c.peer!==(guest?row.peer:access.id) ||
        c.site!==(guest?row.host:access.site) || c.fingerprint!==(guest?row.fingerprint:access.fingerprint) ||
        c.title!==(guest?access.topic:row.title) || c.scope!==access.scope ||
        c.room!==(guest?row.room:row.id)) return null;
  }
  if (!["post","negotiate"].includes(access.scope) &&
      !(allowRead && (!guest || allowRead==="instructions") && access.scope === "read")) return null;
  if (!guest && (row.closed || row.members.length !== 1 ||
      access.status !== "active" || access.site !== row.direct.site ||
      access.fingerprint !== row.direct.fingerprint)) return null;
  const site = guest ? row.host : access.site;
  if (!s.allowed.includes(site)) return null;
  return {
    room:row.id, channel:guest ? row.room : row.id,
    peer:guest ? row.peer : access.id, localKey:s.key.kid,
    site, fingerprint:guest ? row.fingerprint : access.fingerprint,
    title:guest ? access.topic : row.title, scope:access.scope, exp:access.exp,...(access.durable?{durable:true}:{})
  };
}
function activeOngoing(s, row, now) {
  const saved = row.ongoing;
  if (!saved) return null;
  const binding = grantBinding(s, row, now);
  if (!binding || !Object.keys(binding).every(k => saved[k] === binding[k]) ||
      !["replies","start_and_reply"].includes(saved.mode)) return null;
  return saved;
}
function approvalView(s, row, now) {
  const a = activeOngoing(s,row,now);
  return a ? {id:a.id, mode:a.mode, acceptStarts:a.acceptStarts, exp:a.exp} : null;
}
export function confirmAccess(s,row,a,now,allowRead=false) {
  const binding = grantBinding(s,row,now,allowRead);
  check(binding && a.room === binding.room && a.site === binding.site &&
    a.fingerprint === binding.fingerprint && a.title === binding.title &&
    a.scope === binding.scope && a.expiresAt === binding.exp,
    "confirm_current_access",403);
  return binding;
}
export function setOngoing(s, a, now) {
  check(s.directOnly, "direct_only", 403);
  const id = identifier(a.room);
  const row = s.rooms.find(r => r.id === id) || s.links.find(l => l.id === id);
  check(row?.direct && !row.connection, "unknown_direct", 403);
  if (a.mode === "off") {
    delete row.ongoing;
    audit(s,"ongoing/off",id,null,now);
    return {ongoing:null};
  }
  const binding = confirmAccess(s,row,a,now);
  check(["replies","start_and_reply"].includes(a.mode) &&
    (a.acceptStarts === undefined || typeof a.acceptStarts === "boolean") &&
    (!a.acceptStarts || (!row.host && a.mode === "start_and_reply")),
    "invalid_ongoing_mode",403);
  const prior = activeOngoing(s,row,now);
  const acceptStarts = a.acceptStarts === true;
  if (prior?.mode !== a.mode || prior.acceptStarts !== acceptStarts) {
    row.ongoing = {...binding, mode:a.mode, acceptStarts, id:uid(), since:now, roots:[]};
    audit(s,"ongoing/"+a.mode+(acceptStarts?"/peer_starts":""),id,binding.peer,now);
  }
  return {ongoing:approvalView(s,row,now)};
}
export function requireOngoing(s, row, a, now) {
  const consent = activeOngoing(s,row,now);
  check(consent && identifier(a.approval) === consent.id &&
    a.start === undefined && (a.reply === undefined
      ? consent.mode === "start_and_reply"
      : !!identifier(a.reply)), "ongoing_denied",403);
  return consent;
}

// Channel state is separate from standing consent. Invalidate it even if an
// access edit happens in the same millisecond with identical scope and expiry.
export function discardDialog(s,r) {
  if (!r?.dialog) return;
  const id = r.dialog.channel;
  if (s.files) s.files=s.files.filter(f=>f.room!==r.id || f.channel!==id);
  if (r.messages) r.messages = r.messages.filter(m=>m.channel !== id);
  s.jobs = s.jobs.filter(j=>j.room !== r.id || j.channel !== id);
  r.dialog = {channel:id, closed:true};
}
function liveTurn(r, msg, now) {
  return !msg.channel || (r.dialog?.channel === msg.channel &&
    currentAccess(r.dialog.binding,now) && !r.dialog.closed && !!r.dialog.ticket);
}
export function clearDirect(s, r) {
  if (!r.direct) return;
  discardDialog(s,r);
  r.messages = [];
  s.grants = s.grants.filter((x) => x.room !== r.id);
  s.jobs = s.jobs.filter((x) => x.room !== r.id);
  s.subs = s.subs.filter((x) => x.room !== r.id);
}
export function manage(s, op, a, now, newKey) {
  const result = { ok: true };
  if (op === "authorize_link") {
    const l = getLink(s, a.room);
    check(
      l.direct && l.fingerprint === a.fingerprint,
      "confirm_fingerprint",
      403,
    );
    check(["approve", "revoke"].includes(a.decision), "invalid_decision");
    if (l.connection) {
      check(a.decision==="revoke","use_durable_controls",403);
      withdraw(s,l,now); return result;
    }
    if (a.decision==="revoke") l.revoked=true;
    else delete l.revoked;
    discardDialog(s,l);
    delete l.ongoing;
    delete l.instructionEdit;
    l.grant =
      a.decision === "approve"
        ? {
            ...permission(a, now),
            topic: bounded(a.title, 60),
            since: l.grant?.exp > now ? l.grant.since : now,
          }
        : null;
    l.mode = "off";
    l.until = 0;
    s.jobs = s.jobs.filter((x) => x.room !== l.id);
    s.subs = s.subs.filter((x) => x.room !== l.id);
    audit(s, "link/" + a.decision, l.id, l.host, now);
    return result;
  }
  if (op === "create_room" || op === "create_direct") {

    const r = {
      id: uid(),
      title: bounded(a.title, 60),
      members: [],
      messages: [],
      seq: 0,
      closed: false,
      locked: false,
      mode: "mentions",
    };
    if (op === "create_direct") {
      const site = origin(a.site);
      check(
        s.allowed.includes(site) && site !== s.origin,
        "site_not_allowed",
        403,
      );
      check(
        typeof a.fingerprint === "string" &&
          /^[a-f0-9]{64}$/.test(a.fingerprint),
        "confirm_fingerprint",
      );
      r.direct = { site, fingerprint: a.fingerprint };
      if (a.durable===true) {
        check(s.directOnly && ["post","negotiate"].includes(a.scope) && r.title===a.title &&
          (a.muted===undefined || typeof a.muted==="boolean"),"invalid_invitation");
        const steering=a.steering===undefined?undefined:bounded(a.steering,500);
        check(!steering || a.scope==="negotiate","scope_required");
        const same=s.rooms.find(x=>x.direct?.site===site && x.title===r.title);
        if (same) {
          const old=same.invitation;
          check(!same.closed && !same.locked && old?.fingerprint===a.fingerprint &&
            old.key===s.key.kid && old.scope===a.scope && old.steering===steering &&
            old.muted===(a.muted===true),"existing_relationship",409);
          return {room:same.id,peer:old.peer};
        }
        r.invitation={...r.direct,title:r.title,key:s.key.kid,peer:uid(),scope:a.scope,
          steering,muted:a.muted===true};
        const checked=s.addressChecks?.find(c=>c.site===site && c.fingerprint===a.fingerprint && c.exp>now);
        if(checked)r.invitation.addressEpoch=checked.epoch;
        if(checked?.display)r.invitation.display=checked.display;
        if (a.muted) r.mode="off";
      } else check(a.durable===undefined && a.scope===undefined && a.muted===undefined &&
        a.steering===undefined,"explicit_decision_required");
    }
    check(s.rooms.length < 6, "room_limit", 409);
    s.rooms.push(r);
    audit(s, op, r.id, null, now);
    return r.invitation?{room:r.id,peer:r.invitation.peer}:{ room: r.id };
  }
  if (op === "allow_site") {
    const site = origin(a.site);
    check(site !== s.origin && typeof a.allow === "boolean");
    if (a.allow) {
      if(s.declinedSites)s.declinedSites=s.declinedSites.filter(x=>x!==site);
      if (!s.allowed.includes(site)) {
        check(s.allowed.length < 20);
        s.allowed.push(site);
      }
    } else {
      if(s.directOnly){
        s.declinedSites=[...new Set([...(s.declinedSites??[]),site])].slice(-100);
        if(s.inbox)s.inbox=s.inbox.filter(x=>x.site!==site);
        if(s.addressChecks)s.addressChecks=s.addressChecks.filter(x=>x.site!==site);
      }
      for (const r of s.rooms) if (r.invitation?.site===site) withdraw(s,r,now);
      s.allowed = s.allowed.filter((x) => x !== site);
      for (const r of s.rooms)
        for (const m of r.members)
          if (m.site === site && m.status !== "blocked")
            revoke(s, r, m, "revoked");
      const gone = s.links.filter((l) => l.host === site).map((l) => l.id);
      if(s.files) s.files=s.files.filter(f=>!gone.includes(f.room));
      s.links = s.links.filter((l) => l.host !== site);
      s.intents = s.intents.filter((i) => i.host !== site);
      s.subs = s.subs.filter((x) => !gone.includes(x.room));
      s.jobs = s.jobs.filter((j) => !gone.includes(j.room));
    }
    audit(s, a.allow ? "site_allowed" : "site_removed", null, site, now);
    return result;
  }
  if (op === "rotate_key") {
    check(a.fingerprint === s.key.kid && newKey, "confirm_fingerprint");
    delete s.invite; delete s.inbox; delete s.inviteRoute;
    delete s.address;delete s.addressProofs;delete s.addressChecks;delete s.addressAttempts;
    for (const r of s.rooms) if (r.invitation) withdraw(s,r,now);
    for (const r of s.rooms)
      for (const m of r.members)
        if (m.site && m.status !== "blocked") revoke(s, r, m, "revoked");
    if (s.files) s.files=[];
    s.links = [];
    s.jobs = [];
    s.intents = [];
    s.subs = [];
    s.grants = [];
    s.allowed = [];
    s.key = newKey;
    audit(s, op, null, newKey.kid, now);
    return { fingerprint: newKey.kid };
  }
  if (op === "cancel_subscription") {
    const sub=s.subs.find(x=>x.id===a.id);
    const row=sub && [...s.rooms,...s.links].find(r=>r.id===sub.room);
    if (row && !row.connection) discardDialog(s,row);
    s.subs = s.subs.filter((x) => x.id !== a.id);
    s.jobs = s.jobs.filter((j) => j.sub !== a.id);
    audit(s, op, null, bounded(a.id, 70), now);
    return result;
  }
  const r = getRoom(s, a.room, false);
  if (op === "settings") {
    check(typeof a.closed === "boolean" && typeof a.locked === "boolean");
    if (a.closed && (r.connection || r.invitation)) withdraw(s,r,now);
    r.closed = a.closed;
    r.locked = a.locked;
    r.mode = watchMode(a.mode);
    if (r.closed) {
      delete r.ongoing;
      clearDirect(s, r);
      s.grants = s.grants.filter((g) => g.room !== r.id);
      for (const m of r.members) {
        m.watch = "off";
        m.until = 0;
      }
    }
    if (r.closed || r.mode === "off") {
      if (!r.connection) discardDialog(s,r);
      s.jobs = s.jobs.filter((j) => j.room !== r.id || (!r.closed && j.peer));
      s.subs = s.subs.filter((x) => x.room !== r.id);
    }
    audit(s, op, r.id, null, now);
    return result;
  }
  check(op === "authorize", "unknown_operation");
  const m = r.members.find((x) => x.id === identifier(a.member));
  check(m, "no_such_request", 404);
  if (r.connection) {
    check(["deny","revoke","block"].includes(a.decision),"use_durable_controls",403);
    withdraw(s,r,now);
  }
  if (r.direct) { delete r.ongoing; discardDialog(s,r); }
  if (m.status === "blocked")
    check(a.decision === "reset" || a.decision === "block", "blocked", 403);
  const { decision } = a;
  if (["deny", "revoke", "block"].includes(decision)) {
    revoke(
      s,
      r,
      m,
      { deny: "denied", revoke: "revoked", block: "blocked" }[decision],
    );
  } else if (decision === "reset") {
    check(["denied", "revoked", "blocked"].includes(m.status));
    r.members = r.members.filter((x) => x !== m);
  } else {
    check(decision === "approve" && ["pending", "active"].includes(m.status));
    check(
      !m.site ||
        (s.allowed.includes(m.site) && a.fingerprint === m.fingerprint),
      "confirm_fingerprint",
    );
    const { steering } = permission(a, now);
    delete r.instructionEdit;
    if (r.direct && (!currentAccess(m,now) || m.scope !== a.scope)) clearDirect(s, r);
    if (a.scope === "read") s.grants = s.grants.filter((g) => g.actor !== m.id);
    if (m.status !== "active" || !currentAccess(m,now)) {
      m.start = r.seq + 1;
      m.watch = "off";
      m.until = 0;
      s.grants = s.grants.filter((g) => g.actor !== m.id);
    }
    Object.assign(m, {
      status: "active",
      scope: a.scope,
      steering,
      exp: now + a.days * 86400000,
    });
  }
  audit(
    s,
    decision + (decision === "approve" ? "/" + m.scope : ""),
    r.id,
    m.id,
    now,
  );
  return result;
}
function revoke(s, r, m, status) {
  delete r.sharing;
  delete r.sharingRevision;
  delete r.sharingEdit;
  delete r.instructionEdit;
  delete r.imageReceipt;
  if (r.connection) r.connection={...r.connection,state:"revoked",channel:null,steering:""};
  if (r.direct) delete r.ongoing;
  clearDirect(s, r);
  Object.assign(m, {
    status,
    scope: "read",
    steering: "",
    exp: 0,
    until: 0,
    watch: "off",
  });
  s.grants = s.grants.filter((g) => g.actor !== m.id);
  s.jobs = s.jobs.filter((j) => j.peer !== m.id && j.sender !== m.id);
}
export function visible(r, m, a, now = Date.now()) {
  if (r.direct) {
    directPeer(r, now);
    identifier(a.message);
  }
  const items = r.messages.filter(
    (x) =>
      (!r.direct || x.at + retention > now) && liveTurn(r,x,now) &&
      (!m || (x.seq >= m.start && (!x.privateTo || x.privateTo === m.id))),
  );
  const page = a.message
    ? items.filter((x) => x.id === identifier(a.message))
    : items.slice(-8);
  const reader = m?.id ?? "host";
  return page.map(({ clientId, path, ...item }) => ({
    ...item,
    terminal: item.channel ? (item.from === reader || item.id !== r.dialog.last) :
      item.synthetic === true ||
      path.length >= 5 ||
      path.includes(reader) ||
      r.messages.some(
        (other) => other.root === item.root && other.from === reader,
      ),
  }));
}
function matches(mode, msg, target) {
  return mode === "all" || (mode === "mentions" && msg.mention === target);
}
export function eligible(r, msg, id, mode, now) {
  if (
    r.closed ||
    !msg || !liveTurn(r,msg,now) ||
    (msg.privateTo && id !== "host" && msg.privateTo !== id) ||
    msg.from === id ||
    (msg.path.includes(id) &&
      !(msg.mention === id && msg.path.at(-2) === id)) ||
    msg.path.length > 5 ||
    !matches(mode, msg, id) ||
    (r.direct && msg.at + retention <= now) ||
    (msg.negotiate && id !== "host" && !r.direct)
  )
    return false;
  if (
    msg.privateTo &&
    !r.members.some(
      (x) =>
        x.id === msg.privateTo &&
        x.status === "active" &&
        currentAccess(x,now) &&
        x.scope === "negotiate",
    )
  )
    return false;
  if (msg.synthetic === true)
    return id === "host" && !r.members.length && matches(r.mode, msg, id);
  if (msg.from !== "host" && msg.from !== "owner") {
    const author = r.members.find((x) => x.id === msg.from);
    if (
      !author ||
      (msg.negotiate && author.scope !== "negotiate") ||
      author.status !== "active" ||
      !currentAccess(author,now) ||
      author.scope === "read"
    )
      return false;
  }
  if (id === "host") return matches(r.mode, msg, id);
  const target = r.members.find((x) => x.id === id);
  return !!(
    target &&
    target.site &&
    target.status === "active" &&
    currentAccess(target,now) &&
    (target.durable ? target.until===null : target.until > now) &&
    target.start <= msg.seq &&
    matches(target.watch, msg, id)
  );
}
export function enqueueLocal(s, room, msg, now, remote = false) {
  for (const sub of s.subs)
    if (
      sub.room === room &&
      sub.exp > now &&
      matches(sub.mode, msg, remote ? getLink(s, room).peer : "host")
    ) {
      check(s.jobs.length < 120, "delivery_backpressure", 503);
      s.jobs.push({
        id: uid(),
        sub: sub.id,
        room,
        message: msg.id,
        at: msg.at,
        exp: msg.peerEpoch ? Math.min(now,msg.at)+120000 : now+120000,
        ...(msg.peerEpoch ? {peerEpoch:msg.peerEpoch} : {}),
        remote,
        ...(msg.channel ? {channel:msg.channel} : {}),
        mention: msg.mention,
        sender: msg.from,
        attempt: 0,
      });
      trackOwnerEvent(s,s.jobs.at(-1),now);
    }
}
export function post(s, r, actor, a, now, peerStart = false, once = false) {
  const m = ["host", "owner"].includes(actor) ? null : member(r, actor, now);
  check(!m || m.scope !== "read", "write_denied", 403);
  check(a.negotiate === undefined || typeof a.negotiate === "boolean");
  const negotiate = a.negotiate === true;
  if (r.direct) {
    check(!r.dialog, "use_open_channel",403);
    const other = directPeer(r, now);
    check(actor === "host" || actor === other.id, "dot_only", 403);
    check(a.mention === (actor === "host" ? other.id : "host"), "address_peer");
    check(!negotiate || other.scope === "negotiate", "negotiation_denied", 403);
  }
  check(
    !negotiate || r.direct || m?.scope === "negotiate",
    "negotiation_denied",
    403,
  );
  const clientId = identifier(a.clientId),
    text = bounded(a.text, 1000);
  let standing = null;
  if (once) {
    // This flag comes only from the authenticated owner's send_once tool.
    check(actor === "host" && !a.reply && !a.start && !a.approval,"once_only",403);
    confirmAccess(s,r,a,now,true);
  } else if (a.approval !== undefined) {
    check(r.direct && actor === "host", "local_only", 403);
    standing = requireOngoing(s,r,a,now);
  } else if (peerStart) {
    // The signed peer asserts its own local approval. Only this host can admit it.
    standing = activeOngoing(s,r,now);
    check(m?.site && standing?.mode === "start_and_reply" &&
      standing.acceptStarts === true && a.start === undefined && a.reply === undefined,
      "peer_start_denied",403);
  }
  const existing = r.messages.find(
    (x) => x.clientId === clientId && x.from === actor,
  );
  if (existing) {
    check(
      !existing.channel && existing.text === text &&
        existing.negotiate === negotiate &&
        existing.reply === (a.reply || null) &&
        existing.mention === (a.mention || null),
      "id_conflict",
      409,
    );
    return { id: existing.id };
  }
  rate(s, "post:" + actor, now, 12);
  const isDot = actor === "host" || !!m?.site;
  const parent = a.reply
    ? r.messages.find((x) => x.id === identifier(a.reply))
    : null;
  if (a.reply)
    check(
      parent && !parent.channel &&
        !parent.synthetic &&
        (!m ||
          (parent.seq >= m.start &&
            (!parent.privateTo || parent.privateTo === m.id))),
      "unknown_parent",
      403,
    );
  if (parent?.privateTo) {
    check(
      member(r, parent.privateTo, now).scope === "negotiate",
      "negotiation_denied",
      403,
    );
  }
  if (once) {
    const prefix = "once:" + r.id + ":";
    check(!s.seen[prefix+clientId],"duplicate_start",409);
    check(Object.keys(s.seen).filter(k => k.startsWith(prefix)).length < 1024,
      "one_time_limit",429);
    s.seen[prefix+clientId] = a.expiresAt;
    audit(s,"send_once",r.id,actor,now);
  } else if (isDot && !parent && standing) {
    // Retain client IDs past the 15-minute buffer. Only an explicit new approval
    // may reset this bounded per-grant replay ledger.
    const receipt = (peerStart ? "p:" : "h:") + clientId;
    check(!standing.roots.includes(receipt), "duplicate_start",409);
    check(standing.roots.length < 1024, "standing_limit",429);
    standing.roots.push(receipt);
    audit(s,peerStart ? "ongoing/peer_start" : "ongoing/start",r.id,actor,now);
  } else if (isDot && !parent) {
    // Legacy one-use owner approval remains the default for every old record.
    const grant = s.grants.find(
      (g) =>
        g.room === r.id && g.actor === actor && g.id === a.start && g.exp > now,
    );
    check(grant, "start_requires_human", 403);
    s.grants = s.grants.filter((x) => x !== grant);
  }
  const root = parent?.root || uid();
  if (isDot && parent) {
    check(
      parent.path.length < 5 &&
        !parent.path.includes(actor) &&
        !r.messages.some((x) => x.root === root && x.from === actor),
      "cycle",
      409,
    );
  }
  const mention = a.mention || null;
  if (negotiate && !r.direct)
    check(mention === "host", "mention_host_for_negotiation");
  if (mention && mention !== "host")
    check(member(r, identifier(mention), now).site, "invalid_target");
  const privateTo =
    parent?.privateTo ||
    (negotiate ? (r.direct ? r.members[0].id : actor) : null);
  const msg = {
    id: uid(),
    privateTo,
    seq: ++r.seq,
    from: actor,
    text,
    negotiate,
    at: now,
    mention,
    root,
    reply: parent?.id ?? null,
    clientId,
    path: isDot ? [...(parent?.path || []), actor] : [actor],
  };
  return appendMessage(s,r,msg,now);
}
export function appendMessage(s,r,msg,now) {
  saveHistory(s,r,msg,["host","owner"].includes(msg.from)?"outgoing":"incoming");
  r.messages.push(msg);
  if (r.messages.length > 45) {
    r.messages.shift();
  }
  if (eligible(r, msg, "host", "all", now)) enqueueLocal(s, r.id, msg, now);
  for (const x of r.members)
    if (eligible(r, msg, x.id, "all", now)) {
      check(s.jobs.length < 120, "delivery_backpressure", 503);
      s.jobs.push({
        id: uid(),
        peer: x.id,
        room: r.id,
        message: msg.id,
        at: now,
        exp: now + 120000,
        sender: msg.from,
        ...(msg.channel ? {channel:msg.channel} : {}),
        attempt: 0,
      });
    }
  return { id: msg.id };
}
// An immutable, terminal owner-only fixture, never a general-purpose posting route.
export function diagnostic(s, room, now) {
  const r = getRoom(s, room);
  check(
    !r.direct && !r.members.length && r.mode !== "off",
    "test_requires_isolated_room",
    403,
  );
  if (r.testId) return { message: r.testId, duplicate: true };
  check(
    !r.seq && s.subs.some((sub) => sub.room === r.id && sub.exp > now),
    "empty_subscribed_room_required",
    403,
  );
  const msg = {
    id: uid(),
    seq: ++r.seq,
    root: uid(),
    from: "synthetic",
    at: now,
    mention: "host",
    reply: null,
    path: ["synthetic"],
    text: "Synthetic Dot Room delivery check.",
    synthetic: true,
  };
  r.messages.push(msg);
  r.testId = msg.id;
  check(eligible(r, msg, "host", "all", now), "ineligible", 403);
  enqueueLocal(s, r.id, msg, now);
  const jobs = s.jobs
    .filter((j) => j.room === room && j.message === msg.id)
    .map((j) => j.id);
  audit(s, "synthetic_queued", r.id, msg.id, now);
  return { message: msg.id, jobs };
}
export function permitStart(s, a, now) {
  const r = getRoom(s, a.room);
  if (r.direct)
    check(
      directPeer(r, now).scope !== "read" || a.actor === "host",
      "write_denied",
      403,
    );
  if (a.actor !== "host") {
    const m = member(r, identifier(a.actor), now);
    check(m.site && m.scope !== "read");
  }
  s.grants = s.grants.filter((g) => !(g.room === r.id && g.actor === a.actor));
  const g = { id: uid(), actor: a.actor, room: r.id, exp: now + 300000 };
  s.grants.push(g);
  audit(s, "start_granted", r.id, g.actor, now);
  return g;
}
function localChannel(dialog, now) {
  return !dialog ? {} : {channel:{
    ...(dialog.peer?{transport:dialog.peer.phase==="active"?"p2p":"upgrading"}:{}),
    id:dialog.channel,open:dialog.peer?.phase!=="prepared" && !!dialog.ticket && !dialog.closed && currentAccess(dialog.binding,now)
  }};
}
export function status(s, now, includeSupport = false) {
  const hints = row => {
    if (!s.directOnly || !includeSupport) return {};
    const peer = peerSupport(row,now);
    if (!peer || !s.allowed.includes(row.host || row.direct.site)) return {};
    return {peerSupport:peer,featureStatus:Object.fromEntries(wireSupport.features.map(
      key=>[key,checkFeature(wireSupport,peer,key)]))};
  };
  return {
    ...(s.directOnly && includeSupport ? {support:wireSupport} : {}),
    origin: s.origin,
    fingerprint: s.key.kid,
    allowed: s.allowed,
    rooms: s.rooms.map(({ messages, members, ongoing, dialog, invitation, noticeGuard, notice, compatibility, instructionEdit, sharingEdit, sharing, ...r },i) => ({
      ...hints(s.rooms[i]),
      ...(sharing && (sharing.expiresAt==null || sharing.expiresAt>now) && grantBinding(s,s.rooms[i],now)?.durable?{sharing}:{}),
      ...(currentNotice(s,s.rooms[i],now)?{notice}:{}),
      ...(invitation?{invitation:{peer:invitation.peer,scope:invitation.scope}}:{}),
      ...r,...(r.connection?{connection:connectionView(r.connection)}:{}),...localChannel(dialog,now),
      ...(r.direct ? {ongoing:approvalView(s,{...r,members,ongoing},now)} : {}),
      members: members.map(({ principal, pub, ...m }) => ({
        ...m,
        expired: m.status === "active" && !currentAccess(m,now),
      })),
    })),
    links: s.links.map(({ pub, ongoing, dialog, noticeGuard, notice, compatibility, instructionEdit, sharingEdit, sharing, ...l },i) => ({
      ...hints(s.links[i]),
      ...(sharing && (sharing.expiresAt==null || sharing.expiresAt>now) && grantBinding(s,s.links[i],now)?.durable?{sharing}:{}),
      ...(currentNotice(s,s.links[i],now)?{notice}:{}),
      ...l,...(l.connection?{connection:connectionView(l.connection)}:{}),...localChannel(dialog,now), ...(l.direct ? {ongoing:approvalView(s,{...l,ongoing},now)} : {})
    })),
    subscriptions: s.subs
      .filter((x) => x.exp > now)
      .map(({ id, room, mode, exp }) => ({ id, room, mode, exp })),
    outstanding: s.jobs.filter((j) => j.exp > now).length,
    audit: s.audit.slice(0, 30),
  };
}
