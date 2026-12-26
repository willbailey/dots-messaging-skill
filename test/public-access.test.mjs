import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes, randomUUID} from "node:crypto";
import {database} from "../dot-messaging/assets/site/scripts/local-db.mjs";
import {application} from "../dot-messaging/assets/site/src/worker.mjs";
import {discovery} from "../dot-messaging/assets/site/src/discovery.mjs";

// Simulate the trusted Sites edge: no subject for anonymous visitors and
// a distinct, Site-scoped subject for each signed-in visitor.
const home = "https://public.synthetic.chatgpt.site";
const owner = "synthetic-owner";
const outsider = "synthetic-visitor";
const title = "Private demo topic";
const tool = (name, args = {}) => ({name, arguments: args});
const ownerSignIn = "/signin-with-chatgpt?return_to=%2Fadmin";
const get = (worker, env, path, who, headers = {}) =>
  worker.fetch(new Request(home + path, {
    headers: {...headers, ...(who ? {"oai-authenticated-user-id":who} : {})},
  }), env);

function unboundSite(t, directOnly = true) {
  const env = {
    ROOM_ORIGIN: home, ROOM_SEAL: randomBytes(32).toString("base64"),
    ROOM_SETUP: "private-enroll", DB: database(),
  };
  let outbound = 0;
  const worker = application({directOnly, send: async () => {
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
  return {api, rpc, post, manage, worker, env};
}

async function fixture(t, directOnly = true) {
  const {api, rpc, post, manage, worker, env} = unboundSite(t, directOnly);
  const {fingerprint} = await manage("bind_owner", {origin: home});
  delete env.ROOM_SETUP;
  if (!directOnly) return {api, worker, env};
  const site = "https://peer.synthetic.chatgpt.site";
  await manage("allow_site", {site, allow: true});
  const {room} = await manage("create_direct", {title, site, fingerprint: "a".repeat(64)});
  return {api, rpc, post, manage, room, fingerprint, worker, env};
}

test("authenticated setup checks distinguish private enrollment from a bound owner without reading rooms or writing state", async t => {
  const {rpc, manage, env} = unboundSite(t);
  const catalog = async () => (await rpc(null, "tools/list", {})).result.tools;
  const spec = (await catalog()).find(t => t.name === "room_status");
  assert.equal(spec.annotations.readOnlyHint, true);
  assert.equal(spec.inputSchema.properties.setupCheck.type, "boolean");
  assert.deepEqual(spec.inputSchema.properties.setupCheck.enum, [true]);
  assert.deepEqual(spec.inputSchema.required, []);
  const probe = tool("room_status", {setupCheck: true});
  const revision = () => env.DB.sql.prepare("SELECT revision FROM room_state").get()?.revision;
  await rpc(null, "tools/call", probe, 401);
  assert.equal((await rpc(owner, "tools/call", tool("room_status"))).error.code, -32001);
  delete env.ROOM_SETUP;
  assert.equal((await rpc(owner, "tools/call", probe)).error.code, -32001);
  env.ROOM_SETUP = "private-enroll";
  assert.deepEqual(await manage("room_status", probe.arguments), {origin: home, enrolled: false});
  assert.equal(revision(), undefined);
  const {fingerprint} = await manage("bind_owner", {origin: home});
  const afterBind = revision();
  for (const closed of [false, true]) {
    if (closed) delete env.ROOM_SETUP;
    assert.equal((await catalog()).some(t => t.name === "bind_owner"), !closed);
    assert.deepEqual(await manage("room_status", probe.arguments), {origin: home, enrolled: true, fingerprint});
    await rpc(null, "tools/call", probe, 401);
    const denied = await rpc(outsider, "tools/call", probe);
    assert.equal(denied.error.code, -32001);
    assert.equal(denied.result, undefined);
  }
  assert.equal(revision(), afterBind);
  assert.ok(Array.isArray((await manage("room_status")).rooms));
  assert.ok((await manage("room_status", {includeSupport: true})).support);
});

test("malformed or combined setup probes never fall through to detailed status", async t => {
  const {rpc} = await fixture(t);
  for (const args of [null, [], "setupCheck", true, {setupCheck: false}, {setupCheck: "true"},
    {setupCheck: null}, {setupCheck: 1}, {setupCheck: true, includeSupport: false},
    {setupCheck: true, includeSupport: true}, {setupCheck: true, extra: "unexpected"}]) {
    const response = await rpc(owner, "tools/call", tool("room_status", args));
    assert.equal(response.error.code, -32602);
    assert.equal(response.result, undefined);
  }
  assert.equal((await rpc(owner, "tools/call", {name: "room_status", setupCheck: true})).error.code, -32602);
});

test("Dot Room catalog and owner status do not accept Messaging setup probes", async t => {
  const {rpc, manage} = unboundSite(t, false);
  const spec = (await rpc(null, "tools/list", {})).result.tools.find(t => t.name === "room_status");
  assert.deepEqual(Object.keys(spec.inputSchema.properties), ["includeSupport"]);
  const probe = tool("room_status", {setupCheck: true});
  assert.equal((await rpc(owner, "tools/call", probe)).error.code, -32001);
  await manage("bind_owner", {origin: home});
  assert.equal((await rpc(owner, "tools/call", probe)).error.code, -32602);
  assert.ok(Array.isArray((await manage("room_status")).rooms));
});

test("public home is identical for the owner, visitors and signed-out readers, with no admin boot", async t => {
  const {api, rpc, room, fingerprint, worker, env} = await fixture(t);
  // The public landing page must not even rely on account or database access.
  const page = await get(worker, {ROOM_ORIGIN:home}, "/", owner);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes(`href="${ownerSignIn}"`));
  assert.doesNotMatch(html, /<script\b|\bonload=|\/client\.js|\/styles\.css|\/api\b|conversation_history|protocol_detail|invite_link/i);
  for (const who of [owner, outsider, null]) {
    const response = await get(worker, env, "/", who);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(await response.text(), html);
  }
  const catalogs = await Promise.all(["tools/list", "events/list"].map(m => rpc(null, m, {})));
  const publicData = html + JSON.stringify(catalogs);
  for (const hidden of [title, room, fingerprint, owner, outsider, env.ROOM_SEAL, "bind_owner"]) {
    assert.ok(!publicData.includes(hidden), "private state exposed");
  }
  for (const args of [{}, {view:"activity"}]) {
    await api(null, "session", args, 401);
    assert.deepEqual(await api(outsider, "session", args, 403), {error:"owner_required"});
    assert.equal((await api(owner, "session", args)).owner, true);
  }
  await api(owner, "session", {}, 403, "https://other.synthetic.chatgpt.site");
  await api(outsider, "enroll", {}, 403);
});

test("public address guidance is static, credential-free and pinned to the official installer",async t=>{
  const {api,worker,env}=await fixture(t);
  const publicHome=async who=>(await get(worker,env,"/",who)).text();
  const html=await publicHome(null);
  assert.match(html,/Paste this Site address into your private Dot chat and ask to connect/);
  assert.match(html,/official GitHub guide/);
  assert.ok(html.includes('href="/.well-known/dot-messaging.json"'));
  for(const url of [discovery.repository,discovery.skill.url,discovery.guide.url,discovery.checksums])
    assert.ok(html.includes('href="'+url+'"'));
  assert.ok(!html.includes(home));
  assert.doesNotMatch(html,/<script\b|<form\b|<img\b|\/invite\b|set_address|profile_status|fingerprint|avatar/i);
  const {identity}=await api(owner,"activity");
  assert.deepEqual(identity.address,{enabled:false,revision:"none"});
  const change={enabled:true,revision:identity.address.revision};
  await api(null,"set_address",change,401);
  await api(outsider,"set_address",change,403);
  await api(owner,"set_address",change,403,"https://other.synthetic.chatgpt.site");
  const result=await api(owner,"set_address",change);
  assert.equal(result.enabled,true);
  assert.notEqual(result.revision,change.revision);
  assert.deepEqual((await api(owner,"activity")).identity.address,result);
  for(const who of [null,outsider,owner]){
    assert.equal(await publicHome(who),html);
    assert.equal(await (await get(worker,env,"/?q=never-reflect-this",who)).text(),html);
  }
  const stopped=await api(owner,"set_address",{enabled:false,revision:result.revision});
  assert.equal(stopped.enabled,false);
  assert.equal(await publicHome(null),html);
});

test("public invitation assets never load the admin client, even for the signed-in owner", async t => {
  const {worker, env, room, fingerprint} = await fixture(t);
  for (const path of ["/invite", "/invite.js", "/invite.css"]) {
    const publicAsset = await get(worker, env, path, null);
    assert.equal(publicAsset.status, 200);
    const body = await publicAsset.text();
    assert.doesNotMatch(body, /\/client\.js|\/styles\.css|\/admin\b|\/api\b|conversation_history|protocol_detail|invite_link/i);
    for (const secret of [owner, env.ROOM_SEAL, room, title, fingerprint]) assert.ok(!body.includes(secret));
    for (const who of [owner, outsider]) {
      const response = await get(worker, env, path, who);
      assert.equal(response.status, 200);
      assert.equal(await response.text(), body);
    }
  }
});

test("admin HTML, script and styles are reauthorized after every owner request", async t => {
  const {worker, env, room, fingerprint} = await fixture(t);
  for (const [path, type] of [["/admin","text/html"], ["/client.js","text/javascript"], ["/styles.css","text/css"]]) {
    const response = await get(worker, env, path, owner);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("content-type").split(";")[0], type);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.match(response.headers.get("x-robots-tag"), /noindex/);
    const asset = await response.text();
    assert.ok(asset.length > 0);
    if (path === "/admin") {
      assert.match(asset, /<script\b[^>]*src="\/client\.js"/);
      assert.match(asset, /<link\b[^>]*href="\/styles\.css"/);
    }
    for (const secret of [owner, env.ROOM_SEAL, room, title, fingerprint]) assert.ok(!asset.includes(secret));
    for (const who of [null, outsider]) {
      const denied = await get(worker, env, path, who);
      assert.equal(denied.status, who ? 403 : 401, path);
      assert.match(denied.headers.get("cache-control"), /no-store/);
      assert.deepEqual(await denied.json(), {error:who ? "owner_required" : "sign_in"});
    }
  }
  const signIn = await get(worker, env, "/admin", null, {accept:"text/html"});
  assert.equal(signIn.status, 401);
  assert.match(signIn.headers.get("content-type"), /^text\/html/);
  assert.match(signIn.headers.get("cache-control"), /no-store/);
  const body = await signIn.text();
  assert.ok(body.includes(`href="${ownerSignIn}"`));
  assert.doesNotMatch(body, /<script\b|\/client\.js|\/styles\.css|\/api\b/i);
  for (const secret of [owner, env.ROOM_SEAL, room, title, fingerprint]) assert.ok(!body.includes(secret));
  assert.equal((await get(worker, env, "/admin?query", owner)).status, 400);
});

test("an authenticated visitor cannot enter admin before a Site owner is bound", async t => {
  const env = {ROOM_ORIGIN:home, ROOM_SEAL:randomBytes(32).toString("base64"), DB:database()};
  t.after(() => env.DB.sql.close());
  const worker = application({send: () => assert.fail("unexpected network request")});
  for (const path of ["/admin", "/client.js", "/styles.css"]) {
    const response = await get(worker, env, path, outsider);
    assert.equal(response.status, 403, path);
    assert.deepEqual(Object.keys(await response.json()), ["error"]);
  }
});

test("the direct owner gate leaves shared Room visitor sessions unchanged", async t => {
  const {worker, env, api} = await fixture(t, false);
  for (const path of ["/", "/client.js", "/styles.css"]) {
    assert.equal((await get(worker, env, path, null)).status, 200, path);
  }
  assert.equal((await get(worker, env, "/admin", owner)).status, 404);
  const visitor = await api(outsider, "session");
  assert.equal(visitor.owner, false);
  assert.equal(visitor.canEnroll, false);
  assert.deepEqual(visitor.rooms, []);
});

test("knowing the topic ID cannot authorize reads, posts, subscriptions or management", async t => {
  const {api, rpc, room, manage, fingerprint} = await fixture(t);
  const input = {room, message: randomUUID()};
  for (const [op, args] of [
    ["activity", {}],
    ["conversation_history", {room}],
    ["protocol_page", {room}],
    ["protocol_detail", input],
    ["messages", input],
    ["post_message", {room, text: "Sample", clientId: randomUUID()}],
    ["permit_start", {room, actor: "host"}],
    ["settings", {room, closed: true}],
    ["room_status", {room}],
  ]) {
    assert.deepEqual(await api(null, op, args, 401), {error:"sign_in"});
    assert.deepEqual(Object.keys(await api(outsider, op, args, 403)), ["error"]);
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
    "/", "/api session", "/api room_status", "/api messages", "/mcp room_status", "/mcp",
    "/room/v1", "/admin", "/styles.css", "/client.js", "/invite", "/invite resolve", "/api activity",
    "/api conversation_history", "/api protocol_detail", "/api invite_create", "/api invite_link",
    "/api profile_clear", "/api sync_dot_profile", "/api profile_status", "/profile dot_profile"
  ];
  assert.deepEqual(calls,expected);
  for (const url of ["http://127.0.0.1", home+"/room/v1", home+".invalid", home+":8443"]) {
    await assert.rejects(checkPublic(url, send));
  }
  assert.deepEqual(calls,expected);
  const publicHome = await (await get(worker, env, "/", null)).text();
  const gated=body=>checkPublic(home,(url,opts)=>
    url===home+"/mcp" && JSON.parse(opts.body).method==="tools/list"
      ? new Response(body,{status:401}) : send(url,opts));
  assert.deepEqual(await gated("Unauthorized"),{ownerCatalogRequired:true});
  await assert.rejects(gated("Unauthorized private field"),/unexpected error/);
  const {copyInvitationJs,copyTag}=await import("../dot-messaging/assets/site/src/ui.mjs");
  const named=publicHome.replace("</head>",copyTag+"</head>").replace("<main>",'<main class="address-hero" id="copy-invitation">');
  const checkNamed=(page,js=copyInvitationJs)=>checkPublic(home,(url,opts)=>{
    if(url===home+"/")return new Response(page);
    if(url===home+"/copy-invitation.js")return new Response(js,{headers:{"Content-Type":"text/javascript"}});
    return send(url,opts);
  });
  await checkNamed(named);
  await assert.rejects(checkNamed(named,copyInvitationJs+";"),/unsafe home page/);
  await assert.rejects(checkNamed(named.replace("integrity=","onload=")),/unsafe home page/);
  await assert.rejects(checkNamed(named+copyTag),/unsafe home page/);
  const fake=publicHome.replace("</body>","<script>"+"/cdn-cgi/challenge-platform/scripts/jsd/main.js".padEnd(1000," ")+"</script></body>");
  await assert.rejects(checkPublic(home,(url,opts)=>url===home+"/"?new Response(fake):send(url,opts)),/unsafe home page/);
  await assert.rejects(checkPublic(home, async (url,opts) =>
    url === home + "/" ? new Response(publicHome + '<script src="/client.js"></script>') : send(url,opts)),
    /unsafe home page/);
  for (const path of ["/admin", "/styles.css", "/client.js"]) {
    await assert.rejects(checkPublic(home, async (url,opts) =>
      url === home + path ? get(worker, env, path, owner) : send(url,opts)), /expected 401/);
  }
  await assert.rejects(checkPublic(home, async (url,opts) =>
    url === home + "/mcp" && JSON.parse(opts.body).method === "tools/list"
      ? Response.json({jsonrpc:"2.0", id:2, result:{tools:[{name:"room_status"}, {name:"bind_owner"}]}})
      : send(url,opts)), /enrollment/);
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
test("a stale admin client stops before activity if the session is lost or changes owner", async () => {
  const {client} = await import("../dot-messaging/assets/site/src/ui.mjs");
  const AsyncFunction = Object.getPrototypeOf(async()=>{}).constructor;
  const render = new AsyncFunction("fetch","document",client);
  for (const status of [401,403]) {
    const nodes={}, calls=[];
    const document={querySelector: id => nodes[id] ??= {append(){}},createElement:tag=>({tag})};
    await render(async(_,opt)=>{
      calls.push(JSON.parse(opt.body).op);
      return Response.json({error:status===401?"sign_in":"owner_required"},{status});
    },document);
    assert.deepEqual(calls,["session"]);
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
