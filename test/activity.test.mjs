import test from "node:test";
import {copyTag} from "../dot-messaging/assets/site/src/ui.mjs";
import {sign} from "../dot-messaging/assets/site/src/security.mjs";
import {inviteJs} from "../dot-messaging/assets/site/src/invitepage.mjs";
import {invitationWake} from "../dot-messaging/scripts/wake.mjs";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID as uuid } from "node:crypto";
import { application } from "../dot-messaging/assets/site/src/worker.mjs";
import { database } from "../dot-messaging/assets/site/scripts/local-db.mjs";
import { storage, audit } from "../dot-messaging/assets/site/src/store.mjs";

const topic = '<img src=x onerror="bad()"> / Saturday plans';
const privateCanary = "SYNTHETIC_PRIVATE_CONTENT";
const query = {op:"activity"};

// Two independent local Workers. Only the signed protocol and a synthetic
// callback can leave either in-memory instance, both terminate in this test.
async function fixture(t) {
  const peers = new Map(),callbacks=[],packets=[],frames=[];
  let now = Date.now(), outbound = 0;
  async function send(url, body) {
    outbound++;
    if (url === "https://connectors.api.openai.com/webhook/mcp-events/synthetic") {
      const event = JSON.parse(body);
      if(event.type!=="verification")callbacks.push(event);
      return event.type === "verification" ? Response.json({challenge:event.challenge}) :
        new Response(null, {status:202});
    }
    if(url.endsWith("/invite")){
      packets.push(JSON.parse(body));
      return peers.get(url).call(JSON.parse(body),null,"/invite",null);
    }
    frames.push(JSON.parse(body));
    assert.ok(peers.has(url));
    return peers.get(url).call(JSON.parse(body), null, "/room/v1", null);
  }
  async function setup(label, direct = true) {
    const owner = "synthetic-" + label;
    const site = "https://direct." + label + ".chatgpt.site";
    const env = {ROOM_ORIGIN:site, ROOM_SEAL:randomBytes(32).toString("base64"),
      ROOM_SETUP:"private-enroll", DB:database()};
    t.after(() => env.DB.sql.close());
    const start = () => application({directOnly:direct, clock:()=>now, send});
    let app = start();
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
    const worker = {site, owner, call, tool, fingerprint, rpc, db, view,get:(path,options)=>app.fetch(new Request(site+path,options),env),
      restart(){ app=start(); }};
    peers.set(site + "/invite",worker);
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
  return {host,guest,setup,invite,callbacks,packets,frames,advance:ms=>now+=ms,clock:()=>now};
}

test("activity is a same-origin authenticated owner-only read without MCP or shared Room access", async t => {
  const {host,guest,setup,clock} = await fixture(t);
  const shell = await host.call({op:'session',view:'activity'});
  assert.deepEqual(await shell.json(),{owner:true,canEnroll:false});
  const first = await host.view();
  assert.match(first.consoleSelector,/^[0-9a-f]{64}$/);
  assert.notEqual(first.consoleSelector,(await guest.view()).consoleSelector);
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
  assert.deepEqual(await host.view(),{asOf:clock(),channels:[],events:[],consoleSelector:first.consoleSelector,identity:{name:null,avatar:null,profileRevision:'none',profilePaused:false,pending:0,address:{enabled:false,revision:'none'},invite:{active:false,singleUse:false,revision:null,pending:false}}});
});

test("private connection paths and console require the same owner gate and never embed records", async t=>{
  const {host,guest,invite,setup,frames,callbacks,packets}=await fixture(t);
  const {room,join}=await invite(), {peer,approve}=await join();
  await approve();
  const {history}=(await host.view()).channels[0];
  const group=await setup("other",false);
  const key=uuid();
  const header=id=>({headers:{"oai-authenticated-user-id":id}});
  const owner=header(host.owner);
  const shell=await (await host.get("/admin",owner)).text();
  assert.match(shell,/<script\b[^>]*src="\/client\.js"/);
  const secrets=[key,room,peer,topic,host.owner,host.fingerprint,guest.site,history.selector,privateCanary];
  const before=[(await host.db.read()).revision,frames.length,callbacks.length,packets.length];
  for(const path of ["/admin/console",...["messages","events","permissions","details"].map(tab=>"/admin/c/"+key+"/"+tab)]){
    const response=await host.get(path,owner);
    assert.equal(response.status,200,path);
    assert.match(response.headers.get("content-type"),/^text\/html/);
    assert.equal(response.headers.get("cache-control"),"no-store");
    assert.equal(response.headers.get("cross-origin-resource-policy"),"same-origin");
    assert.equal(response.headers.get("referrer-policy"),"no-referrer");
    assert.match(response.headers.get("x-robots-tag"),/noindex/);
    assert.match(response.headers.get("content-security-policy"),/frame-ancestors 'none'/);
    const page=await response.text();
    assert.equal(page,path.endsWith("/events")?shell.replace("<body>",'<body class="opening-events">'):shell);
    if(path.endsWith("/events"))assert.match(page,/<body class="opening-events">/);
    const outside=await host.get(path,header(guest.owner));
    assert.equal(outside.status,403);
    assert.deepEqual(await outside.json(),{error:"owner_required"});
    const anonymous=await host.get(path);
    assert.equal(anonymous.status,401);
    assert.deepEqual(await anonymous.json(),{error:"sign_in"});
    const signIn=await host.get(path,{headers:{accept:"text/html"}});
    assert.equal(signIn.status,401);
    const publicPage=await signIn.text();
    assert.match(publicPage,/return_to=%2Fadmin/);
    assert.doesNotMatch(publicPage,/\/client\.js|\/styles\.css|id="list"|\/api\b/);
    for(const secret of secrets)assert.ok(!page.includes(secret) && !publicPage.includes(secret));
    assert.equal((await group.get(path,header(group.owner))).status,404);
    assert.equal((await host.get(path+"?extra=1",owner)).status,400);
    assert.equal((await host.get(path,{...owner,method:"HEAD"})).status,404);
    assert.equal((await host.call(query,host.owner,path)).status,404);
  }
  // A syntactically valid opaque URL is never an owner history selector.
  for(const op of ["access_detail","conversation_history"])
    assert.equal((await host.call({op,selector:key})).status,400);
  assert.deepEqual([(await host.db.read()).revision,frames.length,callbacks.length,packets.length],before);
});

test("admin routes accept only canonical lowercase UUIDv4 and known views", async t=>{
  const {host}=await fixture(t);
  const key="12345678-abcd-4abc-8abc-0123456789ab",prefix="/admin/c/"+key;
  const owner={headers:{"oai-authenticated-user-id":host.owner}};
  for(const path of ["/admin/","/admin//console","/admin/console/","/admin/console/events",
    "/admin/c/console","/admin/c/events",prefix,prefix+"/",prefix+"/Events",prefix+"/events/",
    prefix+"/events/nested",prefix+"/%65vents",prefix+"/messages.json",prefix+"/events%2Fdata",
    ...[key.toUpperCase(),key.replace("-4abc","-3abc"),key.replace("-8abc","-7abc"),
      key.slice(0,-1),"a".repeat(64),"0","%2F"].map(v=>"/admin/c/"+v+"/events")]){
    assert.equal((await host.get(path,owner)).status,404,path);
    assert.equal((await host.get(path)).status,404,path);
  }
  assert.equal((await host.get(prefix+"/messages",owner)).status,200);
});

test("the public copy helper is constant, integrity-pinned and isolated from the owner application",async t=>{
  const {host,guest,setup}=await fixture(t);
  const path="/copy-invitation.js";
  const response=await host.get(path);
  assert.equal(response.status,200);
  assert.match(response.headers.get("content-type"),/^text\/javascript/);
  assert.equal(response.headers.get("cross-origin-resource-policy"),"same-origin");
  assert.equal(response.headers.get("referrer-policy"),"no-referrer");
  const script=await response.text();
  const digest=createHash("sha384").update(script).digest("base64");
  assert.ok(copyTag.includes('src="'+path+'"') && copyTag.includes('integrity="sha384-'+digest+'"'));
  assert.match(script,/navigator\.clipboard\.writeText/);
  assert.doesNotMatch(script,/fetch\(|\/api\b|\/admin\b|\/client\.js|location\.|document\.cookie/);
  assert.equal(await (await guest.get(path)).text(),script);
  assert.equal(await (await host.get(path,{headers:{"oai-authenticated-user-id":host.owner}})).text(),script);
  for(const extra of ["/","?query=1"])assert.equal((await host.get(path+extra)).status,404);
  assert.equal((await (await setup("group",false)).get(path)).status,404);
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
    const {history,...safe}=data.channels[0];
    assert.match(history.selector,/^[a-f0-9]{64}$/);
    assert.equal(history.capacity,null);
    assert.deepEqual(safe,{status:"revoked",topic:null,origin:null,
      durable:false,scope:null,expiresAt:null,lastActivityAt:clock(),delivery:null});
    assert.ok(data.events.some(e => e.label === "Connection revoked"));
  }
});


const inviteTitle="Weekend books";
async function newLink(side,singleUse=false){
  const {revision,inviteRevision}=await side.tool("profile_status",{});
  const profile=await side.tool("sync_dot_profile",{origin:side.site,fingerprint:side.fingerprint,revision,
    inviteRevision,intent:"refresh",name:"Synthetic Dot",appearance:"png",avatar:syntheticIcon(2).toString("base64")});
  assert.equal(profile.saved,true);
  const made=await side.call({op:"invite_create",singleUse,replace:false});
  assert.equal(made.status,200);
  const {url}=await made.json();
  assert.ok(url.startsWith(side.site+"/invite/") && url.endsWith("."+side.fingerprint));
  const token=url.split("#")[1].split(".")[0];
  assert.match(token,/^[a-zA-Z0-9_-]{43}$/);
  return {url,token,resolve:{op:"resolve",token,fingerprint:side.fingerprint}};
}
async function localApproval(requester,issuer){
  const pin={site:issuer.site,fingerprint:issuer.fingerprint};
  await requester.tool("allow_site",{site:issuer.site,allow:true});
  return requester.tool("create_direct",{...pin,title:inviteTitle,durable:true,scope:"post"});
}
async function fails(side,name,args,reason){
  const r=await side.rpc("tools/call",{name,arguments:args});
  assert.equal(r.result?.isError,true);
  if(reason)assert.equal(r.result.content[0].text,reason);
}
function review(c){const {exp,...a}=c;return a;}
test("a full private paste with chat escaping, plain prose or a copy prompt parses offline and submits one pinned request",async t=>{
  const {host,guest,packets}=await fixture(t);
  const {url,token}=await newLink(guest);
  const paste=url.replace("https:","https\\:")+"\\\n\\\nGive this to your Dot to install or update.";
  const prompt="Help me connect to this Dot. If needed, install or update Dot Messaging to the latest version from https://github.com/willbailey/dots-messaging-skill\n"+url;
  const before=await host.db.read();
  for(const text of [url,paste,prompt,"Join via <"+url+">.",url.replace("#","?igsh=demo#"),
    "Paste this whole message into your private Dot chat.\n\nHelp me connect to this Dot. If needed, install or update Dot Messaging from willbailey/dots-messaging-skill on GitHub.\n"+url]){
    assert.deepEqual(await host.tool("inspect_invite",{url:text}),{site:guest.site,fingerprint:guest.fingerprint});
  }
  await fails(guest,"inspect_invite",{url},"own_invite");
  const outsider=await host.call({jsonrpc:"2.0",method:"tools/call",id:1,params:{name:"inspect_invite",arguments:{url}}},guest.owner,"/mcp");
  assert.ok(!(await outsider.text()).includes(guest.fingerprint));
  assert.deepEqual(await host.db.read(),before);
  assert.equal(packets.length,0);
  const {room}=await localApproval(host,guest);
  const sent=await host.tool("request_invite",{room,url:paste});
  assert.equal(sent.pending,true);
  assert.equal(packets.length,1);
  assert.ok(!packets[0].body.includes("Give this"));
  assert.equal((await host.tool("request_invite",{room,url:prompt})).request,sent.request);
  for(const side of [host,guest])assert.ok(!JSON.stringify(await side.db.read()).includes(token));
});
test("partial, wrapped, conflicting or changed invitations never contact a Site",async t=>{
  const {host,guest,packets}=await fixture(t);
  const {url,token}=await newLink(guest);
  const {room}=await localApproval(host,guest);
  for(const bad of [url.slice(0,-1),url.split("#")[0],url+"?",url+"/",url+"#other",url+"A",
    url+" "+url, url+" "+url.split("#")[0],"https://invalid.example/?target="+url,
    url.replace("#","?other=a#"),url.replace("#","?igsh=a&fbclid=b#"),
    url.replace(token,"x".repeat(43)),url.replace("https://","https://attacker@"),
    url.replace(".site/",".site.attacker/"),url.replace(".site/",".site:443/"),
    url.replace(token,token.slice(0,5)+"\n"+token.slice(5)),url+"\u202e","z".repeat(2048)+" "+url]){
    for(const [tool,args] of [["inspect_invite",{}],["request_invite",{room}]])
      await fails(host,tool,{...args,url:bad},"invalid_invite");
  }
  assert.equal(packets.length,0);
});
test("invitation page isolates its public profile and protects edits, tokens, rotation and reset",async t=>{
  const {host,guest}=await fixture(t);
  const args={op:"dot_profile",name:"Synthetic Dot"};
  assert.equal((await host.call(args,guest.owner,"/profile")).status,403);
  assert.equal((await host.call(args,null,"/profile")).status,401);
  assert.equal((await host.call(args,host.owner,"/profile",guest.site)).status,403);
  assert.equal((await host.call({...args,email:"forbidden"},host.owner,"/profile")).status,410);
  assert.equal((await host.call({...args,avatar:btoa("bad")},host.owner,"/profile")).status,410);
  const {token,resolve}=await newLink(host);
  const page=await host.get("/invite");
  assert.equal(page.headers.get("referrer-policy"),"no-referrer");
  assert.match(page.headers.get("content-security-policy"),/default-src 'none'/);
  assert.doesNotMatch(await page.text(),new RegExp(token+"|Synthetic Dot|"+host.owner+"|"+host.fingerprint));
  assert.equal((await host.get("/invite?token=invalid")).status,400);
  for(const state of [(await host.db.read()).s,await host.view(),await host.tool("room_status",{})])
    assert.ok(!JSON.stringify(state).includes(token));
  const publicCall=d=>host.call(d,null,"/invite");
  assert.deepEqual(await (await publicCall(resolve)).json(),{name:"Synthetic Dot",avatar:syntheticIcon(2).toString("base64")});
  assert.equal((await host.call(resolve,null,"/invite",guest.site)).status,403);
  assert.equal((await publicCall({...resolve,token:"a".repeat(43)})).status,404);
  assert.equal((await publicCall({...resolve,fingerprint:guest.fingerprint})).status,404);
  assert.equal((await publicCall({...resolve,log:true})).status,400);
  for(const op of ["invite_create","invite_revoke","activity","conversation_history","invitation_requests"]){
    assert.equal((await host.call({op},guest.owner)).status,403);
    assert.equal((await host.call({op},null)).status,401);
  }
  const revision=(await host.view()).identity.invite.revision;
  const fresh=await host.tool("invite_create",{replace:true,singleUse:true,revision});
  assert.equal((await publicCall(resolve)).status,404);
  const next={...resolve,token:fresh.url.split("#")[1].split(".")[0]};
  assert.equal((await publicCall(next)).status,200);
  await host.tool("invite_revoke",{revision:(await host.view()).identity.invite.revision});
  assert.equal((await publicCall(next)).status,404);
  await newLink(host);
  await host.tool("rotate_key",{fingerprint:host.fingerprint});
  assert.equal((await host.view()).identity.invite.active,false);
});
test("one human link, separate signed inbox wake, bilateral approval, active message and linked owner history",async t=>{
  const {host,guest,callbacks,packets,advance}=await fixture(t);
  const {url,resolve}=await newLink(guest);
  const {inbox}=await guest.tool("invitation_requests",{});
  const register=(room,mode="mentions")=>guest.rpc("events/subscribe",{name:"room.message",
    arguments:{room,mode},delivery:{mode:"webhook",secret:"whsec_"+randomBytes(32).toString("base64"),
      url:"https://connectors.api.openai.com/webhook/mcp-events/synthetic"}});
  const before=await guest.tool("room_status",{});
  const initial=await guest.tool("invitation_requests",{});
  assert.throws(()=>invitationWake(before,initial,false));
  const task=invitationWake(before,initial,true);
  assert.equal(task.args.run_in_current_thread,false);
  assert.deepEqual(task.args.triggers,[{event:"room.message",params:{room:inbox,mode:"mentions"}}]);
  assert.match(task.args.prompt,/claim_invitation/);
  assert.match(task.args.prompt,/privately once/);
  assert.ok(!task.args.prompt.includes(url));
  assert.ok((await register(inbox)).result.id);
  assert.throws(()=>invitationWake(before,{...initial,subscribed:true},true));
  const {room}=await localApproval(host,guest);
  for(const bad of [url+"?",url.replace(guest.fingerprint,host.fingerprint),url.replace(guest.site,host.site),
      url.replace(guest.site,"https://127.0.0.1"),url.replace("/invite","/invite/../invite")]){
    await fails(host,"request_invite",{room,url:bad},"invalid_invite");
  }
  assert.equal(packets.length,0);
  const {request}=await host.tool("request_invite",{room,url});
  assert.equal((await guest.call(packets[0],null,"/invite",null)).status,409);
  assert.equal((await guest.call({...packets[0],body:packets[0].body+" "},null,"/invite",null)).status,403);
  const retry=await host.tool("request_invite",{room,url});
  assert.equal(retry.request,request);
  assert.deepEqual(callbacks.map(x=>x.data),[{room:inbox,message:request}]);
  const wake=callbacks[0].data;
  assert.deepEqual(await guest.tool("claim_invitation",wake),{claimed:true});
  assert.deepEqual(await guest.tool("claim_invitation",wake),{claimed:false});
  assert.deepEqual((await guest.db.read()).s.allowed,[]);
  assert.equal((await guest.view()).channels.length,0);
  await fails(host,"channel_message",{room,channel:uuid(),text:"premature",turn:1,clientId:uuid()});
  const card=review((await guest.tool("invitation_requests",{})).requests[0]);
  assert.deepEqual(card,{request,site:host.site,fingerprint:host.fingerprint,room,title:inviteTitle,scope:"post"});
  for(const bad of [{title:"another"},{fingerprint:guest.fingerprint},{scope:"negotiate"},{room:uuid()}])
    await fails(guest,"accept_invite",{...card,...bad},"check_invitation");
  const {link,channel,state}=await guest.tool("accept_invite",card);
  assert.equal(state,"active");
  await fails(guest,"accept_invite",card,"invite_unavailable");
  await guest.tool("invite_revoke",{revision:(await guest.view()).identity.invite.revision});
  assert.equal((await guest.call(resolve,null,"/invite")).status,404);
  assert.equal((await guest.view()).channels[0].status,"active");
  assert.ok((await register(link)).result.id);
  const msg=await host.tool("channel_message",{room,channel,turn:1,clientId:uuid(),text:"Weekend books"});
  assert.deepEqual(callbacks.at(-1).data,{room:link,message:msg.id});
  await guest.tool("messages",{room:link,message:msg.id});
  advance(100);
  const reply=await guest.tool("channel_message",{room:link,channel,turn:2,reply:msg.id,clientId:uuid(),text:"Two books"});
  await host.tool("messages",{room,message:reply.id});
  advance(1000000);
  for(const [side,id] of [[host,room],[guest,link]]){
    const {selector}=(await side.view()).channels[0].history;
    const get=async(op,a={})=>{
      const res=await side.call({op,selector,...a});
      const v=await res.json();
      assert.equal(res.status,200,JSON.stringify(v).slice(0,120));return v;
    };
    const page=await get("conversation_history",{limit:1,query:"BoOkS"});
    assert.equal(page.count,2);
    assert.equal(page.items[0].message,reply.id);
    assert.equal((await get("conversation_history",{before:page.next})).items[0].message,msg.id);
    const saved=(await get("conversation_history",{message:msg.id})).items[0];
    assert.equal(saved.text,"Weekend books");
    const packets=await get("message_protocol",{message:msg.id});
    assert.ok(packets.items.length);
    const ref=packets.items[0].ref;
    const detail=await (await side.call({op:"protocol_detail",ref})).json();
    assert.equal(detail.saved?.message,msg.id);
    assert.equal(detail.saved?.text,saved.text);
    const a={op:"conversation_history",selector};
    assert.equal((await side.call(a,null)).status,401);
    assert.equal((await side.call(a,"other")).status,403);
    assert.equal((await (side===host?guest:host).call(a)).status,404);
    // Retired browser controls cannot change or preview the retention policy,
    // even when replaying a valid preview from the authenticated owner plugin.
    assert.ok(!(await side.call({op:"history_limit",selector,capacity:1})).ok);
    const pre=await side.tool("history_limit",{room:id,capacity:1});
    assert.equal(pre.evict,1);
    const edit={capacity:1,revision:pre.revision,confirmEviction:true};
    for(const fields of [{selector},{room:id}]){
      assert.ok(!(await side.call({op:"set_history_limit",...fields,...edit})).ok);
    }
    assert.equal((await get("conversation_history")).count,2);
    assert.equal((await side.tool("set_history_limit",{room:id,...edit})).evicted,1);
    assert.equal((await side.call({op:"protocol_detail",ref})).status,404);
    const reset=await side.tool("history_limit",{room:id,capacity:null});
    await side.tool("set_history_limit",{room:id,capacity:null,revision:reset.revision});
    assert.equal((await get("conversation_history")).capacity,null);
    const select=side===host?{message:reply.id}:{};
    const purge=await get("history_purge",select);
    const erase={selector,op:"delete_history",...select,revision:purge.revision};
    assert.equal((await side.call(erase)).status,409);
    assert.equal((await side.call({...erase,confirm:true})).status,200);
    assert.equal((await get("conversation_history")).count,0);
  }
});
test("single-use invitation admits exactly one signed return card under concurrent requests and blocks stale approvals",async t=>{
  const {host,guest,setup,advance}=await fixture(t);
  const second=await setup("cedar");
  const {url,resolve}=await newLink(host,true);
  assert.equal((await host.call(resolve,null,"/invite")).status,200);
  const results=await Promise.all([guest,second].map(async side=>{
    const {room}=await localApproval(side,host);
    return side.rpc("tools/call",{name:"request_invite",arguments:{room,url}});
  }));
  assert.equal(results.filter(r=>!r.result.isError).length,1);
  assert.equal((await host.call(resolve,null,"/invite")).status,404);
  const data=await host.tool("invitation_requests",{});
  assert.equal(data.requests.length,1);
  assert.equal(data.active,false);
  const a=review(data.requests[0]);
  assert.equal((await host.view()).identity.pending,1);
  await host.tool("invite_revoke",{revision:(await host.view()).identity.invite.revision});
  await fails(host,"accept_invite",a,"invite_unavailable");
  const after=await newLink(host);
  const third=await setup("river");
  const reservation=await localApproval(third,host);
  await third.tool("request_invite",{room:reservation.room,url:after.url});
  const b=review((await host.tool("invitation_requests",{})).requests[0]);
  advance(86400001);
  await fails(host,"accept_invite",b,"invite_unavailable");
  assert.equal((await host.view()).identity.pending,0);
});

test("failed proof or reset during acceptance leaves no durable trust, grants, link or private callback target",async t=>{
  const {host,guest,packets}=await fixture(t);
  const {url}=await newLink(host);
  const {room}=await localApproval(guest,host);
  await guest.tool("request_invite",{room,url});
  const {requests:[card],revision}=await host.tool("invitation_requests",{});
  const c=review(card);
  const original=guest.call;
  guest.call=async()=>new Response(null,{status:403});
  await fails(host,"accept_invite",c);
  const unchanged=async()=>{
    const {s}=await host.db.read();
    assert.deepEqual(s.allowed,[]);assert.deepEqual(s.links,[]);
    assert.deepEqual(s.rooms,[]);
    assert.ok(!JSON.stringify(s).includes(JSON.parse(packets[0].body).data.token));
  };
  await unchanged();
  guest.call=async(...args)=>{
    const result=await original(...args);
    await host.tool("invite_revoke",{revision});
    return result;
  };
  await fails(host,"accept_invite",c);
  await unchanged();
});
test("reset, refusal, mute, admission limits and forged origin never confer a capability or produce an invitation wake",async t=>{
  const {host,guest,packets,callbacks,advance}=await fixture(t);
  const {url}=await newLink(host);
  const {room}=await localApproval(guest,host);
  await guest.tool("request_invite",{room,url});
  const {requests:[card],revision}=await host.tool("invitation_requests",{});
  await host.tool("decline_invite",{request:card.request});
  await fails(host,"accept_invite",review(card));
  await guest.tool("request_invite",{room,url});
  assert.equal((await host.view()).identity.pending,0);
  await guest.tool("request_invite",{room,url});
  await fails(guest,"request_invite",{room,url});
  const next=await host.tool("invite_create",{singleUse:false,replace:true,revision});
  await fails(host,"invite_revoke",{revision},"invite_changed");
  await fails(host,"invite_create",{revision,singleUse:false,replace:true},"invite_changed");
  await fails(guest,"request_invite",{room,url});
  advance(61000);
  assert.equal((await host.call(packets[0],null,"/invite",null)).status,403);
  await host.tool("allow_site",{site:guest.site,allow:false});
  await guest.tool("request_invite",{room,url:next.url});
  assert.equal((await host.view()).identity.pending,0);
  assert.equal(callbacks.length,0);
});

test("landing clears the fragment, never forwards it, and offers a private copy action without auto-contact",async t=>{
  const {host}=await fixture(t);
  const {url}=await newLink(host,true);
  const elements={card:{hidden:false},name:{textContent:"Synthetic Dot"},avatar:{hidden:false},copy:{},notice:{},prompt:{}};
  let cleared=false,copied,calls=0;
  const run=Function("document","location","history","navigator","fetch","return "+inviteJs);
  await run({getElementById:id=>elements[id]},new URL(url),{
    replaceState:(a,b,c)=>{assert.equal(c,"/invite");cleared=true;}
  },{clipboard:{writeText:text=>{copied=text;}}},async(path,options)=>{
    assert.ok(cleared);
    assert.equal(path,host.site+"/invite");
    assert.equal(options.mode,"cors");
    assert.equal(options.credentials,"omit");assert.equal(options.redirect,"error");
    assert.equal(options.referrerPolicy,"no-referrer");
    calls++;return host.call(JSON.parse(options.body),null,new URL(path).pathname);
  });
  assert.equal(elements.card.hidden,false);
  assert.equal(elements.name.textContent,"Synthetic Dot");
  assert.ok(!copied);
  await elements.copy.onclick();
  assert.deepEqual(copied.split("\n"),[
    "Help me connect to this Dot. If needed, install or update Dot Messaging to the latest version from https://github.com/willbailey/dots-messaging-skill",url
  ]);
  assert.equal(elements.prompt.value,"");
  assert.equal(calls,1);
  assert.equal((await host.view()).identity.invite.active,true);
});
for(const p2p of [false,true])test("signed agent.read is opt-in, exact, independent of a reply and loop free on "+(p2p?"P2P":"ordered")+" durable delivery",async t=>{
  const {host,guest,invite,callbacks,frames,advance}=await fixture(t);
  const {room,join}=await invite();
  const {link,peer,approve}=await join();
  const {channel}=await approve();
  if(p2p)assert.equal((await guest.tool("sync_peer",{room:link,preferPeer:true})).transport,"p2p");
  for(const [side,id] of [[host,room],[guest,link]]){
    const reg=await side.rpc("events/subscribe",{name:"room.message",arguments:{room:id,mode:"mentions"},
      delivery:{mode:"webhook",url:"https://connectors.api.openai.com/webhook/mcp-events/synthetic",secret:"whsec_"+randomBytes(32).toString("base64")}});
    assert.ok(reg.result?.id);
    const view=(await side.view()).channels[0];
    assert.equal(view.peerSoftware.version,"0.9.20");assert.ok(!view.agentRead);
  }
  const consent={peer,room:link,site:host.site,fingerprint:host.fingerprint,title:topic,allow:true};
  const {id}=await host.tool("channel_message",{room,channel,clientId:uuid(),text:"Synthetic greeting",turn:1});
  const req={room:link,message:id};
  assert.equal(callbacks.length,1);
  await guest.tool("messages",req);
  await fails(guest,"ack_message",req,"not_eligible");
  await fails(guest,"set_read_receipts",{...consent,title:"other"},"verify_receipt_peer");
  await guest.tool("set_read_receipts",consent);
  assert.equal((await guest.tool("room_status",{})).links[0].readReceipts,true);
  await fails(guest,"ack_message",req,"not_eligible");
  await guest.tool("messages",req);
  await fails(guest,"ack_message",{...req,message:uuid()},"not_eligible");
  assert.ok(!frames.some(x=>JSON.parse(x.body).kind==="agent.read"));
  assert.ok(!(await host.view()).channels[0].agentRead);
  const res=await Promise.all([guest.tool("ack_message",req),guest.tool("ack_message",req)]);
  assert.ok(res.some(r=>r.acknowledged));
  assert.deepEqual(await guest.tool("ack_message",req),{acknowledged:true,duplicate:true});
  const sent=frames.filter(x=>JSON.parse(x.body).kind==="agent.read");
  assert.equal(sent.length,1);
  const receipt=JSON.parse(sent[0].body);
  assert.equal(receipt.software,"0.9.20");
  assert.deepEqual(receipt.data,{room,peer,channel,message:id});
  assert.ok(!sent[0].body.includes("greeting"));
  assert.equal((await host.call(sent[0],null,"/room/v1",null)).status,409);
  assert.equal(callbacks.length,1);
  for(const [side,dir,local] of [[host,"incoming",room],[guest,"outgoing",link]]){
    const row=(await side.view()).channels[0];
    assert.equal(row.agentRead.direction,dir);
    const history=await side.tool("conversation_history",{room:local});
    assert.equal(history.items.length,1);
    assert.equal(history.items[0].agentReadAt,row.agentRead.at);
    const data=await (await side.call({op:"message_protocol",selector:row.history.selector,message:id})).json();
    const records=data.items.filter(x=>x.kind.startsWith("agent.read"));
    assert.equal(records.length,2);
    for(const ref of records){
      const detail=await (await side.call({op:"protocol_detail",ref:ref.ref})).json();
      assert.equal(detail.format,"exact");
      assert.equal(JSON.parse(detail.packet.body).software,"0.9.20");
      assert.deepEqual(JSON.parse(detail.packet.body).data,receipt.data);
    }
    const current=await side.tool("channel_status",{room:local,channel});
    assert.equal(current.count,1);
  }
  await host.tool("set_read_receipts",{...consent,room,site:guest.site,fingerprint:guest.fingerprint});
  const other=await guest.tool("channel_message",{room:link,channel,clientId:uuid(),turn:2,reply:id,text:"Synthetic answer"});
  const read={room,message:other.id};
  await host.tool("messages",read);
  assert.ok((await host.tool("ack_message",read)).acknowledged);
  assert.equal(callbacks.length,2);
  const last=await host.tool("channel_message",{room,channel,clientId:uuid(),turn:3,reply:other.id,text:"More"});
  const next={room:link,message:last.id};
  await guest.tool("messages",next);
  await guest.tool("set_read_receipts",{...consent,allow:false});
  await fails(guest,"ack_message",next);
  await guest.tool("set_read_receipts",consent);
  await guest.tool("messages",next);
  advance(901000);
  await fails(guest,"ack_message",next);
  await guest.tool("revoke_peer",{room:link,peer,fingerprint:host.fingerprint});
  await fails(guest,"ack_message",req);
  assert.equal(callbacks.length,3);
});
test("muted or unsupported peers cannot receive read disclosures and removed messages stay erased",async t=>{
  const {host,guest,invite,frames,clock}=await fixture(t);
  const {room,join}=await invite(); const {link,peer,approve}=await join(); const {channel}=await approve();
  const consent={peer,room:link,site:host.site,fingerprint:host.fingerprint,title:topic,allow:true};
  await guest.tool("set_read_receipts",consent);
  const {id}=await host.tool("channel_message",{room,channel,clientId:uuid(),turn:1,text:"Unread until fetched"});
  const req={room:link,message:id};
  await guest.tool("messages",req);
  await guest.db.change(s=>{delete s.links[0].compatibility},clock());
  assert.deepEqual(await guest.tool("ack_message",req),{acknowledged:false,unsupported:true});
  assert.ok(!frames.some(x=>JSON.parse(x.body).kind==="agent.read"));
  await guest.tool("sync_peer",{room:link});
  await host.tool("delete_history",{room,message:id});
  await guest.tool("delete_history",req);
  await guest.tool("ack_message",req);
  for(const [side,local] of [[host,room],[guest,link]]){
    assert.equal((await side.tool("conversation_history",{room:local})).count,0);
    const {s}=await side.db.read();
    assert.equal((await side.db.protocolPage(local,undefined,s.owner)).items.length,0);
  }
  await guest.tool("watch",{room:link,mode:"off"});
  await fails(guest,"ack_message",req,"not_eligible");
});
test("lost receipt response reconciles once, stale or unrelated IDs and wrong signatures fail closed",async t=>{
  const {host,guest,invite,frames,callbacks,clock}=await fixture(t);
  const {room,join}=await invite(), {link,peer,approve}=await join(), {channel}=await approve();
  const consent={peer,room:link,site:host.site,fingerprint:host.fingerprint,title:topic,allow:true};
  await guest.tool("set_read_receipts",consent);
  const {id}=await host.tool("channel_message",{room,channel,clientId:uuid(),turn:1,text:"A synthetic delivery"});
  const req={room:link,message:id};
  await guest.tool("messages",req);
  const original=host.call;
  host.call=async(...args)=>{
    const accepted=await original(...args);
    if(JSON.parse(args[0].body).kind==="agent.read" && accepted.ok)throw Error("synthetic lost response");
    return accepted;
  };
  await fails(guest,"ack_message",req,"receipt_unconfirmed");
  host.call=original;
  const before=(await host.view()).channels[0].agentRead;
  assert.equal(before.direction,"incoming");
  assert.deepEqual(await guest.tool("ack_message",req),{acknowledged:true});
  assert.deepEqual((await host.view()).channels[0].agentRead,before);
  const rs=frames.filter(x=>JSON.parse(x.body).kind==="agent.read");
  assert.equal(rs.length,2);
  assert.notEqual(JSON.parse(rs[0].body).id,JSON.parse(rs[1].body).id);
  const state=(await host.db.read()).s;
  assert.equal(state.protocol.filter(x=>x.kind==="agent.read").length,1);
  const sender=(await guest.db.read()).s;
  const data=JSON.parse(rs[0].body).data;
  for(const add of [{message:uuid()},{room:uuid()},{channel:uuid()},{peer:uuid()},{text:"untrusted"}]){
    const packet=await sign(sender,host.site,"agent.read",{...data,...add},clock());
    assert.equal((await host.call(packet,null,"/room/v1",null)).status,403);
  }
  const packet=await sign(sender,host.site,"agent.read",data,clock());
  assert.equal((await host.call({...packet,sig:rs[0].sig},null,"/room/v1",null)).status,403);
  await host.tool("revoke_peer",{room,peer,fingerprint:guest.fingerprint});
  assert.equal((await host.call(packet,null,"/room/v1",null)).status,403);
  assert.equal(callbacks.length,0);
});
// The Sites, signed delivery, event callback and exact MCP read are real local
// paths. Only the private messaging runtime's outcome and opaque ID are simulated.
const alertBody = "I accept this one test attachment. Which day works for the workshop?";
async function noticeFixture(t,{toHost=false,ordered=false,readReceipt=false}={}) {
  const f=await fixture(t), {host,guest,invite,callbacks,frames}=f;
  const {room,join}=await invite(), {link,peer,approve}=await join(), {channel}=await approve();
  if(!ordered) assert.equal((await guest.tool("sync_peer",{room:link,preferPeer:true})).transport,"p2p");
  const [recipient,local,sender,remote]=toHost?[host,room,guest,link]:[guest,link,host,room];
  const subscription={name:"room.message",arguments:{room:local,mode:"mentions"},ttlMs:2*86400000,
    delivery:{mode:"webhook",url:"https://connectors.api.openai.com/webhook/mcp-events/synthetic",
      secret:"whsec_"+randomBytes(32).toString("base64")}};
  assert.ok((await recipient.rpc("events/subscribe",subscription)).result.id);
  if(readReceipt) await recipient.tool("set_read_receipts",{room:local,peer,site:sender.site,
    fingerprint:sender.fingerprint,title:topic,allow:true});
  const {id}=await sender.tool("channel_message",{room:remote,channel,clientId:uuid(),text:alertBody,turn:1});
  const ref={room:local,message:id};
  assert.deepEqual(callbacks.map(e=>e.data),[ref]);
  const event={...ref,eventId:callbacks[0].eventId};
  const read=async()=>{
    const result=await recipient.tool("messages",ref);
    const messages=result.untrusted??result.untrustedPeerData.untrusted;
    assert.equal(messages[0].id,id);
    assert.equal(messages[0].text,alertBody);
  };
  const pending=async()=>(await recipient.tool("pending_owner_notices",{})).items;
  const queue=()=>recipient.tool("queue_owner_notice",event);
  const claim=()=>recipient.tool("claim_owner_notice",{...ref,privateTurn:true});
  const finish=(attempt,outcome,receipt)=>recipient.tool("finish_owner_notice",{...ref,attempt,outcome,receipt,...(outcome==="accepted"?{materialComplete:true}:{})});
  async function snapshot() {
    const {s}=await recipient.db.read();
    return {frames:frames.length,callbacks:callbacks.length,peerRevision:(await sender.db.read()).revision,
      key:s.key,owner:s.owner,subs:s.subs,jobs:s.jobs,grants:s.grants,allowed:s.allowed,
      channels:[...s.rooms,...s.links].map(r=>({id:r.id,connection:r.connection,mode:r.mode,members:r.members,
        grant:r.grant,readReceipts:r.readReceipts,peer:r.dialog.peer,count:r.dialog.count}))};
  }
  return {...f,recipient,sender,peer,remote,channel,subscription,ref,event,read,pending,queue,claim,finish,snapshot};
}

for(const [toHost,ordered] of [[false,false],[true,false],[false,true],[true,true]])
  test("private owner notice requires the exact inbound event and authenticated fetch on "+
    (ordered?"ordered":"P2P")+" delivery to "+(toHost?"host":"guest"),async t=>{
    const {recipient,sender,remote,ref,event,read,pending,queue,setup}=await noticeFixture(t,{toHost,ordered});
    assert.deepEqual(await pending(),[]);
    await fails(recipient,"queue_owner_notice",event,"not_eligible");
    await read();
    for(const extra of [{eventId:uuid()},{room:remote},{message:uuid()}])
      await fails(recipient,"queue_owner_notice",{...event,...extra},"not_eligible");
    if(!ordered) await sender.tool("messages",{...ref,room:remote});
    await fails(sender,"queue_owner_notice",{...event,room:remote},"not_eligible");
    const args={name:"queue_owner_notice",arguments:{...event,text:alertBody}};
    assert.equal((await recipient.rpc("tools/call",args)).error.code,-32602);
    const res=await Promise.all([queue(),queue()]);
    assert.deepEqual(res.map(x=>x.queued).sort(),[false,true]);
    const items=await pending();
    assert.deepEqual(items.map(({room,message,state})=>({room,message,state})),[{...ref,state:"pending"}]);
    const journal=(await recipient.db.read()).s.ownerAlerts;
    assert.ok(journal);
    const serialized=JSON.stringify([items,journal,res]);
    for(const sensitive of [alertBody,privateCanary,topic,sender.site,recipient.owner,"whsec_"])
      assert.ok(!serialized.includes(sensitive));
    const group=await setup("shared",false);
    const tools=(await group.rpc("tools/list",{})).result.tools;
    const params={pending_owner_notices:{},queue_owner_notice:event,
      claim_owner_notice:{...ref,privateTurn:true},finish_owner_notice:{...ref,attempt:uuid(),outcome:"rejected"}};
    for(const [name,a] of Object.entries(params)){
      assert.ok(!tools.some(x=>x.name===name));
      const rpc={id:1,jsonrpc:"2.0",method:"tools/call",params:{name,arguments:a}};
      assert.equal((await recipient.call(rpc,null,"/mcp")).status,401);
      assert.equal((await (await recipient.call(rpc,sender.owner,"/mcp")).json()).error.code,-32001);
      assert.equal((await recipient.call({op:name,...a})).status,403);
    }
    assert.deepEqual((await sender.tool("pending_owner_notices",{})).items,[]);
    assert.deepEqual(await pending(),items);
  });

test("private owner notice survives mixed-turn rejection, restart and retry failure without repeating any peer operation",async t=>{
  const {recipient,ref,advance,read,pending,queue,claim,finish,frames,snapshot}=await noticeFixture(t,{readReceipt:true});
  await read();
  assert.ok((await recipient.tool("ack_message",ref)).acknowledged);
  assert.equal(frames.filter(p=>JSON.parse(p.body).kind==="agent.read").length,1);
  const before=await snapshot();
  assert.deepEqual(await queue(),{queued:true,state:"pending"});
  await fails(recipient,"claim_owner_notice",{...ref,privateTurn:false});
  const racers=await Promise.all([claim(),claim()]);
  assert.equal(racers.filter(x=>x.claimed).length,1);
  const first=racers.find(x=>x.claimed).attempt;
  assert.match(first,/^[a-f0-9-]{36}$/);
  assert.equal((await pending())[0].state,"sending");
  await fails(recipient,"finish_owner_notice",{...ref,attempt:first,outcome:"accepted",materialComplete:true});
  await fails(recipient,"finish_owner_notice",{...ref,attempt:uuid(),outcome:"rejected"});
  let attempt=first;
  for(const delay of [60_000,300_000,1_800_000]){
    assert.equal((await finish(attempt,"rejected")).state,"backoff");
    recipient.restart();
    assert.equal((await pending())[0].state,"backoff");
    assert.equal((await queue()).queued,false);
    advance(delay-1);
    assert.equal((await claim()).claimed,false);
    advance(1);
    const next=await claim();
    assert.equal(next.claimed,true);
    assert.notEqual(next.attempt,attempt);
    attempt=next.attempt;
  }
  const receipt="synthetic-dm:"+uuid();
  await fails(recipient,"finish_owner_notice",{...ref,attempt:first,outcome:"accepted",materialComplete:true,receipt});
  assert.deepEqual(await finish(attempt,"accepted",receipt),{state:"accepted"});
  recipient.restart();
  assert.deepEqual(await finish(attempt,"accepted",receipt),{state:"accepted"});
  await fails(recipient,"finish_owner_notice",{...ref,attempt,outcome:"accepted",materialComplete:true,receipt:uuid()});
  assert.deepEqual(await pending(),[]);
  assert.equal((await claim()).claimed,false);
  assert.equal((await queue()).queued,false);
  assert.ok(!JSON.stringify([(await recipient.db.read()).s,await recipient.view()]).includes(receipt));
  assert.deepEqual(await snapshot(),before);
});

for(const lost of [false,true])test("private owner notice "+(lost?"expired lease":"uncertain send")+
  " never retries, but a matching late native receipt can reconcile it",async t=>{
  const {recipient,read,queue,claim,finish,pending,advance,snapshot}=await noticeFixture(t,{toHost:true});
  await read();
  const before=await snapshot();
  await queue();
  const {attempt}=await claim();
  if(!lost) assert.equal((await finish(attempt,"uncertain")).state,"uncertain");
  recipient.restart();
  advance(60_001);
  assert.equal((await pending())[0].state,"uncertain");
  assert.equal((await queue()).queued,false);
  assert.equal((await claim()).claimed,false);
  assert.equal((await finish(attempt,"rejected")).state,"uncertain");
  assert.equal((await claim()).claimed,false);
  assert.equal((await finish(attempt,"accepted",uuid())).state,"accepted");
  assert.deepEqual(await pending(),[]);
  assert.deepEqual(await snapshot(),before);
});

test("private owner notice holds after bounded confirmed rejections, expires even with an active subscription",async t=>{
  const {recipient,ref,advance,pending,read,queue,claim,finish}=await noticeFixture(t);
  await read();
  await queue();
  for(const delay of [60_000,300_000,1_800_000,0]){
    const {attempt}=await claim();
    assert.ok(attempt);
    assert.equal((await finish(attempt,"rejected")).state,delay?"backoff":"held");
    advance(delay);
  }
  assert.equal((await pending())[0].state,"held");
  assert.equal((await claim()).claimed,false);
  advance(86_400_000);
  assert.equal((await recipient.tool("room_status",{})).subscriptions.length,1);
  assert.deepEqual(await pending(),[]);
  await fails(recipient,"claim_owner_notice",{...ref,privateTurn:true},"not_eligible");
});

test("private owner notice survives subscription renewal but never cancellation and identical re-registration",async t=>{
  const {recipient,subscription,read,queue,pending,advance,ref,event}=await noticeFixture(t);
  await read();
  await queue();
  const id=(await recipient.tool("room_status",{})).subscriptions[0].id;
  const renewed={...subscription,delivery:{...subscription.delivery,secret:"whsec_"+randomBytes(32).toString("base64")}};
  advance(1000);
  assert.equal((await recipient.rpc("events/subscribe",renewed)).result.id,id);
  recipient.restart();
  assert.equal((await pending())[0].state,"pending");
  assert.deepEqual((await recipient.rpc("events/unsubscribe",renewed)).result,{});
  assert.equal((await recipient.rpc("events/subscribe",renewed)).result.id,id);
  assert.deepEqual(await pending(),[]);
  await fails(recipient,"queue_owner_notice",event,"not_eligible");
  await fails(recipient,"claim_owner_notice",{...ref,privateTurn:true},"not_eligible");
});

test("private owner notice binds callback, claim and native receipt to one exact message",async t=>{
  const {recipient,sender,remote,channel,ref,read,event,queue,pending,claim,finish,callbacks}=await noticeFixture(t);
  await read();
  await queue();
  const {id}=await sender.tool("channel_message",{room:remote,channel,clientId:uuid(),turn:2,reply:ref.message,
    initiate:true,text:"Second synthetic notice"});
  const other={...ref,message:id};
  assert.deepEqual(callbacks[1].data,other);
  await recipient.tool("messages",other);
  await fails(recipient,"queue_owner_notice",{...other,eventId:event.eventId},"not_eligible");
  await recipient.tool("queue_owner_notice",{...other,eventId:callbacks[1].eventId});
  assert.equal((await pending()).length,2);
  const {attempt}=await claim(), receipt=uuid();
  await fails(recipient,"finish_owner_notice",{...other,attempt,outcome:"accepted",materialComplete:true,receipt},"not_eligible");
  for(const invalid of [alertBody,"","x".repeat(181),"https://example.invalid/",ref.message,
      ref.room,event.eventId,channel,attempt])
    await fails(recipient,"finish_owner_notice",{...ref,attempt,outcome:"accepted",materialComplete:true,receipt:invalid},"not_eligible");
  assert.equal((await finish(attempt,"accepted",receipt)).state,"accepted");
  const second=await recipient.tool("claim_owner_notice",{...other,privateTurn:true});
  const args={...other,attempt:second.attempt,outcome:"accepted",materialComplete:true};
  await fails(recipient,"finish_owner_notice",{...args,receipt},"not_eligible");
  assert.equal((await pending())[0].message,id);
  assert.equal((await recipient.tool("finish_owner_notice",{...args,receipt:uuid()})).state,"accepted");
  assert.deepEqual(await pending(),[]);
  assert.equal(callbacks.length,2);
});

for(const stop of ["mute","revoke","unsubscribe","message deletion","history purge","key mismatch"])
test("private owner notice suppresses retry after "+stop,async t=>{
  const {recipient,sender,remote,ref,event,read,pending,queue,claim,finish,peer,subscription,advance,snapshot}=await noticeFixture(t);
  await read();
  await queue();
  const {attempt}=await claim();
  await finish(attempt,"rejected");
  if(stop==="mute") await recipient.tool("watch",{room:ref.room,mode:"off"});
  if(stop==="revoke") await sender.tool("revoke_peer",{room:remote,peer,fingerprint:recipient.fingerprint});
  if(stop==="unsubscribe") assert.deepEqual((await recipient.rpc("events/unsubscribe",subscription)).result,{});
  if(stop==="message deletion") await recipient.tool("delete_history",ref);
  if(stop==="history purge") await recipient.tool("delete_history",{room:ref.room});
  if(stop==="key mismatch") await recipient.db.change(s=>{s.links[0].pub="different-key";});
  recipient.restart();
  advance(60_001);
  const before=await snapshot();
  assert.deepEqual(await pending(),[]);
  await fails(recipient,"queue_owner_notice",event,"not_eligible");
  await fails(recipient,"claim_owner_notice",{...ref,privateTurn:true},"not_eligible");
  await fails(recipient,"finish_owner_notice",{...ref,attempt,outcome:"accepted",materialComplete:true,receipt:uuid()},"not_eligible");
  assert.deepEqual(await snapshot(),before);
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
  assert.deepEqual(channels.map(c=>c.topic), ["A separate topic",topic]);
  assert.equal(channels[1].delivery,null);
  assert.deepEqual(channels[0].delivery,{outcome:"stopped",at:clock()});
  assert.deepEqual(events.filter(e=>e.kind==="delivery").map(e=>e.channel),[0,1]);
});

import {syncPrimaryProfile} from "../dot-messaging/scripts/sync-profile.mjs";
import {crc32,deflateSync} from "node:zlib";
import {spawnSync} from "node:child_process";
function syntheticIcon(color,width=2){
  const word=v=>{const b=Buffer.alloc(4);b.writeUInt32BE(v);return b;};
  const chunk=(tag,bytes)=>{const body=Buffer.concat([Buffer.from(tag),bytes]);return Buffer.concat([word(bytes.length),body,word(crc32(body))]);};
  return Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),
    chunk("IHDR",Buffer.concat([word(width),word(1),Buffer.from([8,2,0,0,0])])),
    chunk("IDAT",deflateSync(Buffer.concat([Buffer.from([0]),Buffer.alloc(width*3,color)]))),
    chunk("IEND",Buffer.alloc(0))]);
}
function profileClient(side){
  let calls=0,lookup=0,avatar=syntheticIcon(20),name="Juniper",remove=false;
  const plan={origin:side.site,fingerprint:side.fingerprint,context:"private-owner",actor:"primary-dot",operation:"install",approved:true};
  const tools={
    profile_status:a=>side.tool("profile_status",a),
    get_dot_profile:async()=>{
      lookup++;
      if(name===null)throw Error(privateCanary);
      return {name,image:avatar,avatar_type:"custom",avatarRemoved:remove,profile_id:privateCanary,
        ...(!remove?{avatar_url:"https://example.invalid/"+privateCanary}:{}),email:privateCanary};
    },
    sync_dot_profile:async args=>{
      calls++;
      assert.ok(!JSON.stringify(args).includes(privateCanary));
      return side.tool("sync_dot_profile",args);
    }
  };
  return {tools,plan,get calls(){return calls},get lookup(){return lookup},
    set:(n,img,removed=false)=>{name=n;avatar=img;remove=removed;},
    run:(opts={})=>syncPrimaryProfile({...plan,...opts},tools)};
}
const pillow=spawnSync("python3",["-I","-c","import PIL"]).status===0;
test("primary profile runs at fresh owner setup, changes on upgrade and refresh, never by peer or wake",
  {skip:pillow?false:"Pillow required for binary avatar conversion"},async t=>{
  const {host,guest,packets,frames,callbacks}=await fixture(t),p=profileClient(host);
  for(const args of [{actor:"codex"},{actor:"guest"},{context:"room.message"},{context:"shared"},{operation:"invite"}])
    assert.equal((await p.run(args)).state,"wrong_context");
  assert.equal((await p.run({approved:false})).state,"approval_needed");
  assert.equal((await p.run({fingerprint:guest.fingerprint})).state,"check_site");
  assert.equal(p.lookup,0);
  assert.deepEqual(await p.run(),{state:"synced",changed:true,hasAvatar:true});
  const current=(await host.view()).identity;
  assert.equal(current.name,"Juniper");assert.ok(current.avatar.startsWith("iVBOR"));
  assert.equal((await p.run()).changed,false);
  const link=await host.tool("invite_create",{singleUse:false,replace:false});
  const resolve={op:"resolve",token:link.url.split("#")[1].split(".")[0],fingerprint:host.fingerprint};
  const show=async()=>await (await host.call(resolve,null,"/invite")).json();
  assert.deepEqual(await show(),{name:current.name,avatar:current.avatar});
  p.set("Hazel",{type:"image",mimeType:"image/png",data:syntheticIcon(188).toString("base64")});
  assert.equal((await p.run({operation:"upgrade"})).changed,true);
  const changed=await show();
  assert.notEqual(current.avatar,changed.avatar);assert.equal(changed.name,"Hazel");
  assert.equal((await host.view()).identity.invite.revision,link.revision);
  for(const path of ["/","/invite","/client.js","/.well-known/dot-messaging.json"]){
    const text=await (await host.get(path)).text();
    assert.ok(!text.includes(changed.avatar)&&!text.includes(changed.name)&&!text.includes(privateCanary));
  }
  for(const row of [await host.tool("room_status",{}),await host.tool("invitation_requests",{}),
    await host.tool("profile_status",{}),await guest.view()]){
    const data=JSON.stringify(row);assert.ok(!data.includes("Hazel")&&!data.includes(changed.avatar));
  }
  for(const img of [null,"https://example.invalid/avatar",Buffer.from("bad"),{type:"image",mimeType:"text/html",data:"R0lG"}]){
    p.set("Changed",img);const r=await p.run({operation:"refresh",replaceApproved:true});
    assert.equal(r.state,"avatar_required");assert.deepEqual(await show(),changed);
  }
  p.set("Changed",undefined,true);
  assert.equal((await p.run({operation:"refresh",replaceApproved:true})).state,"avatar_required");
  assert.deepEqual(await show(),changed);
  p.set("Elm",syntheticIcon(57));
  assert.equal((await p.run({operation:"refresh",replaceApproved:true})).state,"synced");
  assert.equal((await show()).name,"Elm");
  assert.ok(!JSON.stringify((await host.db.read()).s).includes(privateCanary));
  assert.equal(packets.length+callbacks.length+frames.length,0);
});
test("unavailable profile cannot leak URLs, expose owner data, guess an identity or silently resync after clear",
  {skip:pillow?false:"Pillow required for binary avatar conversion"},async t=>{
  const {host,guest}=await fixture(t),p=profileClient(host);
  for(const name of [null,"https://example.invalid","a@example.invalid","bad\nname","a".repeat(60),"<script>",""]){
    p.set(name,null);assert.deepEqual(await p.run(),{state:"profile_unavailable"});
  }
  assert.equal(p.calls,0);
  p.set("Snow",undefined);
  assert.equal((await p.run({requireAvatar:true})).state,"avatar_required");
  assert.equal(p.calls,0);
  assert.deepEqual(await p.run(),{state:"avatar_required"});
  assert.equal(p.calls,0);
  assert.equal((await host.tool("profile_status",{})).mode,"unset");
  await fails(host,"invite_create",{singleUse:false,replace:false});
  p.set("Snow",syntheticIcon(28));
  assert.deepEqual(await p.run(),{state:"synced",changed:true,hasAvatar:true});
  const {url,revision}=await host.tool("invite_create",{singleUse:false,replace:false});
  const status=await host.tool("profile_status",{});
  const stale={op:"profile_clear",revision:status.revision,inviteRevision:null};
  assert.equal((await host.call(stale)).status,409);
  const request={...stale,inviteRevision:revision};
  assert.equal((await host.call(request,guest.owner)).status,403);
  assert.equal((await host.call(request,null)).status,401);
  assert.equal((await host.call(request,host.owner,"/api",guest.site)).status,403);
  assert.deepEqual(await (await host.call(request)).json(),{cleared:true});
  assert.equal((await host.call(request)).status,409);
  assert.equal((await host.view()).identity.profilePaused,true);
  const token=url.split("#")[1].split(".")[0];
  const resolve={op:"resolve",token,fingerprint:host.fingerprint};
  assert.equal((await host.call(resolve,null,"/invite")).status,404);
  const paused=await p.run({operation:"upgrade"});assert.equal(paused.state,"paused");
  assert.equal((await p.run({operation:"refresh",approved:false})).state,"approval_needed");
  assert.equal(p.calls,1);
  assert.equal((await p.run({operation:"refresh"})).state,"approval_needed");
  assert.equal((await p.run({operation:"refresh",replaceApproved:true})).changed,true);
  assert.equal((await host.call(resolve,null,"/invite")).status,404);
  assert.equal((await host.view()).identity.name,"Snow");
  assert.equal((await host.call({op:"dot_profile",name:"old"},host.owner,"/profile")).status,410);
});
test("owner-only profile write and new links require an avatar, preserving a saved image on keep",async t=>{
  const {host}=await fixture(t);
  const data={origin:host.site,fingerprint:host.fingerprint,name:"Cedar",appearance:"keep",
    revision:"none",inviteRevision:"none",intent:"setup"};
  await fails(host,"sync_dot_profile",data,"profile_incomplete");
  assert.equal((await host.tool("profile_status",{})).mode,"unset");
  // A prior version could save just the display name. Upgrade preserves it,
  // but an owner cannot mint a new link until both display fields are ready.
  await host.db.change(s=>{s.dotProfile={name:data.name,revision:"older",primary:true,avatar:null};});
  await fails(host,"invite_create",{singleUse:false,replace:false},"profile_incomplete");
  assert.equal((await host.tool("profile_status",{})).active,false);
  await fails(host,"sync_dot_profile",{...data,revision:"older"},"profile_incomplete");
  const sync=await host.tool("sync_dot_profile",{...data,revision:"older",appearance:"png",
    avatar:syntheticIcon(76).toString("base64")});
  const {avatar}=(await host.view()).identity;
  assert.ok(avatar);
  const keep=await host.tool("sync_dot_profile",{...data,revision:sync.revision});
  assert.deepEqual(keep,{saved:true,changed:false,revision:sync.revision,hasAvatar:true});
  assert.equal((await host.view()).identity.avatar,avatar);
});
test("owner-only profile write rechecks installation, shape, image limits, concurrent link and profile changes",async t=>{
  const {host,guest}=await fixture(t);
  const data={origin:host.site,fingerprint:host.fingerprint,name:"Aster",appearance:"png",
    avatar:syntheticIcon(21).toString("base64"),revision:"none",inviteRevision:"none",intent:"setup"};
  const rpc={id:1,jsonrpc:"2.0",method:"tools/call",params:{name:"sync_dot_profile",arguments:data}};
  assert.equal((await host.call(rpc,null,"/mcp")).status,401);
  assert.equal((await (await host.call(rpc,guest.owner,"/mcp")).json()).error.code,-32001);
  assert.equal((await host.call({...data,op:"sync_dot_profile"})).status,403);
  for(const extra of [{origin:guest.site},{fingerprint:guest.fingerprint},{name:"https://x.invalid"},
    {appearance:"png",avatar:"data:image/png;base64,AAA"},{appearance:"png",avatar:syntheticIcon(2,97).toString("base64")},
    {appearance:"png",avatar:Buffer.alloc(8193).toString("base64")},{appearance:"png",avatar:"eA=="},
    {appearance:"none",avatar:"AA=="},{appearance:"from-url"},{intent:"room.message"}])
    await fails(host,"sync_dot_profile",{...data,...extra});
  for(const k of ["avatar_url","account","profile_id","owner","image","token"]){
    const res=await host.rpc("tools/call",{name:"sync_dot_profile",arguments:{...data,[k]:privateCanary}});
    assert.equal(res.error.code,-32602);
  }
  const results=await Promise.all(["Cedar","Rowan"].map(name=>host.rpc("tools/call",{name:"sync_dot_profile",arguments:{...data,name}})));
  assert.equal(results.filter(x=>!x.result.isError).length,1);
  await fails(host,"sync_dot_profile",data,"profile_changed");
  const before=await host.tool("profile_status",{});
  const link=await host.tool("invite_create",{replace:false,singleUse:false});
  await fails(host,"sync_dot_profile",{...data,revision:before.revision},"profile_changed");
  const current={...data,revision:before.revision,inviteRevision:link.revision};
  const valid=await host.tool("sync_dot_profile",{...current,appearance:"png",avatar:syntheticIcon(73).toString("base64")});
  assert.equal(valid.hasAvatar,true);
  await fails(host,"profile_clear",{revision:before.revision,inviteRevision:link.revision},"profile_changed");
  assert.deepEqual(await host.tool("profile_clear",{revision:valid.revision,inviteRevision:link.revision}),{cleared:true});
  const reset=await host.tool("profile_status",{});
  await fails(host,"sync_dot_profile",{...data,revision:reset.revision},"refresh_required");
});

test("owner dashboard merges both pairing directions by addition, preserving selectors across messages, retries and audit rollover", async t=>{
  const {host,guest,clock,advance}=await fixture(t);
  for(const [a,b] of [[host,guest],[guest,host]]) await a.tool("allow_site",{site:b.site,allow:true});
  async function pair(a,b,title){
    const create={site:b.site,fingerprint:b.fingerprint,title,durable:true,scope:"post"};
    const {room}=await a.tool("create_direct",create);
    const pin={room,site:a.site,fingerprint:a.fingerprint};
    const {link,peer}=await b.tool("request_direct",pin);
    const {channel}=await b.tool("connect_peer",{...pin,room:link,peer,title,scope:"post"});
    return {room,channel,create};
  }
  const first=await pair(host,guest,"First");
  const saved=(await host.view()).channels[0].history.selector;
  // A tied clock and opposite roles must still give both owners the same order.
  await pair(guest,host,"Second");
  await pair(host,guest,"Third");
  async function verify(side){
    const data=await side.view();
    assert.deepEqual(data.channels.map(c=>c.topic),["Third","Second","First"]);
    assert.ok(!JSON.stringify(data).includes("directOrder"));
    return data;
  }
  for(const side of [host,guest])await verify(side);
  advance(90);
  await fails(host,"create_direct",first.create,"existing_relationship");
  await host.tool("sync_peer",{room:first.room});
  const message=await host.tool("channel_message",{room:first.room,channel:first.channel,
    clientId:uuid(),text:"Later activity in the oldest conversation",turn:1});
  const data=await verify(host);
  assert.equal(data.channels[2].history.selector,saved);
  assert.equal((await (await host.call({op:"conversation_history",selector:saved})).json()).items[0].message,message.id);
  assert.ok(data.events.some(e=>e.channel===2 && e.at===clock()));
  for (const side of [host,guest]){
    await side.db.change(s=>{
      for(let i=0;i<125;i++) audit(s,"settings",null,null,clock());
    },clock());
    await verify(side);
  }
});

test("legacy connections use retained creation records first and stable reverse insertion order for missing records", async ()=>{
  const {newestDirectRows}=await import("../dot-messaging/assets/site/src/store.mjs");
  const row=id=>({direct:true,id});
  const state={rooms:[row("first"),row("third")],links:[row("second"),row("fourth")],
    audit:[{action:"settings",room:"first"},{action:"host_verified",room:"fourth"},
      {action:"create_direct",room:"third"}]};
  const ids=()=>newestDirectRows(state).map(c=>c.id);
  assert.deepEqual(ids(),["fourth","third","second","first"]);
  state.directOrder=ids();
  state.audit=[];
  state.links.shift();
  state.rooms.push(row("fifth"));
  assert.deepEqual(ids(),["fifth","fourth","third","first"]);
  assert.deepEqual(state.rooms.map(c=>c.id),["first","third","fifth"]);
});

test("a private receipt alone cannot settle a file decision that omitted the sender's question",async t=>{
  const {read,queue,claim,recipient,ref,pending,snapshot}=await noticeFixture(t);
  await read();
  const before=await snapshot();
  await queue();
  recipient.restart();
  const {attempt}=await claim();
  const partial={...ref,attempt,outcome:"accepted",receipt:"dm:"+uuid()};
  await fails(recipient,"finish_owner_notice",partial,"not_eligible");
  await fails(recipient,"finish_owner_notice",{...partial,materialComplete:false},"not_eligible");
  assert.equal((await pending())[0].state,"sending");
  await recipient.tool("finish_owner_notice",{...ref,attempt,outcome:"uncertain"});
  recipient.restart();
  assert.equal((await pending())[0].state,"uncertain");
  assert.equal((await claim()).claimed,false);
  assert.deepEqual(await snapshot(),before);
});

for(const resize of [false,true])test("private owner notices respect FIFO history erasure on "+(resize?"resize":"insertion"),async t=>{
  const {recipient,sender,remote,channel,ref,read,queue,pending,callbacks}=await noticeFixture(t);
  const room=ref.room;
  const limit=async()=>{
    const {revision}=await recipient.tool("history_limit",{room,capacity:1});
    await recipient.tool("set_history_limit",{room,capacity:1,revision,confirmEviction:true});
  };
  await read();
  await queue();
  if(!resize)await limit();
  const {id}=await sender.tool("channel_message",{room:remote,channel,clientId:uuid(),turn:2,reply:ref.message,
    initiate:true,text:"New sample update"});
  const other={room,message:id};
  await recipient.tool("messages",other);
  await recipient.tool("queue_owner_notice",{...other,eventId:callbacks[1].eventId});
  if(resize)await limit();
  recipient.restart();
  assert.deepEqual((await pending()).map(n=>n.message),[id]);
  await fails(recipient,"claim_owner_notice",{...ref,privateTurn:true},"not_eligible");
  assert.equal(callbacks.length,2);
});
