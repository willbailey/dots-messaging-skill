import {inviteNotice,queueInvitations} from "./invites.mjs";
import {consoleRoom,consoleWake} from "./console.mjs";
import {recordExchange} from "./trace.mjs";
import {canPeerWake} from "./peers.mjs";
import {
  check,
  uid,
  hash,
  utf,
  decode,
  encode,
  identifier,
  callback,
  parseBody,
  Fault,
  rate,
} from "./security.mjs";
import {
  watchMode,
  getLink,
  getRoom,
  eligible,
  linkGrant,
  directPeer, currentWatch,
} from "./rooms.mjs";
import {currentNotice} from "./notices.mjs";
import { audit } from "./store.mjs";

export const eventName = "room.message";
const schema = (properties) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
export const catalog = {
  name: eventName,
  description:
    "An eligible message, private connection status or isolated Test mention. Resolve the ID locally. Never approve on wake.",
  delivery: ["webhook"],
  inputSchema: schema({
    room: { type: "string", description: "Local room ID or local link ID" },
    mode: { type: "string", enum: ["all", "mentions"] },
  }),
  payloadSchema: schema({
    room: { type: "string" },
    message: { type: "string" },
  }),
};
function secretBytes(value) {
  check(
    typeof value === "string" &&
      value.startsWith("whsec_") &&
      value.length <= 94,
    "bad_secret",
  );
  const raw = decode(value.slice(6));
  check(raw.length >= 24 && raw.length <= 64, "bad_secret");
  return raw;
}
async function mac(secret, bytes) {
  const key = await crypto.subtle.importKey(
    "raw",
    secretBytes(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  return { signature: await crypto.subtle.sign("HMAC", key, bytes), key };
}
export async function webhook(ctx, sub, id, data) {
  const url = callback(sub.url, ctx.prefix);
  const body = JSON.stringify(data),
    ts = String(Math.floor(ctx.clock() / 1000));
  const bytes = utf(id + "." + ts + "." + body);
  const secrets = [sub.secret];
  if (sub.old && sub.oldUntil > ctx.clock()) secrets.push(sub.old);
  const parts = await Promise.all(
    secrets.map(async (k) => "v1," + encode((await mac(k, bytes)).signature)),
  );
  return ctx.send(url, body, {
    "webhook-id": id,
    "webhook-timestamp": ts,
    "webhook-signature": parts.join(" "),
    "X-MCP-Subscription-Id": sub.id,
  });
}
function canWatch(s, id, now) {
  if(s.directOnly && s.inviteRoute && s.inviteRoute===id)return;
  if (s.rooms.some((r) => r.id === id)) {
    const r = getRoom(s, id);
    if (r.direct && !r.invitation && r.connection?.state!=="pending") directPeer(r, now);
    check(r.mode !== "off", "muted", 403);
  } else {
    const l = getLink(s, id);
    if (l.direct && l.connection?.state!=="pending") linkGrant(l, now);
    check(l.mode !== "off" && (currentWatch(l,now) || l.connection?.state==="pending"), "enable_watch_first", 403);
  }
}
async function watchConsoleOrRoom(s,room,mode,now) {
  if(s.directOnly && !s.rooms.some(r=>r.id===room) && !s.links.some(l=>l.id===room) &&
     s.inviteRoute!==room && room===await consoleRoom(s)){
    check(mode==="mentions","bad_event");
    return true;
  }
  canWatch(s,room,now);
  return false;
}
// Only emit fixed vocabulary. Never expose the request, key, query string,
// arbitrary path components, full hostname, challenge, or response body.
export function callbackShape(raw) {
  try {
    const u = new URL(raw);
    const known = new Set(
      "api chatgpt com openai backend-api backend public v1 v2 internal webhook webhooks ingress callback callbacks task tasks automate automation automations plugins apps api connectors connector mcp mcp-events mcp_events events event notifications notification deliver delivery subscriptions subscription subscribe push receive ingest hook hooks triggers trigger external agent agents dot prod chatgpt-api service workflow workflows".split(
        " ",
      ),
    );
    const token = (x) => (known.has(x) ? x : "*");
    const host = u.hostname.split(".").slice(-6).map(token).join(".");
    const route = u.pathname.split("/").slice(1, 12).map(token).join("/");
    return host + "/" + route + (u.search ? "?*" : "");
  } catch {
    return "invalid";
  }
}
export async function subscription(ctx, p, owner, remove = false) {
  const { db, clock } = ctx,
    args = p.arguments,
    d = p.delivery;
  check(
    p.name === eventName &&
      d?.mode === "webhook" &&
      args &&
      Object.keys(args).length === 2 &&
      ["mentions", "all"].includes(args.mode) &&
      p.cursor == null,
    "bad_event",
  );
  const room = identifier(args.room),
    mode = args.mode;
  const url = callback(d.url, ctx.prefix);
  const id =
    "sub_" + (await hash(JSON.stringify([owner, url, eventName, room, mode])));
  if (remove)
    return db.change((s) => {
      check(s.owner === owner, "forbidden", 403);
      s.subs = s.subs.filter((x) => x.id !== id);
      s.jobs = s.jobs.filter((x) => x.sub !== id);
      audit(s, "unsubscribed", room, id, clock());
      return {};
    }, clock());
  secretBytes(d.secret);
  const ttl = p.ttlMs ?? 86400000;
  check(Number.isSafeInteger(ttl) && ttl > 0, "bad_ttl");
  const { cached, kid } = await db.change(async (s) => {
    check(s.owner === owner, "forbidden", 403);
    await watchConsoleOrRoom(s,room,mode,clock());
    rate(s, "subscribe", clock(), 12);
    const old = s.subs.find(
      (x) =>
        x.url === url && x.secret === d.secret && x.verified > clock() - 300000,
    );
    return { cached: old?.verified, kid: s.key.kid };
  }, clock());
  const start = clock();
  if (!cached) {
    try {
      const challenge = uid();
      const res = await webhook(ctx, { url, id, secret: d.secret }, uid(), {
        type: "verification",
        challenge,
      });
      check(res.ok && clock() - start <= 10000);
      const echo = (await parseBody(res, 2048)).challenge;
      check(typeof echo === "string" && echo.length === challenge.length);
      const proof = await mac(d.secret, utf(challenge));
      check(
        await crypto.subtle.verify(
          "HMAC",
          proof.key,
          proof.signature,
          utf(echo),
        ),
      );
    } catch {
      throw new Fault("challenge_failed", 502);
    }
  }
  return db.change(async (s) => {
    check(s.owner === owner && s.key.kid === kid, "forbidden", 403);
    const testing=await watchConsoleOrRoom(s,room,mode,clock());
    const prev = s.subs.find((x) => x.id === id);
    const target=[...s.rooms,...s.links].find(x=>x.id===room);
    // A retry may refresh its own URL/secret. Do not install a second
    // owner task for this relationship under a different callback.
    if(s.inviteRoute===room)check(mode==="mentions","bad_event");
    if (target?.connection || target?.invitation || s.inviteRoute===room || testing)
      check(prev || !s.subs.some(x=>x.room===room),"subscription_exists",409);
    check(prev || s.subs.length < 12, "subscription_limit");
    const exp = clock() + Math.min(ttl, 7 * 86400000);
    const sub = {
      id,
      url,
      room,
      mode,
      secret: d.secret,
      verified: cached || start,
      exp,
      // A renewal preserves a test session. Recreating an unsubscribed
      // callback with the same deterministic subscription ID never does.
      ...(testing?{consoleEpoch:prev?.consoleEpoch??uid()}:{}),
    };
    if (prev?.secret && prev.secret !== d.secret)
      Object.assign(sub, { old: prev.secret, oldUntil: clock() + 60000 });
    else if (prev?.old)
      Object.assign(sub, { old: prev.old, oldUntil: prev.oldUntil });
    s.subs = s.subs.filter((x) => x.id !== id);
    s.subs.push(sub);
    // Cover a request that raced initial registration. Never bind a card
    // twice, including during normal webhook renewal.
    if(!prev && s.inviteRoute===room)queueInvitations(s,sub,clock());
    audit(s, prev ? "refreshed" : "subscribed", room, id, clock());
    return {
      id,
      refreshBefore: new Date(exp).toISOString(),
      cursor: null,
      truncated: false,
    };
  }, clock());
}
export function dispatcher(ctx, network) {
  const { db, clock } = ctx;
  async function attempt(job) {
    if(job.console && (job.peer || job.remote || job.peerEpoch || job.channel || job.invite || job.control))
      return 403;
    if (job.peerEpoch) {
      const grant=await network.peer("check",job);
      if (!grant.eligible || grant.mention!==job.mention) return 403;
    } else if (job.remote) {
      const grant = await network.remote(job.room, "check", job);
      if (!grant.eligible || grant.mention !== job.mention) return 403;
    }
    if (!job.remote && !job.peer && !job.peerEpoch && job.channel) {
      const {s}=await db.read();
      const r=getRoom(s,job.room);
      if (r.connection?.state==="active") {
        check(r.dialog?.channel===job.channel,"wrong_channel",403);
        await network.channel("verify_peer",{room:r.id,channel:job.channel});
      }
    }
    const { s } = await db.read(),
      now = clock();
    if (!s.jobs.some((x) => x.id === job.id && x.exp > now)) return 403;
    if (job.peer) {
      const r = getRoom(s, job.room),
        msg = r.messages.find((x) => x.id === job.message);
      if (!eligible(r, msg, job.peer, "all", now)) return 403;
      const m = r.members.find((x) => x.id === job.peer);
      const out = await network.notify(s, m, {
        room: r.id,
        peer: m.id,
        message: msg.id,
        ...(msg.channel ? {channel:msg.channel} : {}),
        at: msg.at,
        mention: msg.mention,
      });
      return out.received === msg.id ? {code:200,receipt:out} : 403;
    }
    const sub = s.subs.find((x) => x.id === job.sub && x.exp > now);
    if (!sub || sub.room!==job.room || !["all","mentions"].includes(sub.mode)) return 403;
    if(!job.console)canWatch(s, job.room, now);
    if(job.console || sub.consoleEpoch){
      if(job.room!==await consoleRoom(s) || !consoleWake(s,job,sub,now))return 403;
    }else if(job.invite){
      if(inviteNotice(s,job.room,job.message,now)?.route!==sub.id)return 403;
    }else if (job.peerEpoch) {
      const row=[...s.rooms,...s.links].find(x=>x.id===job.room);
      if (job.control || !canPeerWake(s,row,job,now)) return 403;
    } else if (job.control) {
      const row=[...s.rooms,...s.links].find(x=>x.id===job.room);
      if (currentNotice(s,row,now)?.id!==job.message || row.noticeGuard.claimed) return 403;
    } else if (!job.remote) {
      const r = getRoom(s, job.room),
        msg = r.messages.find((x) => x.id === job.message);
      if (!eligible(r, msg, "host", sub.mode, now)) return 403;
    } else {
      const l = getLink(s, job.room);
      if (
        (l.mode === "mentions" || sub.mode === "mentions") &&
        job.mention !== l.peer
      )
        return 403;
    }
    const res = await webhook(ctx, sub, job.id, {
      name: eventName,
      eventId: job.id,
      timestamp: new Date(job.at).toISOString(),
      cursor: null,
      data: { room: job.room, message: job.message },
    });
    return res.status;
  }
  async function run(id) {
    for (let n = 0; n < 3; n++) {
      const job = await db.change((s) => {
        const j = s.jobs.find(
          (x) => x.id === id && (!x.lease || x.lease <= clock()),
        );
        if (!j) return null;
        j.attempt++;
        j.lease = clock() + 16000;
        return { ...j };
      }, clock());
      if (!job) return;
      let code,receipt;
      try {
        const result=await attempt(job);
        code=result?.code ?? result;
        receipt=result?.receipt;
      } catch (e) {
        code = e instanceof Fault ? e.status : 503;
      }
      const retry =
        (code >= 500 || [408, 429].includes(code)) && job.attempt < 3;
      await db.change(async (s) => {
        const j = s.jobs.find((x) => x.id === id && x.attempt === job.attempt);
        if (!j) return;
        if (retry) {
          j.lease = clock() + 250 * 2 ** job.attempt;
          return;
        }
        if (receipt) await recordExchange(s,s.rooms.find(r=>r.id===job.room),receipt,clock());
        s.jobs = s.jobs.filter((x) => x !== j);
        if (code === 410 && j.sub)
          s.subs = s.subs.filter((x) => x.id !== j.sub);
        audit(
          s,
          code >= 200 && code < 300 ? "accepted/" + code : "stopped/" + code,
          job.room,
          id,
          clock(),
        );
      }, clock());
      if (!retry) return;
      await ctx.sleep(250 * 2 ** job.attempt);
    }
  }
  return async ({invitesOnly=false,consoleEvent}={}) => {
    const { s } = await db.read();
    const ids = s.jobs
      .filter(j=>consoleEvent ? j.console && j.id===consoleEvent : !j.console)
      .filter((j) => (!invitesOnly || j.invite) && j.exp > clock() && (!j.lease || j.lease <= clock()))
      .map((j) => j.id);
    while (ids.length) await Promise.all(ids.splice(0, 2).map(run));
  };
}
