import test from "node:test";
import {localBinding,migrateHistory} from "../dot-messaging/assets/site/scripts/local-db.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID as uuid } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Boot the published installer, then upgrade the same checkout. Load both exact
// Worker artifacts to let the two synthetic installations upgrade independently.
async function releases(t) {
  const base = mkdtempSync(join(tmpdir(), "dot-channel-upgrade-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const archive = "downloads/dot-messaging-0.3.0.zip";
  assert.equal(createHash("sha256").update(readFileSync(archive)).digest("hex"),
    "53b76cb56d243da104c0cc0434bb3237c97a6a719e272fca35a481a85e10b199");
  execFileSync("unzip", ["-q", archive, "-d", base]);
  const checkout = join(base, "site"), project = "appgprj_0123456789abcdef";
  const installer = "dot-messaging/scripts/bootstrap.mjs";
  const entry = pathToFileURL(join(checkout, "dist/server/index.js")).href;
  execFileSync(process.execPath, [join(base, installer), checkout, project]);
  const old = (await import(entry + "?release=0.3.0")).default;
  const { database } = await import(pathToFileURL(join(base,
    "dot-messaging/assets/site/scripts/local-db.mjs")).href);
  const config = () => readFileSync(join(checkout, ".openai/hosting.json"), "utf8");
  const original = config();
  execFileSync(process.execPath, [installer, checkout, project, "--update"]);
  assert.deepEqual(JSON.parse(config()),{...JSON.parse(original),r2:"BUCKET"});
  const upgraded = (await import(entry + "?release=upgraded")).default;
  return { old, upgraded, database };
}

async function pair(t) {
  const { old, upgraded, database } = await releases(t);
  const peers = new Map(), callbacks = new Map(), events = [], packetKinds = [];
  // Intercept the Worker transport itself. No connections leave the test.
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.redirect, "error");
    if (peers.has(url)) {
      packetKinds.push(JSON.parse(JSON.parse(init.body).body).kind);
      return peers.get(url)(new Request(url, init));
    }
    const key = callbacks.get(url);
    assert.ok(key, "unexpected destination");
    const h = new Headers(init.headers), id = h.get("webhook-id");
    const signature = createHmac("sha256", key)
      .update(id + "." + h.get("webhook-timestamp") + "." + init.body).digest("base64");
    assert.ok(h.get("webhook-signature").split(" ").includes("v1," + signature));
    const event = JSON.parse(init.body);
    if (event.type === "verification") return Response.json({ challenge: event.challenge });
    assert.equal(event.eventId, id);
    assert.equal(event.name, "room.message");
    const receiver=event.data.room===room?host:guest;
    const status=await receiver.status();
    const target=[...status.rooms,...status.links].find(x=>x.id===event.data.room);
    if (target?.notice?.id!==event.data.message) events.push(event.data);
    return new Response(null, { status: 200 });
  });

  async function install(label) {
    const origin = "https://direct." + label + ".chatgpt.site";
    const env = {
      ROOM_ORIGIN: origin, ROOM_SEAL: randomBytes(32).toString("base64"),
      // Bootstrap from the published schema. Simulate the current D1 API
      // (including batch and all) on that same connection for both Workers.
      ROOM_SETUP: "private-enroll", DB: localBinding(database().sql),
    };
    t.after(() => env.DB.sql.close());
    let worker = old;
    const serve = req => worker.fetch(req, env);
    peers.set(origin + "/room/v1", serve);
    async function rpc(method, params = {}) {
      const res = await serve(new Request(origin + "/mcp", {
        method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        headers: { "Content-Type": "application/json", "oai-authenticated-user-id": label },
      }));
      const { error, result } = await res.json();
      if (error || result?.isError) throw Error(error?.message ?? result.content[0].text);
      return result;
    }
    const tool = async (name, args = {}) =>
      JSON.parse((await rpc("tools/call", { name, arguments: args })).content[0].text);
    const { fingerprint } = await tool("bind_owner", { origin });
    delete env.ROOM_SETUP;
    return {
      origin, fingerprint, tool, rpc,
      status: () => tool("room_status"),
      switchTo: version => {
        if (version===upgraded) migrateHistory(env.DB.sql);
        worker = version;
      },
      sealed: () => env.DB.sql.prepare("SELECT revision, sealed FROM room_state WHERE id=1").get(),
      async subscribe(room) {
        const key = randomBytes(32);
        const url = "https://connectors.api.openai.com/webhook/mcp-events/migration-" + label;
        callbacks.set(url, key);
        const delivery = { mode: "webhook", url, secret: "whsec_" + key.toString("base64") };
        assert.ok((await rpc("events/subscribe", {
          name: "room.message", arguments: { room, mode: "mentions" }, delivery,
        })).id);
      },
    };
  }
  const host = await install("alder"), guest = await install("birch");
  const title = "Demo";
  const target = ({ origin, fingerprint }) => ({ site: origin, fingerprint });
  await host.tool("allow_site", { site: guest.origin, allow: true });
  await guest.tool("allow_site", { site: host.origin, allow: true });
  const { room } = await host.tool("create_direct", { title, ...target(guest) });
  const { peer, link } = await guest.tool("request_direct", { room, ...target(host) });
  const grant = { decision: "approve", scope: "post", days: 1 };
  await host.tool("authorize", { room, member: peer, fingerprint: guest.fingerprint, ...grant });
  await guest.tool("authorize_link", { room: link, title, fingerprint: host.fingerprint, ...grant });
  await guest.tool("watch", { room: link, mode: "mentions" });
  await host.subscribe(room);
  await guest.subscribe(link);
  const hostPlan = { room, title, ...target(guest), scope: grant.scope,
    expiresAt: (await host.status()).rooms[0].members[0].exp };
  const guestPlan = { room: link, title, ...target(host), scope: grant.scope,
    expiresAt: (await guest.status()).links[0].grant.exp };
  const permission = { mode: "start_and_reply", acceptStarts: true };
  const a = await host.tool("set_ongoing", { ...hostPlan, ...permission });
  const b = await guest.tool("set_ongoing", { ...guestPlan, ...permission, acceptStarts: false });
  const post = (room, mention, approval, text) => ({ room, mention, approval, text, clientId: uuid() });
  return {
    old, upgraded, host, guest, room, link, events, hostPlan, guestPlan, packetKinds,
    fromHost: text => post(room, peer, a.ongoing.id, text),
    fromGuest: text => post(link, "host", b.ongoing.id, text),
  };
}

test("0.3.0 encrypted state, standing grants, notices and ordinary replies survive rolling upgrade and rollback", async t => {
  const { old, upgraded, host, guest, room, link, events, fromHost, fromGuest } = await pair(t);
  const initial = fromHost("Synthetic fixture before upgrade");
  const first = await host.tool("post_message", initial);
  const before = await Promise.all([host.status(), guest.status()]);
  const sealed = [host.sealed(), guest.sealed()];
  assert.ok(before[0].rooms[0].ongoing.id && before[1].links[0].ongoing.id);
  assert.ok(!sealed[0].sealed.includes(initial.text));
  for (const state of before) assert.equal(state.subscriptions.length, 1);
  host.switchTo(upgraded);
  assert.deepEqual(await host.status(), before[0]);
  assert.deepEqual(host.sealed(), sealed[0]);
  assert.equal((await host.tool("post_message", initial)).id, first.id);
  assert.deepEqual(events, [{ room: link, message: first.id }]);
  // A still-legacy guest can receive, read and reply to the upgraded host.
  const read = async id => (await guest.tool("messages", { room: link, message: id }))
    .untrustedPeerData.untrusted[0];
  assert.equal((await read(first.id)).text, initial.text);
  const reply = await guest.tool("post_message", { ...fromGuest("Old peer reply"), reply: first.id });
  assert.deepEqual(events.at(-1), { room, message: reply.id });
  const prior = await guest.status(), guestCipher = guest.sealed();
  const secondUpgrade = Date.now();
  guest.switchTo(upgraded);
  assert.deepEqual(await guest.status(), prior);
  assert.deepEqual(guest.sealed(), guestCipher);
  assert.equal((await read(first.id)).text, initial.text);
  const terminal = (await host.tool("messages", { room, message: reply.id })).untrusted[0];
  assert.equal(terminal.terminal, true);
  await assert.rejects(host.tool("post_message", { ...fromHost("Blocked"), reply: reply.id }), /cycle/);
  const start = fromGuest("Guest initiated using existing approval");
  const next = await guest.tool("post_message", start);
  assert.deepEqual(events.at(-1), { room, message: next.id });
  const after = await Promise.all([host.status(), guest.status()]);
  for (const [i, state] of after.entries()) {
    assert.equal(state.fingerprint, before[i].fingerprint);
    assert.deepEqual(state.allowed, before[i].allowed);
    assert.deepEqual(state.subscriptions, before[i].subscriptions);
  }
  assert.deepEqual(after[0].rooms[0].members, before[0].rooms[0].members);
  assert.deepEqual(after[0].rooms[0].ongoing, before[0].rooms[0].ongoing);
  // Only the newly verified peer report may differ. No grant, key, mute,
  // receipt consent or other pre-upgrade link property can change.
  assert.equal(before[1].links[0].observedSoftware, undefined);
  const observed = after[1].links[0].observedSoftware;
  assert.ok(Number.isSafeInteger(observed.at) && observed.at >= secondUpgrade && observed.at <= Date.now());
  assert.deepEqual(after[1].links, [{...before[1].links[0], observedSoftware: {
    at: observed.at, version: JSON.parse(readFileSync("package.json","utf8")).version,
  }}]);
  host.switchTo(old);
  guest.switchTo(old);
  assert.deepEqual(await host.status(), after[0]);
  assert.deepEqual(await guest.status(), after[1]);
  assert.equal((await guest.tool("post_message", start)).id, next.id);
  const last = await host.tool("post_message", { ...fromHost("Rollback reply"), reply: next.id });
  assert.equal((await read(last.id)).terminal, true);
  assert.deepEqual(events.map(x => x.message), [first.id, reply.id, next.id, last.id]);
});

test("0.3.0 standing starts and an old peer cannot substitute for bilateral channel approval", async t => {
  const { old, upgraded, host, guest, hostPlan, guestPlan, room, link, events } = await pair(t);
  const channel = uuid();
  const catalog = async local => (await local.rpc("tools/list")).tools.map(x => x.name);
  assert.ok(!(await catalog(host)).includes("open_channel"));
  guest.switchTo(upgraded);
  assert.ok((await catalog(guest)).includes("open_channel"));
  await assert.rejects(guest.tool("open_channel", { ...guestPlan, channel }));
  guest.switchTo(old);
  host.switchTo(upgraded);
  assert.equal((await host.tool("channel_status", { room })).open, false);
  await host.tool("open_channel", { ...hostPlan, channel, acceptStarts: true });
  await assert.rejects(guest.tool("open_channel", { ...guestPlan, channel }), /Invalid arguments/);
  const turn = { channel, turn: 1, text: "Must not be sent", clientId: uuid() };
  await assert.rejects(guest.tool("channel_message", { room: link, ...turn }), /Invalid arguments/);
  await assert.rejects(host.tool("channel_message", { room, ...turn }));
  const pending = await host.tool("channel_status", { room, channel });
  assert.equal(pending.open, false);
  assert.deepEqual(events, []);
});

test("closing a channel blocks ordinary sends and erases turn content even for legacy readers", async t => {
  const { old, upgraded, host, guest, hostPlan, guestPlan, room, link,
    events, fromHost, fromGuest, packetKinds } = await pair(t);
  host.switchTo(upgraded);
  guest.switchTo(upgraded);
  const channel = uuid();
  await host.tool("open_channel", { ...hostPlan, channel, acceptStarts: true });
  await guest.tool("open_channel", { ...guestPlan, channel });
  host.switchTo(old);
  await assert.rejects(guest.tool("channel_message", {
    room: link, channel, turn: 1, text: "No current host confirmation", clientId: uuid(),
  }));
  assert.ok(!packetKinds.includes("channel.message"), "sent to a downgraded host");
  host.switchTo(upgraded);
  const { id } = await guest.tool("channel_message", {
    room: link, channel, turn: 1, text: "Isolated channel turn", clientId: uuid(),
  });
  assert.deepEqual(events, [{ room, message: id }]);
  // A peer that falls back to an old build cannot prove fresh channel consent.
  guest.switchTo(old);
  await assert.rejects(host.tool("channel_message", {
    room, channel, turn: 2, text: "Missing consent", reply: id, clientId: uuid(),
  }));
  await assert.rejects(guest.tool("post_message", fromGuest("No ordinary fallback")));
  assert.equal((await host.tool("channel_status", { room, channel })).count, 1);
  guest.switchTo(upgraded);
  await host.tool("close_channel", { room, channel });
  const sent = packetKinds.length;
  await assert.rejects(host.tool("post_message", fromHost("Cannot bypass closure")));
  await assert.rejects(guest.tool("post_message", fromGuest("Cannot bypass closure")));
  const { approval, ...once } = fromGuest("One-time fallback forbidden");
  await assert.rejects(guest.tool("send_once", { ...guestPlan, ...once }));
  await assert.rejects(guest.tool("channel_message", {
    room: link, channel, turn: 1, text: "Already closed", clientId: uuid(),
  }));
  // A remote denial is too late if the text has already reached the peer.
  for (const kind of ["post", "channel.message"])
    assert.ok(!packetKinds.slice(sent).includes(kind), "closed-channel text crossed the wire");
  // Inspect with an old reader only. Legacy code cannot enforce channel closure.
  // Revoke channel participants' access on both sides before any real downgrade.
  host.switchTo(old);
  guest.switchTo(old);
  assert.deepEqual((await host.tool("messages", { room, message: id })).untrusted, []);
  const read = await guest.tool("messages", { room: link, message: id });
  assert.deepEqual(read.untrustedPeerData.untrusted, []);
  host.switchTo(upgraded);
  guest.switchTo(upgraded);
  await assert.rejects(host.tool("post_message", { ...fromHost("Blocked"), reply: id }));
  await assert.rejects(guest.tool("post_message", fromGuest("Still closed")));
  assert.deepEqual(events, [{ room, message: id }]);
});
