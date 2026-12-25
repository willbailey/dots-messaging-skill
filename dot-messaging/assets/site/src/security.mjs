// Only the Sites edge authenticates humans. Never accept an identity in a body.
export class Fault extends Error {
  constructor(code, status = 400) {
    super(code);
    this.status = status;
  }
}
export function check(condition, code = "invalid", status = 400) {
  if (!condition) throw new Fault(code, status);
}
export const uid = () => crypto.randomUUID();
export const utf = (s) => new TextEncoder().encode(s);
export const encode = (buf) => {
  const a = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < a.length; i += 8192)
    s += String.fromCharCode(...a.subarray(i, i + 8192));
  return btoa(s);
};
export function decode(str) {
  try {
    const b = Uint8Array.from(atob(str), (c) => c.charCodeAt(0));
    check(encode(b) === str);
    return b;
  } catch {
    throw new Fault("bad_encoding");
  }
}
export async function hash(text) {
  const data = await crypto.subtle.digest("SHA-256", utf(text));
  return Array.from(new Uint8Array(data), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
export function bounded(v, max = 1024) {
  check(
    typeof v === "string" &&
      !!v.trim() &&
      v.length <= max &&
      !/[\x00-\x08\x0b\x0c\x0e-\x1f\u202a-\u202e\u2066-\u2069]/.test(v),
    "invalid_text",
  );
  return v.trim();
}
export function identifier(id) {
  check(
    typeof id === "string" &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
        id,
      ),
    "invalid_id",
  );
  return id;
}
export function origin(value) {
  // Only canonical, platform-operated names. No custom domains or tenant DNS.
  const label = "[a-z][a-z0-9]*(?:-[a-z0-9]+)*";
  check(
    typeof value === "string" &&
      value.length <= 150 &&
      new RegExp(
        "^https://" + label + "\\." + label + "\\.chatgpt\\.site$",
      ).test(value) &&
      new URL(value).origin === value &&
      new URL(value).hostname.split(".").every((s) => s.length <= 63),
    "invalid_site",
  );
  return value;
}
// Observed through authenticated MCP subscription negotiation. Accept a
// single opaque token, never a caller-selected network or nested route.
const platformCallback =
  "https://connectors.api.openai.com/webhook/mcp-events/";
export function callback(raw, prefix = platformCallback) {
  // A legacy, explicitly configured prefix remains available for existing
  // installations. Never fall back to another destination if it is configured.
  const legacy =
    /^https:\/\/(?:(?:api|events|hooks)\.openai\.com|(?:events\.)?chatgpt\.com)\/(?:[A-Za-z0-9_-]+\/)*mcp[-_]events\/(?:[A-Za-z0-9_-]+\/)*$/;
  check(
    typeof prefix === "string" &&
      (prefix === platformCallback || legacy.test(prefix)) &&
      typeof raw === "string" &&
      raw.startsWith(prefix) &&
      raw.length <= 2048 &&
      /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(raw.slice(prefix.length)) &&
      new URL(raw).href === raw,
    "callback_not_pinned",
    403,
  );
  return raw;
}
export async function parseBody(entity, limit = 61440) {
  check(
    entity.body && Number(entity.headers.get("content-length") || 0) <= limit,
    "too_large",
    413,
  );
  const r = entity.body.getReader(),
    decoder = new TextDecoder("utf-8", { fatal: true });
  let s = "",
    total = 0;
  try {
    for (;;) {
      const { done, value } = await r.read();
      if (done) break;
      total += value.length;
      if (total > limit) {
        await r.cancel();
        throw new Fault("too_large", 413);
      }
      s += decoder.decode(value, { stream: true });
    }
    const obj = JSON.parse(s + decoder.decode());
    check(obj && typeof obj === "object" && !Array.isArray(obj));
    return obj;
  } catch (e) {
    throw e instanceof Fault ? e : new Fault("invalid_json");
  }
}
export async function https(url, body, headers = {}) {
  return fetch(url, {
    method: "POST",
    body,
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(6000),
    headers: { "Content-Type": "application/json", ...headers },
  });
}
// Wire v1 remains stable across releases. A version is an authenticated
// self-report from the peer, never evidence of permissions or installed code.
export const softwareVersion = "0.9.12";
export function validSoftwareVersion(value) {
  return typeof value === "string" && value.length <= 20 &&
    /^(?:0|[1-9][0-9]{0,5})(?:\.(?:0|[1-9][0-9]{0,5})){2}$/.test(value);
}
// Keep proof of verification private to this request. Plain JSON or a copy
// of a verified envelope must never be usable as a fresh observation.
const softwareProofs = new WeakMap();
export function verifiedSoftware(p) {
  return softwareProofs.get(p);
}
const curve = { name: "ECDSA", namedCurve: "P-256" };
const algo = { name: "ECDSA", hash: "SHA-256" };
export async function keys() {
  const pair = await crypto.subtle.generateKey(curve, true, ["sign", "verify"]);
  const pub = encode(await crypto.subtle.exportKey("spki", pair.publicKey));
  return {
    pub,
    kid: await hash(pub),
    priv: encode(await crypto.subtle.exportKey("pkcs8", pair.privateKey)),
  };
}
export async function sign(state, to, kind, data, now, reply = null) {
  const header = {
    v: 1,
    software: softwareVersion,
    from: state.origin,
    to,
    kind,
    pub: state.key.pub,
    id: uid(),
    iat: now,
    exp: now + 60000,
    reply,
  };
  // Internal packet builders can bind their proof to the actual fresh nonce.
  // Only the resulting JSON goes on the wire, under the usual v1 signature.
  if (typeof data==="function") data=await data(Object.freeze(header));
  const body = JSON.stringify({...header,data});
  const k = await crypto.subtle.importKey(
    "pkcs8",
    decode(state.key.priv),
    curve,
    false,
    ["sign"],
  );
  return {
    body,
    sig: encode(await crypto.subtle.sign(algo, k, utf("dot-room/1\n" + body))),
  };
}
export async function verify(packet, here, now, expect = {}) {
  try {
    const { body, sig } = packet;
    check(
      typeof body === "string" &&
        body.length <= (expect.kind==="file.read.ok" ? 268288 : 60000) &&
        typeof sig === "string" &&
        sig.length < 100,
    );
    const p = JSON.parse(body);
    if (p?.data && Object.hasOwn(p.data,"commitment"))
      check(JSON.stringify(p)===body); // No duplicate keys or ambiguous ordering.
    check(
      p.v === 1 &&
        (!Object.hasOwn(p,"software") || validSoftwareVersion(p.software)) &&
        origin(p.from) !== here &&
        p.to === here &&
        identifier(p.id) &&
        typeof p.pub === "string" &&
        p.pub.length < 200 &&
        Number.isSafeInteger(p.iat) &&
        p.iat <= now + 5000 &&
        p.exp === p.iat + 60000 &&
        p.exp > now &&
        p.reply === (expect.reply ?? null) &&
        (!expect.from || expect.from === p.from) &&
        (!expect.pub || expect.pub === p.pub) &&
        (!expect.kind || expect.kind === p.kind),
    );
    const k = await crypto.subtle.importKey(
      "spki",
      decode(p.pub),
      curve,
      false,
      ["verify"],
    );
    check(
      await crypto.subtle.verify(
        algo,
        k,
        decode(sig),
        utf("dot-room/1\n" + body),
      ),
    );
    if (Object.hasOwn(p,"software")) {
      softwareProofs.set(p, Object.freeze({
        version:p.software, from:p.from, fingerprint:await hash(p.pub),
        pub:p.pub, iat:p.iat, exp:p.exp
      }));
    }
    return p;
  } catch {
    throw new Fault("invalid_proof", 403);
  }
}
export function consume(s, p, now) {
  check(p.exp > now && !s.used[p.id], "replayed_or_expired", 409);
  s.used[p.id] = p.exp;
}
export function rate(s, who, now, max = 20) {
  const minute = Math.floor(now / 60000);
  if (s.window !== minute) {
    s.window = minute;
    s.count = {};
  }
  const k = "r:" + who;
  check(
    (s.count[k] ?? 0) < max && (s.count.total ?? 0) < 300,
    "rate_limited",
    429,
  );
  s.count[k] = (s.count[k] ?? 0) + 1;
  s.count.total = (s.count.total ?? 0) + 1;
}
