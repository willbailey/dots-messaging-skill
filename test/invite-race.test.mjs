import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes, randomUUID} from "node:crypto";
import {application} from "../dot-messaging/assets/site/src/worker.mjs";
import {database} from "../dot-messaging/assets/site/scripts/local-db.mjs";
import {keys, sign} from "../dot-messaging/assets/site/src/security.mjs";
import {pngEncode} from "../dot-messaging/assets/site/src/png.mjs";

// Exercise the real /invite and /mcp handlers using the in-memory Site fixture.
// The only allowed outbound call is the local webhook emulator.
async function fixture(t, singleUse=false) {
  const origin = "https://inbox.synthetic.chatgpt.site";
  const owner = "synthetic-owner";
  const env = {ROOM_ORIGIN:origin, ROOM_SETUP:"private-enroll",
    ROOM_SEAL:randomBytes(32).toString("base64"), DB:database()};
  t.after(() => env.DB.sql.close());
  let now = Date.now(), verified = true;
  const clock = () => now;
  const callbacks = [];
  const delivery = {mode:"webhook", secret:"whsec_"+randomBytes(32).toString("base64"),
    url:"https://connectors.api.openai.com/webhook/mcp-events/synthetic"};
  async function send(url, body, headers) {
    assert.equal(url, delivery.url);
    const event = JSON.parse(body);
    if (event.type === "verification")
      return Response.json({challenge:verified ? event.challenge : "invalid"});
    assert.match(headers["webhook-signature"], /^v1,/);
    callbacks.push(event);
    return new Response(null, {status:202});
  }
  const app = application({directOnly:true, clock, send});
  function post(path, data, user) {
    return app.fetch(new Request(origin+path, {method:"POST", body:JSON.stringify(data),
      headers:{"content-type":"application/json", ...(user ? {"oai-authenticated-user-id":user} : {})}}), env);
  }
  async function rpc(method, params, user=owner) {
    return (await post("/mcp", {jsonrpc:"2.0", id:1, method, params}, user)).json();
  }
  async function tool(name, args={}) {
    const result = (await rpc("tools/call", {name, arguments:args})).result;
    assert.ok(result && !result.isError, name);
    return JSON.parse(result.content[0].text);
  }
  const {fingerprint} = await tool("bind_owner", {origin});
  delete env.ROOM_SETUP;
  const avatar = Buffer.from(await pngEncode(1,1,Uint8Array.of(0,42,42,42))).toString("base64");
  await tool("sync_dot_profile", {origin, fingerprint, revision:"none", inviteRevision:"none",
    intent:"setup", name:"Synthetic Dot", appearance:"png", avatar});
  const {url, revision} = await tool("invite_create", {singleUse, replace:false});
  const {inbox} = await tool("invitation_requests");
  async function packet(label="one") {
    const requester = {origin:"https://requester."+label+".chatgpt.site", key:await keys()};
    return sign(requester, origin, "invite.request", {fingerprint,
      token:new URL(url).hash.slice(1).split(".")[0], room:randomUUID(),
      title:"Synthetic topic", scope:"post"}, now);
  }
  async function submit(label) {
    const response = await post("/invite", await packet(label));
    assert.equal(response.status, 200);
    return JSON.parse((await response.json()).body).data.request;
  }
  function subscribe(room=inbox, user=owner, mode="mentions") {
    // With no waitUntil runtime the handler must flush before it returns.
    // No manual dispatcher call or later request can rescue a missed wake.
    return rpc("events/subscribe", {name:"room.message",
      arguments:{room, mode}, delivery}, user);
  }
  return {tool, submit, subscribe, callbacks, inbox, revision, clock, packet,
    receive:p=>post("/invite",p), advance:ms=>now+=ms, verify:value=>verified=value};
}

test("first verified inbox subscription recovers each unrouted request once, with no grants or repeat on renewal", async t => {
  const f = await fixture(t);
  const ids = [await f.submit("one"), await f.submit("two")];
  assert.equal(f.callbacks.length, 0);
  f.advance(300000); // Past an ordinary delivery job's lifetime. Cards are still pending.
  const first = await f.subscribe();
  assert.ok(first.result?.id);
  assert.equal(f.callbacks.length, 2);
  assert.deepEqual(f.callbacks.map(e=>e.data.message).sort(), [...ids].sort());
  assert.equal(new Set(f.callbacks.map(e=>e.eventId)).size, 2);
  for (const event of f.callbacks) {
    assert.equal(event.name, "room.message");
    assert.equal(Date.parse(event.timestamp), f.clock());
    assert.deepEqual(event.data, {room:f.inbox, message:event.data.message});
  }
  // Renew before either claim. Deduplication must not rely on the Dot having run.
  assert.equal((await f.subscribe()).result.id, first.result.id);
  assert.equal(f.callbacks.length, 2);
  for (const {data} of f.callbacks) {
    assert.deepEqual(await f.tool("claim_invitation",data), {claimed:true});
    assert.deepEqual(await f.tool("claim_invitation",data), {claimed:false});
  }
  assert.equal((await f.subscribe()).result.id, first.result.id);
  assert.equal(f.callbacks.length, 2);
  const status = await f.tool("room_status");
  assert.deepEqual([status.allowed, status.links, status.rooms], [[],[],[]]);
  const current = await f.tool("invitation_requests");
  assert.equal(current.revision, f.revision);
  assert.equal(current.requests.length, 2);
  // A subsequent use of this same link still takes the ordinary immediate path.
  const next = await f.submit("three");
  assert.equal((await f.subscribe()).result.id, first.result.id);
  assert.equal(f.callbacks.length, 3);
  assert.deepEqual(f.callbacks[2].data, {room:f.inbox, message:next});
});

test("unauthorized, unverified or unrelated subscriptions cannot drain an invitation inbox", async t => {
  const f = await fixture(t);
  const request = await f.submit();
  assert.ok((await f.subscribe(f.inbox,"unrelated-owner")).error);
  f.verify(false);
  assert.equal((await f.subscribe()).error?.data?.reason, "challenge_failed");
  f.verify(true);
  assert.ok((await f.subscribe(f.inbox,undefined,"all")).error);
  const {room} = await f.tool("console_status");
  assert.ok((await f.subscribe(room)).result?.id);
  assert.equal(f.callbacks.length, 0);
  assert.equal((await f.tool("invitation_requests")).subscribed, false);
  assert.ok((await f.subscribe()).result?.id);
  assert.deepEqual(f.callbacks.map(e=>e.data), [{room:f.inbox, message:request}]);
});

test("concurrent registration delivers one pending single-use request without reopening its consumed URL", async t => {
  const f = await fixture(t, true);
  const request = await f.submit();
  assert.equal((await f.tool("invitation_requests")).active, false);
  const [first, retry] = await Promise.all([f.subscribe(), f.subscribe()]);
  assert.ok(first.result?.id);
  assert.equal(retry.result?.id, first.result.id);
  assert.deepEqual(f.callbacks.map(e=>e.data), [{room:f.inbox, message:request}]);
  assert.equal((await f.receive(await f.packet("two"))).status, 404);
  assert.equal((await f.tool("room_status")).subscriptions.length, 1);
});

for (const reason of ["invalid signature", "blocked origin", "declined", "reset", "revoked", "expired"]) {
  test("first inbox registration does not wake for a request with status "+reason, async t => {
    const f = await fixture(t);
    if (reason === "invalid signature") {
      const packet = await f.packet();
      packet.body += " ";
      assert.equal((await f.receive(packet)).status, 403);
    } else {
      if (reason === "blocked origin")
        await f.tool("allow_site",{site:"https://requester.one.chatgpt.site", allow:false});
      const request = await f.submit();
      if (reason === "declined") await f.tool("decline_invite",{request});
      if (reason === "reset") await f.tool("invite_create",{revision:f.revision, replace:true, singleUse:false});
      if (reason === "revoked") await f.tool("invite_revoke",{revision:f.revision});
      if (reason === "expired") f.advance(86400001);
    }
    assert.ok((await f.subscribe()).result?.id);
    assert.equal((await f.tool("invitation_requests")).requests.length, 0);
    assert.equal(f.callbacks.length, 0);
  });
}
