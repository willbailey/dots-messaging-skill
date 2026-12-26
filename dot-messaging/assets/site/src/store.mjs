import {ownerArchive,seedHistory} from "./history.mjs";
import {pruneConsole} from "./console.mjs";
import {pruneOwnerAlerts} from "./alerts.mjs";
import {
  check,
  decode,
  encode,
  utf,
  keys,
  origin,
  uid,
  Fault,
} from "./security.mjs";

// The two local arrays are append-only apart from removals. Older Sites
// recorded their interleaving only in the newest-first audit ring. Keep
// reverse insertion order for rows whose creation has fallen out of it.
export function newestDirectRows(s) {
  const rows = [...s.rooms, ...s.links].filter(row => row.direct).slice(0, 26).reverse();
  const order = s.directOrder ?? s.audit
    .filter(e => e.action === "create_direct" || e.action === "host_verified")
    .map(e => e.room);
  const rank = new Map(order.map((id, i) => [id, i]));
  // With a saved order, unknown rows were added in this transaction.
  const fallback = s.directOrder ? -1 : order.length;
  return rows.sort((a,b) => (rank.get(a.id) ?? fallback) - (rank.get(b.id) ?? fallback));
}

// Mutations run on snapshots and may repeat. Never do I/O inside a mutation.
export function storage(env, direct = false) {
  const db = env.DB;
  const home = origin(env.ROOM_ORIGIN);
  const raw = decode(env.ROOM_SEAL);
  check(raw.length === 32, "configuration", 503);
  const key = crypto.subtle.importKey("raw", raw, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
  const params = (rev, iv) => ({
    name: "AES-GCM",
    iv,
    additionalData: utf(home + "|" + rev),
  });
  const archive=ownerArchive(db,key,home,read,change);
  async function read() {
    const row = await db
      .prepare("SELECT revision,sealed FROM room_state WHERE id=1")
      .first();
    if (!row) return { revision: 0, s: null };
    const [iv, data] = row.sealed.split(".");
    const plain = await crypto.subtle.decrypt(
      params(row.revision, decode(iv)),
      await key,
      decode(data),
    );
    const s = JSON.parse(new TextDecoder().decode(plain));
    check(
      s.origin === home && s.version === 1 && !!s.directOnly === direct,
      "state_version",
      503,
    );
    return { revision: row.revision, s };
  }
  async function change(mutator, now = Date.now()) {
    for (let n = 0; n < 10; n++) {
      const doc = await read();
      if (doc.s) { prune(doc.s, now); seedHistory(doc.s,now); }
      // Capture legacy order before this mutation can trim the audit ring.
      // Commit only local IDs, atomically with the existing encrypted state.
      if (direct && doc.s && !doc.s.directOrder)
        doc.s.directOrder = newestDirectRows(doc.s).map(row => row.id);
      const value = await mutator(doc.s, doc);
      if (direct && doc.s) pruneConsole(doc.s,now);
      if (direct && doc.s) pruneOwnerAlerts(doc.s,now);
      if (direct && doc.s)
        doc.s.directOrder = newestDirectRows(doc.s).map(row => row.id);
      if(direct && doc.s && doc.revision) await archive.prepare(doc.s,now);
      const bytes = utf(JSON.stringify(doc.s));
      check(bytes.length < 1350000, "room_full", 507);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const sealed =
        encode(iv) +
        "." +
        encode(
          await crypto.subtle.encrypt(
            params(doc.revision + 1, iv),
            await key,
            bytes,
          ),
        );
      const sql = doc.revision
        ? db
            .prepare(
              "UPDATE room_state SET revision=revision+1,sealed=? WHERE id=1 AND revision=?",
            )
            .bind(sealed, doc.revision)
        : db
            .prepare(
              "INSERT OR IGNORE INTO room_state(id,revision,sealed) VALUES(1,1,?)",
            )
            .bind(sealed);
      let result;
      try{
        result=direct && doc.s && doc.revision ? await archive.commit(doc.s,doc.revision,sql,now) : await sql.run();
      }catch(e){
        // State and history use the same store. Never acknowledge a write that
        // did not fit or guess which owner records it would be safe to erase.
        if(/SQLITE_FULL|database or disk is full|exceeded.*storage|storage.*limit|database.*size limit/i.test(e?.message))
          throw new Fault("storage_full",507);
        throw e;
      }
      if (result.meta.changes === 1) return value;
    }
    throw new Fault("busy", 503);
  }
  async function setup(owner, now) {
    check(env.ROOM_SETUP === "private-enroll", "enrollment_closed", 403);
    const keypair = await keys();
    return change((s, doc) => {
      check(!s, "already_enrolled", 409);
      doc.s = {
        version: 1,
        directOnly: direct,
        origin: home,
        owner,
        key: keypair,
        rooms: [],
        allowed: [],
        links: [],
        intents: [],
        used: {},
        subs: [],
        jobs: [],
        seen: {},
        audit: [],
        grants: [],
        window: 0,
        count: {},
      };
      audit(doc.s, "enrolled", null, null, now);
      return { fingerprint: keypair.kid };
    }, now);
  }
  return { read, change, setup,historyAction:archive.historyAction,historyItem:archive.historyItem,
    protocolItem:archive.protocolItem,protocolPage:archive.protocolPage };
}
export function audit(s, action, room, subject, at, source) {
  s.audit.unshift({ action, room, subject, at, ...(source?{source}:{}) });
  s.audit.length = Math.min(s.audit.length, 120);
}
function prune(s, now) {
  if(s.addressChecks)s.addressChecks=s.addressChecks.filter(x=>x.exp>now);
  if(s.addressProofs)s.addressProofs=s.addressProofs.filter(x=>x.exp>now);
  if(s.addressAttempts)s.addressAttempts=s.addressAttempts.filter(x=>x.until>now);
  // Direct payloads are a delivery buffer. Reads also enforce this cutoff.
  for (const r of s.rooms)
    if (r.direct) r.messages = r.messages.filter((m) => m.at + 900000 > now);
  for (const row of [...s.rooms, ...s.links]) {
    // Keep a monotonic claim marker, drop file metadata after its short lease.
    // Preserve ordering watermarks and pending receipt metadata, never expired bodies.
    const c=row.dialog;
    if(c)for(const field of ["sentRefs","fetched"])if(c[field])c[field]=c[field].filter(x=>x.exp>now);
    const peer=row.dialog?.peer;
    if (peer) for (const entry of peer.log) if (entry.at+900000<=now) delete entry.body;
    const offer=row.dialog?.offer;
    if (offer?.exp<=now) row.dialog.offer={turn:offer.turn,message:offer.message};
    if (Number.isSafeInteger(row.dialog?.binding?.exp) && row.dialog.binding.exp <= now) {
      if (row.messages) row.messages = row.messages.filter(m=>m.channel!==row.dialog.channel);
      row.dialog = {channel:row.dialog.channel,closed:true};
    }
  }
  if (s.originalTickets) s.originalTickets=s.originalTickets.filter(x=>x.exp>now);
  if (s.files) s.files=s.files.filter(x=>x.exp>now);
  for (const k of ["used", "seen"])
    for (const [id, t] of Object.entries(s[k])) if (t <= now) delete s[k][id];
  for (const k of ["subs", "intents", "jobs", "grants"])
    s[k] = s[k].filter((x) => x.exp > now);
  for (const sub of s.subs) if (sub.oldUntil <= now) delete sub.old;
}
