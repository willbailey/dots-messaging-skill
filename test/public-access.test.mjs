import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes, randomUUID} from "node:crypto";
import {database} from "../dot-messaging/assets/site/scripts/local-db.mjs";
import {application} from "../dot-messaging/assets/site/src/worker.mjs";

// Simulate the trusted Sites edge: no subject for anonymous visitors and
// a distinct, Site-scoped subject for each signed-in visitor.
const home = "https://public.synthetic.chatgpt.site";
const owner = "synthetic-owner";
const outsider = "synthetic-visitor";
const title = "Private demo topic";
const tool = (name, args = {}) => ({name, arguments: args});

async function fixture(t) {
  const env = {
    ROOM_ORIGIN: home, ROOM_SEAL: randomBytes(32).toString("base64"),
    ROOM_SETUP: "private-enroll", DB: database(),
  };
  let outbound = 0;
  const worker = application({send: async () => {
    outbound++;
    throw Error("No network allowed");
  }});
  t.after(() => {
    env.DB.sql.close();
    assert.equal(outbound, 0);
  });
  const post = async (path, who, input, status, origin) => {
    const headers = {"content-type": "application/json"};
    if (who) headers["oai-authenticated-user-id"] = who;
    if (origin) headers.origin = origin;
    const res = await worker.fetch(new Request(home + path, {
      method: "POST", headers, body: JSON.stringify(input),
    }), env);
    assert.equal(res.status, status, path + " " + (input.op ?? input.method ?? ""));
    return res.json();
  };
  const api = (who, op, args = {}, status = 200, origin = home) =>
    post("/api", who, {op, ...args}, status, origin);
  const rpc = (who, method, params, status = 200) =>
    post("/mcp", who, {jsonrpc: "2.0", id: 1, method, params}, status);
  const manage = async (name, args) => {
    const {result} = await rpc(owner, "tools/call", tool(name, args));
    assert.ok(result && !result.isError);
    return JSON.parse(result.content[0].text);
  };
  const {fingerprint} = await manage("bind_owner", {origin: home});
  delete env.ROOM_SETUP;
  const site = "https://peer.synthetic.chatgpt.site";
  await manage("allow_site", {site, allow: true});
  const {room} = await manage("create_direct", {title, site, fingerprint: "a".repeat(64)});
  return {api, rpc, post, manage, room, fingerprint, worker, env};
}

test("public UI and discovery expose no private state after enrollment", async t => {
  const {api, rpc, room, fingerprint, worker, env} = await fixture(t);
  const page = await worker.fetch(new Request(home + "/"), env);
  assert.equal(page.status, 200);
  const catalogs = await Promise.all(["tools/list", "events/list"].map(m => rpc(null, m, {})));
  const publicData = (await page.text()) + JSON.stringify(catalogs);
  for (const hidden of [title, room, fingerprint, env.ROOM_SEAL, "bind_owner"]) {
    assert.ok(!publicData.includes(hidden), "private state exposed");
  }
  await api(null, "session", {}, 401);
  await api(owner, "session", {}, 403, "https://other.synthetic.chatgpt.site");
  const visitor = await api(outsider, "session");
  assert.equal(visitor.owner, false);
  assert.equal(visitor.canEnroll, false);
  assert.deepEqual(visitor.rooms, []);
  await api(outsider, "enroll", {}, 403);
  assert.equal((await api(owner, "session")).owner, true);
});

test("knowing the topic ID cannot authorize reads, posts, subscriptions or management", async t => {
  const {api, rpc, room, manage, fingerprint} = await fixture(t);
  const input = {room, message: randomUUID()};
  for (const [op, args] of [
    ["messages", input],
    ["post_message", {room, text: "Sample", clientId: randomUUID()}],
    ["permit_start", {room, actor: "host"}],
    ["settings", {room, closed: true}],
    ["room_status", {room}],
  ]) {
    await api(null, op, args, 401);
    await api(outsider, op, args, 403);
  }
  for (const [method, params] of [
    ["tools/call", tool("room_status")],
    ["tools/call", tool("messages", input)],
    ["tools/call", tool("bind_owner", {origin: home})],
    ["tools/call", tool("settings", {room, closed: true})],
    ["events/subscribe", {name: "room.message", arguments: {room, mode: "mentions"}}],
    ["events/unsubscribe", {id: randomUUID()}],
  ]) {
    await rpc(null, method, params, 401);
    const response = await rpc(outsider, method, params);
    assert.equal(response.error.code, -32001);
    assert.equal(response.result, undefined);
  }
  const status = await manage("room_status");
  assert.equal(status.fingerprint, fingerprint);
  assert.equal(status.rooms[0].closed, false);
  assert.deepEqual(status.subscriptions, []);
});

test("the relay rejects unsigned packets even with the owner's browser identity", async t => {
  const {post, room, manage} = await fixture(t);
  for (const who of [null, outsider, owner]) {
    const result = await post("/room/v1", who, {kind: "join", data: {room}}, 403);
    assert.equal(result.error, "invalid_proof");
  }
  const status = await manage("room_status");
  assert.deepEqual(status.rooms[0].members, []);
  assert.deepEqual(status.links, []);
});


import {checkPublic} from "../dot-messaging/scripts/check-public.mjs";
import {readFileSync} from "node:fs";

test("readiness verifies only local public entry points without credentials", async t => {
  const {worker, env} = await fixture(t);
  const calls = [];
  const send = async (url, options) => {
    const req = new Request(url, options);
    assert.equal(req.credentials, "omit");
    assert.equal(req.redirect, "error");
    assert.equal(new URL(req.url).origin, home);
    assert.ok(!req.headers.has("authorization") && !req.headers.has("cookie"));
    const payload=options.body ? JSON.parse(options.body) : {};
    const operation=payload.op ?? payload.params?.name;
    calls.push(new URL(url).pathname+(operation?" "+operation:""));
    return worker.fetch(req, env);
  };
  await checkPublic(home, send);
  const expected=[
    "/", "/api session", "/api room_status", "/api messages", "/mcp room_status",
    "/room/v1", "/client.js", "/invite", "/invite resolve", "/api activity",
    "/api conversation_history", "/api protocol_detail", "/api invite_create", "/api invite_link",
    "/api profile_clear", "/api sync_dot_profile", "/api profile_status", "/profile dot_profile"
  ];
  assert.deepEqual(calls,expected);
  for (const url of ["http://127.0.0.1", home+"/room/v1", home+".invalid", home+":8443"]) {
    await assert.rejects(checkPublic(url, send));
  }
  assert.deepEqual(calls,expected);
  for(const operation of ["profile_status","sync_dot_profile","profile_clear"]) {
    await assert.rejects(checkPublic(home,async (url,opts) =>
      url.endsWith("/api") && JSON.parse(opts.body).op===operation
        ? Response.json({error:"sign_in",name:"Synthetic"},{status:401})
        : send(url,opts)),/Unexpected response/);
  }
  await assert.rejects(checkPublic(home, async () => Response.redirect(home+"/login")));
  await assert.rejects(checkPublic(home, async () => Response.json({private:"demo"})));
  await assert.rejects(checkPublic(home, async (url,opts) => url.endsWith("/room/v1") ?
    Response.json({error:"access_denied"},{status:403}) : send(url,opts)));
});

test("public access follows private binding and an explicit audience decision", () => {
  const guide=readFileSync("dot-messaging/references/provision.md","utf8");
  const primary=readFileSync("dot-messaging/SKILL.md","utf8");
  assert.ok(guide.includes("update_site_access") && guide.includes('access_mode:"public"'));
  assert.ok(guide.indexOf("remove only that setting") < guide.indexOf("update_site_access"));
  assert.ok(guide.includes("check-public.mjs") && guide.includes("invalid_proof"));
  assert.ok(primary.includes("public hosting") && primary.includes("explicit owner approval"));
});
test("public direct UI offers sign-in and never loads owner data for a visitor", async () => {
  const {client} = await import("../dot-messaging/assets/site/src/ui.mjs");
  const AsyncFunction = Object.getPrototypeOf(async()=>{}).constructor;
  const render = new AsyncFunction("fetch","document",client);
  for (const session of [null,{owner:false,canEnroll:false}]) {
    const nodes={}, links=[], calls=[];
    const document={querySelector: id => nodes[id] ??= {append: item => links.push(item)},createElement:tag=>({tag})};
    await render(async(_,opt)=>{
      calls.push(JSON.parse(opt.body).op);
      return session ? Response.json(session) : Response.json({error:"sign_in"},{status:401});
    },document);
    assert.deepEqual(calls,["session"]);
    if (session) assert.equal(nodes.h1.textContent,"Owner access only");
    else {
      assert.equal(links[0].target,"_top");
      assert.equal(links[0].href,"/signin-with-chatgpt?return_to=%2F");
    }
  }
});

test("access panels are exact-connection, same-origin and owner only",async t=>{
  const {api,manage,fingerprint,room,env}=await fixture(t);
  const otherPin="b".repeat(64);
  const second=await manage("create_direct",{title,site:"https://peer.synthetic.chatgpt.site",fingerprint:otherPin});
  const {channels}=await api(owner,"activity");
  assert.equal(channels.length,2);
  assert.notEqual(channels[0].accessSelector,channels[1].accessSelector);
  assert.deepEqual(await api(owner,"site_identity"),{origin:home,fingerprint});
  await api(owner,"site_identity",{other:true},400);
  for(const [op,args] of [["access_detail",{selector:channels[0].accessSelector}],["site_identity",{}]]){
    await api(null,op,args,401);
    await api(outsider,op,args,403);
    await api(owner,op,args,403,"https://other.synthetic.chatgpt.site");
  }
  await api(owner,"access_detail",{selector:"d".repeat(64)},404);
  await api(owner,"access_detail",{selector:channels[0].accessSelector,room:second.room},400);
  const results=[];
  for(const channel of channels){
    assert.match(channel.accessSelector,/^[a-f0-9]{64}$/);
    const data=await api(owner,"access_detail",{selector:channel.accessSelector});
    assert.deepEqual(Object.keys(data).sort(),["host","row","subscribed"]);
    assert.equal(data.host,true);
    assert.equal(data.subscribed,false);
    assert.doesNotMatch(JSON.stringify(data),/messages|ticket|compatibility|allowed|audit|principal/);
    for(const hidden of [env.ROOM_SEAL,owner,fingerprint,data.row.id===room?second.room:room])
      assert.ok(!JSON.stringify(data).includes(hidden));
    results.push([data.row.id,data.row.direct.fingerprint]);
  }
  assert.deepEqual(results.sort(),[[room,"a".repeat(64)],[second.room,otherPin]].sort());
});

test("six same-title rows preserve pin and selector across one owner revocation", async t=>{
  const {api,manage}=await fixture(t);
  const pending=[];
  for(let i=1;i<=5;i++){
    const site="https://peer"+i+".synthetic.chatgpt.site",fingerprint=String(i).repeat(64);
    await manage("allow_site",{site,allow:true});
    const request=await manage("create_direct",{title,site,fingerprint,scope:"post",durable:true});
    pending.push({...request,fingerprint});
  }
  const rows=async()=>{
    const {channels}=await api(owner,"activity");
    assert.equal(new Set(channels.map(c=>c.accessSelector)).size,6);
    return Promise.all(channels.map(async c=>(await api(owner,"access_detail",{selector:c.accessSelector})).row));
  };
  const before=await rows();
  const target=pending[3];
  const row=before.find(x=>x.id===target.room);
  assert.equal(row.title,title);
  assert.equal(row.invitation.peer,target.peer);
  assert.equal(row.direct.fingerprint,target.fingerprint);
  await api(owner,"revoke_peer",{...target,peer:pending[0].peer},403);
  assert.deepEqual(await rows(),before);
  await api(owner,"revoke_peer",{room:row.id,peer:row.invitation.peer,fingerprint:row.direct.fingerprint});
  const after=await rows();
  const others=arr=>arr.filter(x=>x.id!==target.room);
  assert.deepEqual(others(after),others(before));
  assert.equal(after.find(x=>x.id===target.room).connection.state,"revoked");
});
