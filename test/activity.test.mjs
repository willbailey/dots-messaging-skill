import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID as uuid } from "node:crypto";
import { application } from "../dot-messaging/assets/site/src/worker.mjs";
import { database } from "../dot-messaging/assets/site/scripts/local-db.mjs";
import { storage, audit } from "../dot-messaging/assets/site/src/store.mjs";

const topic = '<img src=x onerror="bad()"> / Saturday plans';
const privateCanary = "SYNTHETIC_PRIVATE_CONTENT";
const query = {op:"activity"};

// Two independent local Workers. Only the signed protocol and a synthetic
// callback can leave either in-memory instance, both terminate in this test.
async function fixture(t) {
  const peers = new Map();
  let now = Date.now(), outbound = 0;
  async function send(url, body) {
    outbound++;
    if (url === "https://connectors.api.openai.com/webhook/mcp-events/synthetic") {
      const event = JSON.parse(body);
      return event.type === "verification" ? Response.json({challenge:event.challenge}) :
        new Response(null, {status:202});
    }
    assert.ok(peers.has(url));
    return peers.get(url).call(JSON.parse(body), null, "/room/v1", null);
  }
  async function setup(label, direct = true) {
    const owner = "synthetic-" + label;
    const site = "https://direct." + label + ".chatgpt.site";
    const env = {ROOM_ORIGIN:site, ROOM_SEAL:randomBytes(32).toString("base64"),
      ROOM_SETUP:"private-enroll", DB:database()};
    t.after(() => env.DB.sql.close());
    const app = application({directOnly:direct, clock:()=>now, send});
    function call(data = query, user = owner, path = "/api", source = site) {
      const headers = {"Content-Type":"application/json"};
      if (user) headers["oai-authenticated-user-id"] = user;
      if (source) headers.Origin = source;
      return app.fetch(new Request(site + path, {method:"POST", headers,
        body:JSON.stringify(data)}), env);
    }
    async function rpc(method, params) {
      const packet = {jsonrpc:"2.0",id:1,method,params};
      return (await call(packet, owner, "/mcp")).json();
    }
    async function tool(name, args) {
      const response = await rpc("tools/call",{name,arguments:args});
      assert.ok(response.result && !response.result.isError, JSON.stringify(response.error ??
        response.result.content[0].text));
      return JSON.parse(response.result.content[0].text);
    }
    const {fingerprint} = await tool("bind_owner",{origin:site});
    delete env.ROOM_SETUP;
    const db = storage(env, direct);
    async function view() {
      const before = (await db.read()).revision, calls = outbound;
      const res = await call();
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.equal(res.headers.get("access-control-allow-origin"), null);
      const data = await res.json();
      assert.equal(outbound, calls);
      assert.equal((await db.read()).revision, before);
      return data;
    }
    const worker = {site, owner, call, tool, fingerprint, rpc, db, view};
    peers.set(site + "/room/v1", worker);
    return worker;
  }
  const host = await setup("alder"), guest = await setup("birch");
  async function invite(durable = true) {
    await host.tool("allow_site",{site:guest.site,allow:true});
    await guest.tool("allow_site",{site:host.site,allow:true});
    const {room} = await host.tool("create_direct",{site:guest.site,
      fingerprint:guest.fingerprint,title:topic,
      ...(durable ? {scope:"negotiate",durable:true,steering:privateCanary} : {})});
    async function join() {
      const {link,peer} = await guest.tool("request_direct",{room,site:host.site,
        fingerprint:host.fingerprint});
      async function approve() {
        return guest.tool("connect_peer",{room:link,peer,site:host.site,
          fingerprint:host.fingerprint,title:topic,scope:"negotiate",steering:privateCanary});
      }
      return {link,peer,approve};
    }
    return {room,join};
  }
  return {host,guest,setup,invite,advance:ms=>now+=ms,clock:()=>now};
}

test("activity is a same-origin authenticated owner-only read without MCP or shared Room access", async t => {
  const {host,guest,setup,clock} = await fixture(t);
  const shell = await host.call({op:'session',view:'activity'});
  assert.deepEqual(await shell.json(),{owner:true,canEnroll:false});
  const first = await host.view();
  assert.deepEqual(first.channels, []);
  assert.deepEqual(first.events,[{at:clock(),channel:null,kind:"connection",label:"Site connected"}]);
  for (const [user,source,status] of [[null,host.site,401],[guest.owner,host.site,403],
    [host.owner,guest.site,403],[host.owner,null,403]]) {
    const response = await host.call({...query,owner:host.owner},user,"/api",source);
    assert.equal(response.status,status);
    assert.deepEqual(Object.keys(await response.json()),["error"]);
  }
  assert.equal((await host.call({...query,include:"messages"})).status,400);
  assert.equal((await host.rpc("tools/call",{name:"activity",arguments:{}})).error.code,-32602);
  const group = await setup("group",false);
  assert.equal((await group.call()).status,403);
  await host.db.change(s => { s.audit = []; });
  assert.deepEqual(await host.view(),{asOf:clock(),channels:[],events:[]});
});

test("a signed pair progresses from card to active to revoked with no body, secret, policy or ID leakage", async t => {
  const {host,guest,invite,clock,advance} = await fixture(t);
  const {room,join} = await invite();
  const card = (await host.view()).channels[0];
  assert.equal(card.status,"unverified");
  assert.equal(card.origin,null);
  const {link,peer,approve} = await join();
  for (const side of [host,guest]) {
    const pending = (await side.view()).channels[0];
    assert.equal(pending.status,"pending");
    assert.equal(pending.scope,null);
    const plain=await side.tool("room_status",{});
    assert.ok(!plain.support && ![...plain.rooms,...plain.links][0].peerSupport);
    const state=await side.tool("room_status",{includeSupport:true});
    const local=[...state.rooms,...state.links][0];
    assert.deepEqual(local.peerSupport.features,state.support.features);
    assert.equal(local.featureStatus.durable,"compatible");
  }
  const {channel} = await approve();
  const secret = "whsec_" + randomBytes(32).toString("base64");
  const registration = await host.rpc("events/subscribe",{name:"room.message",
    arguments:{room,mode:"mentions"},delivery:{mode:"webhook",secret,
      url:"https://connectors.api.openai.com/webhook/mcp-events/synthetic"}});
  assert.ok(registration.result.id);
  await host.tool("set_sharing",{room,channel,peer,fingerprint:guest.fingerprint,
    revision:"none",policy:privateCanary});
  advance(500);
  const {id} = await guest.tool("channel_message",{room:link,channel,turn:1,
    clientId:uuid(),text:privateCanary});
  for (const [side,other] of [[host,guest],[guest,host]]) {
    const data = await side.view();
    assert.equal(data.channels.length,1);
    const row = data.channels[0];
    assert.equal(row.status,"active");
    assert.equal(row.scope,"negotiate");
    assert.equal(row.durable,true);
    assert.equal(row.origin,other.site);
    assert.equal(row.topic,topic); // Plain untrusted text for textContent.
    assert.equal(row.expiresAt,null);
    assert.ok(data.events.some(e => e.label === "Connection activated" && e.channel === 0));
    const json = JSON.stringify(data);
    const {s} = await side.db.read();
    for (const sensitive of [privateCanary,room,peer,link,channel,id,s.key.priv,s.key.pub,
      s.owner,secret,registration.result.id,host.fingerprint,guest.fingerprint])
      assert.ok(!json.includes(sensitive));
    if (side === host) {
      assert.deepEqual(row.delivery,{at:clock(),outcome:"accepted"});
      assert.ok(data.events.some(e => e.kind === "delivery" && e.label === "Delivery accepted"));
      assert.equal(row.lastActivityAt,clock());
    }
  }
  assert.equal((await host.call(query,guest.owner)).status,403);
  await host.tool("revoke_peer",{room,peer,fingerprint:guest.fingerprint});
  for (const side of [host,guest]) {
    const data = await side.view();
    assert.deepEqual(data.channels[0],{status:"revoked",topic:null,origin:null,
      durable:false,scope:null,expiresAt:null,lastActivityAt:clock(),delivery:null});
    assert.ok(data.events.some(e => e.label === "Connection revoked"));
  }
});

test("audit is bounded, newest first, deduped by delivery job and safe on unknown or stale data",async t => {
  const {invite,host,clock,advance} = await fixture(t);
  const {room,join} = await invite();
  await (await join()).approve();
  advance(1000);
  await host.db.change(s=>{
    for (let i=0;i<60;i++) audit(s,"settings",room,privateCanary,clock()-100+i);
    const job = uuid();
    audit(s,"stopped/503",room,job,clock()-20);
    audit(s,"accepted/200",room,job,clock()-10);
    audit(s,"accepted/200",room,job,clock()-10);
    audit(s,"stopped/429",room,uuid(),clock());
    audit(s,"accepted/200",room,uuid(),clock()+1000);
    audit(s,"peer_connected",uuid(),privateCanary,clock());
    audit(s,"subscription_rejected/" + privateCanary, null,privateCanary,clock());
    audit(s,"__proto__",room,privateCanary,clock());
  });
  const data = await host.view();
  assert.equal(data.events.length,40);
  assert.deepEqual(data.events.slice(0,2).map(e=>e.label),["Delivery stopped","Delivery accepted"]);
  assert.equal(data.events.filter(e=>e.kind==="delivery").length,2);
  assert.equal(data.events[2].label,"Channel settings changed");
  assert.deepEqual(data.channels[0].delivery,{outcome:"stopped",at:clock()});
  assert.ok(!JSON.stringify(data).includes(privateCanary));
  await host.db.change(s => {s.rooms[0].members[0].pub = "changed";});
  const stale = (await host.view()).channels[0];
  assert.equal(stale.status,"unverified");
  assert.equal(stale.origin,null);
  assert.equal(stale.delivery,null);
});

test("finite grants remain distinct from a channel and expire without a write", async t => {
  const {host,guest,invite,advance,clock} = await fixture(t);
  const {room,join} = await invite(false);
  const {peer,link} = await join();
  await host.tool("authorize",{room,member:peer,fingerprint:guest.fingerprint,
    decision:"approve",days:1,scope:"post"});
  await guest.tool("authorize_link",{room:link,title:topic,fingerprint:host.fingerprint,
    decision:"approve",days:1,scope:"post"});
  for (const side of [host,guest]) {
    const grant = (await side.view()).channels[0];
    assert.equal(grant.status,"paused");
    assert.equal(grant.durable,false);
    assert.equal(grant.expiresAt,clock()+86_400_000);
  }
  advance(86_400_000);
  for (const side of [host,guest]) {
    const row = (await side.view()).channels[0];
    assert.equal(row.status,"expired");
    assert.equal(row.scope,null);
    assert.equal(row.delivery,null);
  }
  await host.tool("settings",{room,closed:true,locked:true,mode:"off"});
  assert.equal((await host.view()).channels[0].status,"closed");
});

test("an earlier generation or a second topic cannot supply this channel’s current delivery badge", async t => {
  const {host,guest,invite,clock,advance} = await fixture(t);
  const {room,join} = await invite();
  const {approve} = await join();
  await host.db.change(s => audit(s,"accepted/200",room,uuid(),clock()));
  advance(100);
  await approve();
  const other = await host.tool("create_direct",{site:guest.site,
    fingerprint:guest.fingerprint,title:"A separate topic",scope:"post",durable:true});
  const {link,peer} = await guest.tool("request_direct",{site:host.site,
    fingerprint:host.fingerprint,room:other.room});
  await guest.tool("connect_peer",{room:link,peer,site:host.site,fingerprint:host.fingerprint,
    title:"A separate topic",scope:"post"});
  advance(100);
  await host.db.change(s => audit(s,"stopped/410",other.room,uuid(),clock()));
  const {channels,events} = await host.view();
  assert.deepEqual(channels.map(c=>c.topic), [topic,"A separate topic"]);
  assert.equal(channels[0].delivery,null);
  assert.deepEqual(channels[1].delivery,{outcome:"stopped",at:clock()});
  assert.deepEqual(events.filter(e=>e.kind==="delivery").map(e=>e.channel),[1,0]);
});
