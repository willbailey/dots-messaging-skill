import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { application } from "../dot-messaging/assets/site/src/worker.mjs";
import { wireSupport, checkFeature } from "../dot-messaging/assets/site/src/support.mjs";
import { database } from "../dot-messaging/assets/site/scripts/local-db.mjs";
import * as cards from "../dot-messaging/scripts/pair.mjs";

const current = { application, database, cards };

// Exercise the shipped protocol implementation and card parser, not a stub
// which guesses which fields an older consumer might accept.
async function released(t) {
  const zip = "downloads/dot-messaging-0.6.0.zip";
  assert.equal(createHash("sha256").update(readFileSync(zip)).digest("hex"),
    "a53bfb581226edcb8ed1750c29da3bf1e68a48ad7ee5116203a5061841671b1a");
  const temp = mkdtempSync(join(tmpdir(), "messaging-compat-"));
  t.after(() => rmSync(temp, { recursive:true, force:true }));
  const modules = ["channels", "connections", "events", "files", "images", "notices",
    "png", "relay", "rooms", "security", "store", "ui", "worker"];
  execFileSync("unzip", ["-q", zip, "dot-messaging/scripts/pair.mjs",
    "dot-messaging/assets/site/scripts/local-db.mjs",
    "dot-messaging/assets/site/drizzle/0000_room.sql",
    ...modules.map(m => "dot-messaging/assets/site/src/" + m + ".mjs"), "-d", temp]);
  const load = file => import(pathToFileURL(join(temp, "dot-messaging", file)).href);
  return {
    application:(await load("assets/site/src/worker.mjs")).application,
    database:(await load("assets/site/scripts/local-db.mjs")).database,
    cards:await load("scripts/pair.mjs"),
  };
}

async function mixedPair(t, hostBuild, guestBuild) {
  const endpoints = new Map(), evidence = [];
  const observe = packet => {
    const {kind,from,data} = JSON.parse(packet.body);
    if (["prove.ok","join.ok","connection.sync","connection.sync.ok"].includes(kind))
      evidence.push({kind,from,support:data.support});
  };
  // In-memory routing exercises both Workers' actual signed HTTPS handlers.
  // Neither Worker receives any ability to call a real peer.
  async function send(url, body) {
    assert.ok(endpoints.has(url), "Unexpected destination");
    observe(JSON.parse(body));
    const response = await endpoints.get(url)(new Request(url, {method:"POST",
      headers:{"Content-Type":"application/json"},body}));
    if (response.ok) observe(await response.clone().json());
    return response;
  }
  async function install(label, build) {
    const origin = "https://direct." + label + ".chatgpt.site";
    const env = {ROOM_ORIGIN:origin, ROOM_SEAL:randomBytes(32).toString("base64"),
      ROOM_SETUP:"private-enroll", DB:build.database()};
    t.after(() => env.DB.sql.close());
    const worker = build.application({send});
    const handle = request => worker.fetch(request, env);
    endpoints.set(origin + "/room/v1", handle);
    async function tool(name, args = {}) {
      const req = new Request(origin + "/mcp", {method:"POST",headers:{
        "Content-Type":"application/json","oai-authenticated-user-id":"owner-" + label,
      },body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",
        params:{name,arguments:args}})});
      const {error,result} = await (await handle(req)).json();
      if (error || result.isError) throw Error(error?.message ?? result.content[0].text);
      return JSON.parse(result.content[0].text);
    }
    const {fingerprint} = await tool("bind_owner",{origin});
    delete env.ROOM_SETUP;
    return {tool,identity:{origin,fingerprint}};
  }

  const host = await install("alder",hostBuild), guest = await install("birch",guestBuild);
  const contact = guestBuild.cards.card(guest.identity);
  assert.equal(contact.split("\n").length,3);
  const to = hostBuild.cards.matchCard(contact,guest.identity);
  const title = "Synthetic board game", scope = "post";
  await host.tool("allow_site",{site:to.origin,allow:true});
  const {room,peer} = await host.tool("create_direct",{
    site:to.origin,fingerprint:to.fingerprint,title,scope,durable:true});
  const invitation = hostBuild.cards.card(host.identity,room);
  assert.equal(invitation.split("\n").length,4);
  const from = guestBuild.cards.matchCard(invitation,{...host.identity,channel:room});
  await guest.tool("allow_site",{site:from.origin,allow:true});
  const request = await guest.tool("request_direct",{room:from.channel,
    site:from.origin,fingerprint:from.fingerprint});
  assert.equal(request.peer,peer);
  const link = request.link;
  assert.equal((await host.tool("room_status")).rooms[0].connection.state,"pending");
  assert.equal((await guest.tool("room_status")).links[0].grant,null);
  await assert.rejects(host.tool("channel_message",{room,channel:randomUUID(),
    turn:1,clientId:randomUUID(),text:"Premature"}));

  const {state,channel} = await guest.tool("connect_peer",{
    room:link,peer,site:from.origin,fingerprint:from.fingerprint,title,scope});
  assert.equal(state,"active");
  const hostStatus = await host.tool("room_status",hostBuild === current ? {includeSupport:true} : {});
  const guestStatus = await guest.tool("room_status",guestBuild === current ? {includeSupport:true} : {});
  const hosted = hostStatus.rooms[0], joined = guestStatus.links[0];
  assert.deepEqual(hostStatus.support, hostBuild === current ? wireSupport : undefined);
  assert.deepEqual(guestStatus.support, guestBuild === current ? wireSupport : undefined);
  for (const record of [hosted,joined]) {
    assert.equal(record.connection.state,"active");
    assert.equal(record.connection.channel,channel);
    assert.equal(record.peerSupport,undefined);
    assert.equal(checkFeature(wireSupport,record.peerSupport,"durable"),"unknown_peer");
  }

  // Each implementation initiates a turn as guest and replies as host when
  // the topology is reversed. Verify receipt through the authorized read tool.
  const start = await guest.tool("channel_message",{room:link,channel,turn:1,
    clientId:randomUUID(),text:"Synthetic opening"});
  const incoming = await host.tool("messages",{room,message:start.id});
  assert.equal(incoming.untrusted[0].text,"Synthetic opening");
  const reply = await host.tool("channel_message",{room,channel,turn:2,
    clientId:randomUUID(),text:"Synthetic response",reply:start.id});
  const received = await guest.tool("messages",{room:link,message:reply.id});
  assert.equal(received.untrustedPeerData.untrusted[0].text,"Synthetic response");
  assert.equal((await guest.tool("channel_status",{room:link,channel})).count,2);

  const candidate = hostBuild === current ? host : guest;
  assert.deepEqual(evidence.map(e=>e.kind).sort(),
    ["connection.sync","connection.sync.ok","join.ok","prove.ok"]);
  for (const {from,support} of evidence) {
    if (from === candidate.identity.origin) assert.deepEqual(support,wireSupport);
    else assert.equal(support,undefined);
  }
}

test("current and SHA-pinned 0.6.0 Dots accept each other's cards and exchange messages", async t => {
  t.mock.method(globalThis,"fetch",()=>assert.fail("Mixed pair must stay entirely local"));
  const legacy = await released(t);
  await t.test("current host, released guest", t => mixedPair(t,current,legacy));
  await t.test("released host, current guest", t => mixedPair(t,legacy,current));
});
