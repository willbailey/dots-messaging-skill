import test from "node:test";
import assert from "node:assert/strict";
import {createHash,createHmac,randomBytes,randomUUID as uuid} from "node:crypto";
import {application} from "../dot-messaging/assets/site/src/worker.mjs";
import {database} from "../dot-messaging/assets/site/scripts/local-db.mjs";
import {invitationWake} from "../dot-messaging/scripts/wake.mjs";

const title="Synthetic reading list";
const proofRoot="/.well-known/dot-messaging-proof/";
const callback="https://connectors.api.openai.com/webhook/mcp-events/";
const pin=({site,fingerprint})=>({site,fingerprint});
const approval=({exp,address,...fields})=>fields;
const sha=text=>createHash("sha256").update(text).digest("hex");

// Independent owner identities, encryption keys and databases. All transports
// terminate in another local Worker or this in-memory webhook receiver.
async function fixture(t){
  const sites=new Map(),hooks=new Map(),events=[],posts=[],proofs=[],unexpected=[];
  let now=Date.now();
  t.mock.method(globalThis,"fetch",async()=>{
    unexpected.push("external fetch");
    throw Error("Unexpected network access");
  });
  t.after(()=>assert.deepEqual(unexpected,[]));
  const wire={
    async post(url,packet){
      const dest=new URL(url);
      if(!sites.has(dest.origin)||!["/address","/invite","/room/v1"].includes(dest.pathname)||
          url!==dest.origin+dest.pathname){
        unexpected.push("unexpected POST");
        return new Response(null,{status:404});
      }
      return sites.get(dest.origin).post(dest.pathname,packet);
    },
    async proof(url){
      const dest=new URL(url);
      if(!sites.has(dest.origin)||!dest.pathname.startsWith(proofRoot)||url!==dest.origin+dest.pathname){
        unexpected.push("unexpected proof URL");
        return new Response(null,{status:404});
      }
      return sites.get(dest.origin).get(dest.pathname);
    }
  };
  async function send(url,body,headers){
    const packet=JSON.parse(body);
    if(hooks.has(url)){
      const {key,room}=hooks.get(url);
      const id=headers["webhook-id"],stamp=headers["webhook-timestamp"];
      const mac=createHmac("sha256",key).update(id+"."+stamp+"."+body).digest("base64");
      assert.equal(headers["webhook-signature"],"v1,"+mac);
      if(packet.type==="verification")return Response.json({challenge:packet.challenge});
      assert.equal(packet.name,"room.message");
      assert.equal(packet.data.room,room);
      assert.equal(packet.eventId,id);
      events.push(packet.data);
      return new Response(null,{status:202});
    }
    posts.push({url,packet});
    return wire.post(url,packet);
  }
  async function fetchProof(url,options){
    if(options?.method!=="GET" || options.credentials!=="omit" || options.redirect!=="error" ||
      options.cache!=="no-store" || options.referrerPolicy!=="no-referrer" || options.headers ||
      options.body || !options.signal)unexpected.push("unsafe proof transport");
    proofs.push(url);
    return wire.proof(url);
  }
  async function install(label,directOnly=true){
    const site="https://direct."+label+".chatgpt.site",owner="synthetic-"+label;
    const env={ROOM_ORIGIN:site,ROOM_SEAL:randomBytes(32).toString("base64"),
      ROOM_SETUP:"private-enroll",DB:database()};
    t.after(()=>env.DB.sql.close());
    const start=()=>application({directOnly,clock:()=>now,send,fetchProof});
    let app=start();
    const get=(path,headers)=>app.fetch(new Request(site+path,{headers}),env);
    const post=(path,data,user=null,source=null)=>app.fetch(new Request(site+path,{
      method:"POST",headers:{"Content-Type":"application/json",
        ...(user?{"oai-authenticated-user-id":user}:{}),...(source?{Origin:source}:{})},
      body:JSON.stringify(data)}),env);
    async function rpc(method,params){
      const result=await post("/mcp",{jsonrpc:"2.0",id:1,method,params},owner,site);
      assert.equal(result.status,200);
      const answer=await result.json();
      if(answer.error)throw Error(answer.error.message);
      if(answer.result.isError)throw Error(answer.result.content[0].text);
      return answer.result;
    }
    async function tool(name,args={}){
      const out=await rpc("tools/call",{name,arguments:args});
      return JSON.parse(out.content[0].text);
    }
    async function watch(room,mode="mentions"){
      const url=callback+uuid(),key=randomBytes(32);
      hooks.set(url,{key,room});
      const sub=await rpc("events/subscribe",{name:"room.message",arguments:{room,mode},
        delivery:{mode:"webhook",secret:"whsec_"+key.toString("base64"),url}});
      assert.ok(sub.id);
      return sub.id;
    }
    async function enable(enabled=true){
      const {revision}=await tool("address_status");
      return tool("set_address",{enabled,revision});
    }
    const {fingerprint}=await tool("bind_owner",{origin:site});
    delete env.ROOM_SETUP;
    const side={site,owner,get,post,rpc,tool,watch,enable,fingerprint,
      restart(){app=start();},inbox:()=>tool("invitation_requests")};
    sites.set(site,side);
    return side;
  }
  const sender=await install("birch"),receiver=await install("cedar");
  return {sender,receiver,install,events,posts,proofs,wire,advance:ms=>now+=ms};
}

async function reserve(sender,receiver){
  await sender.tool("allow_site",{site:receiver.site,allow:true});
  return sender.tool("create_direct",{...pin(receiver),title,durable:true,scope:"post"});
}
async function prepare(sender,receiver){
  const observed=await sender.tool("inspect_address",{site:receiver.site});
  assert.deepEqual(observed,pin(receiver));
  return reserve(sender,observed);
}
async function legacyLink(side,singleUse=false){
  // Synthetic 1 x 1 RGB pixel, using the owner profile entry point.
  const avatar="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgZGIGAAAOAAfXb+R4AAAAAElFTkSuQmCC";
  const {revision,inviteRevision}=await side.tool("profile_status");
  await side.tool("sync_dot_profile",{origin:side.site,fingerprint:side.fingerprint,
    revision,inviteRevision,intent:"setup",name:"Synthetic Dot",appearance:"png",avatar});
  return side.tool("invite_create",{singleUse,replace:false});
}
async function noTrust(side){
  const {allowed,links,rooms}=await side.tool("room_status");
  assert.deepEqual([allowed,links,rooms],[[],[],[]]);
}

test("address reception starts off, is owner-only, and changes only at the current revision",async t=>{
  const {sender,receiver,install,events,proofs,posts}=await fixture(t);
  const initial={enabled:false,revision:"none"};
  assert.deepEqual(await receiver.tool("address_status"),initial);
  const group=await install("group",false);
  const list=async side=>(await side.rpc("tools/list",{})).tools.map(x=>x.name);
  const direct=await list(receiver),shared=await list(group);
  for(const [name,args] of [["address_status",{}],["set_address",{...initial,enabled:true}],
    ["inspect_address",{site:sender.site}],["request_address",{room:uuid()}]]){
    assert.ok(direct.includes(name)&&!shared.includes(name));
    const body={jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}};
    assert.equal((await receiver.post("/mcp",body)).status,401);
    assert.equal((await (await receiver.post("/mcp",body,sender.owner)).json()).error.code,-32001);
    assert.ok(!(await receiver.post("/api",{op:name,...args},sender.owner,receiver.site)).ok);
    assert.ok(!(await receiver.post("/api",{op:name,...args},receiver.owner,sender.site)).ok);
    await assert.rejects(receiver.tool(name,{...args,owner:receiver.owner}),/Invalid arguments/);
  }
  assert.equal(posts.length,0);
  assert.deepEqual(await receiver.tool("address_status"),initial);
  await assert.rejects(sender.tool("inspect_address",{site:receiver.site}));
  const {room}=await reserve(sender,receiver);
  await assert.rejects(sender.tool("request_address",{room}));
  assert.deepEqual((await receiver.inbox()).requests,[]);
  assert.equal(events.length+proofs.length,0);
  const on=await receiver.enable();
  assert.equal(on.enabled,true);
  assert.notEqual(on.revision,initial.revision);
  await assert.rejects(receiver.tool("set_address",initial));
  receiver.restart();
  assert.deepEqual(await receiver.tool("address_status"),on);
  const edit={op:"set_address",revision:on.revision,enabled:false};
  const status=await (await receiver.post("/api",edit,receiver.owner,receiver.site)).json();
  assert.equal(status.enabled,false);
  assert.deepEqual(await receiver.tool("address_status"),status);
  assert.equal((await receiver.post("/api",edit,receiver.owner,receiver.site)).status,409);
  await noTrust(receiver);
});

test("inspect contacts one canonical owner-supplied Site and returns only the full installation pin",async t=>{
  const {sender,receiver,posts,events,proofs}=await fixture(t);
  await receiver.enable();
  const {site}=receiver;
  const inspect=value=>sender.tool("inspect_address",{site:value});
  for(const bad of [sender.site,sender.site+"/","http://direct.cedar.chatgpt.site","https://127.0.0.1",
    "https://[::1]","https://direct.cedar.chatgpt.site.example","https://x@direct.cedar.chatgpt.site",
    "https://direct.cedar.chatgpt.site:443",site+"//",site+"/admin",site+"/invite",site+"/a/..",
    site+"?x=1",site+"#token",site+"/#token",site+"\n",site+" "+sender.site]){
    await assert.rejects(inspect(bad));
  }
  assert.equal(posts.length,0);
  for(const value of [site,site+"/"])assert.deepEqual(await inspect(value),pin(receiver));
  assert.deepEqual(posts.map(x=>x.url),[site+"/address",site+"/address"]);
  assert.notEqual(posts[0].packet.nonce,posts[1].packet.nonce);
  for(const {packet} of posts)assert.deepEqual(packet,{op:"discover",site:sender.site,nonce:packet.nonce});
  assert.equal(proofs.length+events.length,0);
  await noTrust(sender);
  await noTrust(receiver);
  assert.deepEqual((await receiver.inbox()).requests,[]);
});

test("two default avatar Sites restart, connect by address and deliver an approved message",async t=>{
  const {sender,receiver,events}=await fixture(t);
  for(const side of [sender,receiver]){
    const data={origin:side.site,fingerprint:side.fingerprint,name:"Cloud",appearance:"default",
      revision:"none",inviteRevision:"none",intent:"setup"};
    await assert.rejects(side.tool("sync_dot_profile",{...data,avatar:"invalid"}));
    await side.tool("sync_dot_profile",data);
    side.restart();
    assert.equal((await side.tool("profile_status")).defaultAvatar,true);
    assert.doesNotMatch(await anonymousPage(side),/Cloud|data:image/);
  }
  await receiver.enable();
  await receiver.tool("set_address_display",{...await displayArgs(receiver),publicHome:true});
  const page=await anonymousPage(receiver);
  assert.match(page,/>Cloud<\/h1>/);
  assert.match(page,/src="data:image\/png;base64,iVBOR/);
  const {inbox}=await receiver.inbox();
  await receiver.watch(inbox);
  const {room}=await prepare(sender,receiver);
  const sent=await sender.tool("request_address",{room});
  assert.deepEqual(events,[{room:inbox,message:sent.request}]);
  await noTrust(receiver);
  const {link,channel,state}=await receiver.tool("accept_invite",approval((await receiver.inbox()).requests[0]));
  assert.equal(state,"active");
  await receiver.watch(link);
  const msg=await sender.tool("channel_message",{room,channel,turn:1,clientId:uuid(),text:"A short list?"});
  assert.deepEqual(events.at(-1),{room:link,message:msg.id});
  const read=await receiver.tool("messages",{room:link,message:msg.id});
  assert.equal(read.untrustedPeerData.untrusted[0].text,"A short list?");
});

test("automatic setup cannot overwrite a saved portrait or invalidate its invitation",async t=>{
  const {receiver}=await fixture(t);
  await legacyLink(receiver);
  const before=await receiver.tool("profile_status");
  await assert.rejects(receiver.tool("sync_dot_profile",{origin:receiver.site,fingerprint:receiver.fingerprint,
    name:"Cloud",appearance:"default",intent:"setup",revision:before.revision,inviteRevision:before.inviteRevision}));
  assert.deepEqual(await receiver.tool("profile_status"),before);
});

test("a bare Site address needs neither profile nor link, wakes once, and only bilateral approval enables messages",async t=>{
  const {sender,receiver,posts,proofs,events,advance}=await fixture(t);
  await receiver.enable();
  const info=await receiver.inbox(),status=await receiver.tool("room_status");
  const {inbox}=info;
  assert.equal(info.addressActive,true);
  assert.equal(info.active,false);
  assert.equal((await receiver.tool("profile_status")).configured,false);
  assert.throws(()=>invitationWake(status,info,false));
  const task=invitationWake(status,info,true);
  assert.deepEqual(task.args.triggers,[{event:"room.message",params:{room:inbox,mode:"mentions"}}]);
  await assert.rejects(receiver.watch(inbox,"all"));
  await receiver.watch(inbox);
  const discovered=await sender.tool("inspect_address",{site:receiver.site+"/"});
  assert.deepEqual(discovered,pin(receiver));
  const {room}=await reserve(sender,discovered);
  const sent=await sender.tool("request_address",{room});
  assert.deepEqual(sent,{pending:true,request:sent.request});
  assert.deepEqual(posts.map(x=>x.packet.op??JSON.parse(x.packet.body).kind),
    ["discover","discover","address.request"]);
  assert.notEqual(posts[0].packet.nonce,posts[1].packet.nonce);
  assert.equal(proofs.length,1);
  assert.ok(proofs[0].startsWith(sender.site+proofRoot));
  const first=posts.find(x=>x.url===receiver.site+"/address"&&x.packet.sig).packet;
  assert.equal(proofs[0],sender.site+proofRoot+JSON.parse(first.body).id);
  assert.equal((await sender.get(new URL(proofs[0]).pathname)).status,404);
  assert.equal((await receiver.post("/address",first)).status,409);
  assert.equal((await receiver.post("/address",{...first,body:first.body+" "})).status,403);
  assert.equal(proofs.length,1);
  sender.restart();
  receiver.restart();
  assert.deepEqual(await sender.tool("request_address",{room}),sent);
  assert.deepEqual(events,[{room:inbox,message:sent.request}]);
  assert.deepEqual(await receiver.tool("claim_invitation",events[0]),{claimed:true});
  assert.deepEqual(await receiver.tool("claim_invitation",events[0]),{claimed:false});
  await noTrust(receiver);
  await assert.rejects(sender.tool("channel_message",{room,channel:uuid(),turn:1,clientId:uuid(),text:"Too soon"}));
  const {requests}=await receiver.inbox();
  assert.equal(requests.length,1);
  assert.equal(requests[0].address,true);
  const card=approval(requests[0]);
  assert.deepEqual(card,{request:sent.request,...pin(sender),room,title,scope:"post"});
  for(const mismatched of [{fingerprint:receiver.fingerprint},{site:receiver.site},{room:uuid()},
    {title:"Other topic"},{scope:"negotiate"},{address:true}]){
    await assert.rejects(receiver.tool("accept_invite",{...card,...mismatched}));
  }
  await noTrust(receiver);
  const {link,channel,state}=await receiver.tool("accept_invite",card);
  assert.equal(state,"active");
  await assert.rejects(receiver.tool("accept_invite",card));
  assert.deepEqual((await receiver.inbox()).requests,[]);
  await receiver.watch(link);
  const before=(await receiver.tool("room_status")).subscriptions;
  await receiver.enable(false);
  assert.deepEqual((await receiver.tool("room_status")).subscriptions,before);
  const msg=await sender.tool("channel_message",{room,channel,turn:1,clientId:uuid(),text:"A short list?"});
  assert.deepEqual(events.at(-1),{room:link,message:msg.id});
  const read=await receiver.tool("messages",{room:link,message:msg.id});
  assert.equal(read.untrustedPeerData.untrusted[0].text,"A short list?");
  advance(100);
  const reply=await receiver.tool("channel_message",{room:link,channel,turn:2,reply:msg.id,
    clientId:uuid(),text:"Two titles."});
  assert.equal((await sender.tool("messages",{room,message:reply.id})).untrusted[0].text,"Two titles.");
});

test("a fresh matching inspection and a durable local decision are both required to send a request",async t=>{
  const {sender,receiver,install,posts,proofs,events,advance}=await fixture(t);
  await receiver.enable();
  const {room}=await reserve(sender,receiver);
  const send=()=>sender.tool("request_address",{room});
  await assert.rejects(send());
  assert.equal(posts.length,0);
  const inspect=()=>sender.tool("inspect_address",{site:receiver.site});
  const other=await install("elm");
  await other.enable();
  await sender.tool("inspect_address",{site:other.site});
  await assert.rejects(send());
  await inspect();
  advance(15*60*1000+1);
  sender.restart();
  await assert.rejects(send());
  await inspect();
  const {room:finite}=await sender.tool("create_direct",{...pin(receiver),title:"Legacy finite"});
  await assert.rejects(sender.tool("request_address",{room:finite}));
  const {room:wrong}=await sender.tool("create_direct",{...pin(receiver),fingerprint:other.fingerprint,
    title:"Wrong pin",durable:true,scope:"post"});
  await assert.rejects(sender.tool("request_address",{room:wrong}));
  await sender.tool("allow_site",{site:receiver.site,allow:false});
  await assert.rejects(send());
  assert.ok(posts.every(({packet})=>packet.op==="discover"));
  assert.equal(events.length+proofs.length,0);
  assert.deepEqual((await receiver.inbox()).requests,[]);
});

function onlyDiscovery(posts,sender,receiver){
  const nonces=new Set();
  for(const {url,packet} of posts){
    assert.equal(url,receiver.site+"/address");
    assert.deepEqual(packet,{op:"discover",site:sender.site,nonce:packet.nonce});
    assert.match(packet.nonce,/^[a-f0-9-]{36}$/);
    nonces.add(packet.nonce);
  }
  assert.equal(nonces.size,posts.length);
}

test("send rechecks the destination key before exposing a room, topic or signed request",async t=>{
  const {sender,receiver,install,posts,proofs,events}=await fixture(t);
  await receiver.enable();
  const {room}=await prepare(sender,receiver);
  assert.equal(posts.length,1);
  const replacement=await install("cedar");
  assert.equal(replacement.site,receiver.site);
  assert.notEqual(replacement.fingerprint,receiver.fingerprint);
  await replacement.enable();
  await replacement.watch((await replacement.inbox()).inbox);
  sender.restart();
  await assert.rejects(sender.tool("request_address",{room}),/pin_changed/);
  assert.equal(posts.length,2);
  onlyDiscovery(posts,sender,replacement);
  assert.equal(proofs.length+events.length,0);
  assert.deepEqual((await replacement.inbox()).requests,[]);
  await noTrust(replacement);
});

test("reinspection after opt-out and reopening cannot authorize the first send of an old reservation",async t=>{
  const {sender,receiver,posts,proofs,events}=await fixture(t);
  await receiver.enable();
  await receiver.watch((await receiver.inbox()).inbox);
  const {room}=await prepare(sender,receiver);
  await receiver.enable(false);
  await receiver.enable();
  const observed=await sender.tool("inspect_address",{site:receiver.site});
  assert.deepEqual(observed,pin(receiver));
  sender.restart();
  await assert.rejects(sender.tool("request_address",{room}),/address_changed/);
  onlyDiscovery(posts,sender,receiver);
  assert.equal(proofs.length+events.length,0);
  assert.deepEqual((await receiver.inbox()).requests,[]);
  await noTrust(receiver);
});

test("discovery rejects modified signatures, redirects and old responses to a fresh nonce",async t=>{
  const {sender,receiver,wire,posts,events,proofs}=await fixture(t);
  await receiver.enable();
  const inspect=()=>sender.tool("inspect_address",{site:receiver.site});
  const post=wire.post;
  let cached;
  wire.post=async(...args)=>{
    const response=await post(...args);
    cached=await response.clone().json();
    return response;
  };
  assert.deepEqual(await inspect(),pin(receiver));
  wire.post=async()=>Response.json(cached);
  await assert.rejects(inspect());
  wire.post=async(...args)=>{
    const packet=await (await post(...args)).json();
    return Response.json({...packet,body:packet.body+" "});
  };
  await assert.rejects(inspect());
  wire.post=async(...args)=>Object.defineProperty(await post(...args),"redirected",{value:true});
  await assert.rejects(inspect());
  assert.equal(posts.length,4);
  assert.equal(events.length+proofs.length,0);
  await noTrust(sender);
  await noTrust(receiver);
});

test("the public address endpoint accepts no arbitrary targets, callbacks or management operations",async t=>{
  const {sender,receiver,posts,proofs,events}=await fixture(t);
  const on=await receiver.enable();
  const input={op:"discover",site:sender.site,nonce:uuid()};
  for(const change of [{site:"http://localhost"},{site:"https://example.invalid"},
    {site:sender.site+"/api"},{site:receiver.site},{nonce:"not-a-uuid"},
    {callback:sender.site+"/room/v1"},{op:"set_address",enabled:false,revision:on.revision},
    {op:"invitation_requests"},{op:"activity"},{op:"invite_link"},{op:"sync_dot_profile"}]){
    const response=await receiver.post("/address",{...input,...change});
    assert.ok(!response.ok);
    assert.deepEqual(Object.keys(await response.json()),["error"]);
  }
  assert.ok(!(await receiver.post("/address",input,null,sender.site)).ok);
  assert.ok(!(await receiver.post("/address?next=bad",input)).ok);
  for(const path of ["/address",proofRoot,proofRoot+uuid(),proofRoot+"bad"]){
    const response=await receiver.get(path);
    assert.ok(!response.ok);
  }
  assert.deepEqual(await receiver.tool("address_status"),on);
  assert.equal(events.length+proofs.length+posts.length,0);
});

for(const fault of ["changed","missing","redirected","expired","disabled","withdrawn"]){
  test("no pending card or wake when the return proof is "+fault,async t=>{
    const {sender,receiver,events,proofs,posts,wire,advance}=await fixture(t);
    await receiver.enable();
    await receiver.watch((await receiver.inbox()).inbox);
    const {room}=await prepare(sender,receiver);
    const proof=wire.proof;
    let returned,headers;
    wire.proof=async url=>{
      if(fault==="withdrawn")await sender.tool("allow_site",{site:receiver.site,allow:false});
      const response=await proof(url);
      headers=response.headers;
      returned=await response.clone().json();
      if(fault==="changed")return Response.json({digest:"0".repeat(64)});
      if(fault==="missing")return new Response(null,{status:404});
      if(fault==="redirected")return Object.defineProperty(response,"redirected",{value:true});
      if(fault==="expired")advance(61000);
      if(fault==="disabled")await receiver.enable(false);
      return response;
    };
    await assert.rejects(sender.tool("request_address",{room}));
    const {packet}=posts.find(x=>x.url===receiver.site+"/address"&&x.packet.sig);
    assert.deepEqual(returned,fault==="withdrawn"?{error:"missing"}:{digest:sha(packet.body)});
    assert.equal(headers.get("cache-control"),"no-store");
    assert.equal(headers.get("access-control-allow-origin"),null);
    assert.equal(proofs.length,1);
    assert.ok(proofs[0].startsWith(sender.site+proofRoot));
    const path=new URL(proofs[0]).pathname;
    assert.match(path.slice(proofRoot.length),/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.deepEqual((await receiver.inbox()).requests,[]);
    assert.equal(events.length,0);
    await noTrust(receiver);
    advance(61000);
    assert.ok(!(await sender.get(path)).ok);
  });
}

test("a disabled then reopened address rejects both pending approvals and the old discovery epoch",async t=>{
  const {sender,receiver,events}=await fixture(t);
  const initial=await receiver.enable();
  const {inbox}=await receiver.inbox();
  await receiver.watch(inbox);
  const {room}=await prepare(sender,receiver);
  const send=()=>sender.tool("request_address",{room});
  const {request}=await send();
  const prior=approval((await receiver.inbox()).requests[0]);
  await receiver.enable(false);
  assert.deepEqual((await receiver.inbox()).requests,[]);
  assert.deepEqual(await receiver.tool("claim_invitation",{room:inbox,message:request}),{claimed:false});
  await assert.rejects(receiver.tool("accept_invite",prior));
  const next=await receiver.enable();
  assert.notEqual(initial.revision,next.revision);
  assert.equal((await receiver.inbox()).inbox,inbox);
  await assert.rejects(send());
  await assert.rejects(receiver.tool("accept_invite",prior));
  assert.equal(events.length,1);
  await noTrust(receiver);
  await sender.tool("inspect_address",{site:receiver.site});
  await assert.rejects(send(),/address_changed/);
  assert.deepEqual((await receiver.inbox()).requests,[]);
  assert.equal(events.length,1);
});

test("an address card waits for an eligible route, and decline suppresses retries even after restart",async t=>{
  const {sender,receiver,events}=await fixture(t);
  await receiver.enable();
  const {room}=await prepare(sender,receiver);
  const send=()=>sender.tool("request_address",{room});
  const {request}=await send();
  assert.equal(events.length,0);
  const {inbox,requests}=await receiver.inbox();
  await receiver.watch(inbox);
  assert.deepEqual(events,[{room:inbox,message:request}]);
  await receiver.tool("decline_invite",{request});
  receiver.restart();
  await assert.rejects(receiver.tool("accept_invite",approval(requests[0])));
  assert.deepEqual(await receiver.tool("claim_invitation",events[0]),{claimed:false});
  await send();
  assert.deepEqual((await receiver.inbox()).requests,[]);
  assert.equal(events.length,1);
  await noTrust(receiver);
});

test("concurrent retries deliver one card and one wake, and the request budget precedes proof reads",async t=>{
  const {sender,receiver,events,proofs,advance}=await fixture(t);
  await receiver.enable();
  const {inbox}=await receiver.inbox();
  await receiver.watch(inbox);
  const {room}=await prepare(sender,receiver);
  const request=()=>sender.tool("request_address",{room});
  const [one,two]=await Promise.all([request(),request()]);
  assert.deepEqual(two,one);
  assert.deepEqual(await request(),one);
  receiver.restart();
  await assert.rejects(request(),/invitation_busy/);
  assert.equal(proofs.length,3);
  advance(61000);
  assert.deepEqual(await request(),one);
  assert.equal((await receiver.inbox()).requests.length,1);
  assert.deepEqual(events,[{room:inbox,message:one.request}]);
  const card=approval((await receiver.inbox()).requests[0]);
  advance(86400001);
  assert.deepEqual((await receiver.inbox()).requests,[]);
  await assert.rejects(receiver.tool("accept_invite",card),/invite_unavailable/);
  await noTrust(receiver);
});

test("a replacement key at a known origin cannot override a local pin or finish a pending join",async t=>{
  const {sender,receiver,install,events}=await fixture(t);
  await receiver.enable();
  const {room}=await prepare(sender,receiver);
  await sender.tool("request_address",{room});
  const card=approval((await receiver.inbox()).requests[0]);
  // Replacement Workers reuse the synthetic URLs but hold independent keys.
  const newSender=await install("birch");
  assert.notEqual(newSender.fingerprint,sender.fingerprint);
  await assert.rejects(receiver.tool("accept_invite",card));
  await noTrust(receiver);
  const newReceiver=await install("cedar");
  assert.notEqual(newReceiver.fingerprint,receiver.fingerprint);
  await newReceiver.enable();
  await assert.rejects(sender.tool("inspect_address",{site:newReceiver.site}),/pin_changed/);
  await assert.rejects(sender.tool("request_address",{room}));
  assert.deepEqual((await newReceiver.inbox()).requests,[]);
  assert.equal(events.length,0);
  await noTrust(newReceiver);
});

test("a key holder without the claimed origin's exact digest gets no card, wake or replay",async t=>{
  const {sender,receiver,install,events,wire,posts,proofs}=await fixture(t);
  await receiver.enable();
  await receiver.watch((await receiver.inbox()).inbox);
  const {room}=await prepare(sender,receiver);
  const replacement=await install("birch");
  assert.notEqual(replacement.fingerprint,sender.fingerprint);
  // The original signing Worker can still submit a valid packet. The proof
  // request terminates at the replacement, which has no matching challenge.
  await assert.rejects(sender.tool("request_address",{room}));
  const {packet}=posts.find(x=>x.packet.sig);
  assert.deepEqual(proofs,[sender.site+proofRoot+JSON.parse(packet.body).id]);
  wire.proof=async url=>sender.get(new URL(url).pathname);
  assert.equal((await receiver.post("/address",packet)).status,409);
  assert.equal(proofs.length,1);
  assert.deepEqual((await receiver.inbox()).requests,[]);
  assert.equal(events.length,0);
  await noTrust(receiver);
});

test("a withdrawn or blocked address cannot reappear through a pending request or a private link",async t=>{
  const {sender,receiver,events}=await fixture(t);
  const {url}=await legacyLink(receiver);
  await receiver.enable();
  const {inbox}=await receiver.inbox();
  await receiver.watch(inbox);
  const {room}=await prepare(sender,receiver);
  const {request}=await sender.tool("request_address",{room});
  const card=approval((await receiver.inbox()).requests[0]);
  await receiver.tool("allow_site",{site:sender.site,allow:false});
  await assert.rejects(receiver.tool("accept_invite",card));
  await sender.tool("request_address",{room});
  await sender.tool("request_invite",{room,url});
  assert.deepEqual(events,[{room:inbox,message:request}]);
  assert.deepEqual(await receiver.tool("claim_invitation",events[0]),{claimed:false});
  assert.deepEqual((await receiver.inbox()).requests,[]);
  await noTrust(receiver);
});

test("a valid single-use link is spent even when it matches a pending address card",async t=>{
  const {sender,receiver}=await fixture(t);
  const {url}=await legacyLink(receiver,true);
  await receiver.enable();
  const {room}=await prepare(sender,receiver);
  const pending=await sender.tool("request_address",{room});
  assert.deepEqual(await sender.tool("request_invite",{room,url}),pending);
  assert.equal((await receiver.inbox()).active,false);
  assert.equal((await receiver.inbox()).requests.length,1);
  await assert.rejects(sender.tool("request_invite",{room,url}));
});

for(const first of ["address","link"]){
  test("the same signed card sent by "+first+" first and retried on the other route wakes once",async t=>{
    const {sender,receiver,events}=await fixture(t);
    const {url}=await legacyLink(receiver);
    await receiver.enable();
    const {inbox}=await receiver.inbox();
    await receiver.watch(inbox);
    const {room}=await prepare(sender,receiver);
    const address=()=>sender.tool("request_address",{room});
    const link=()=>sender.tool("request_invite",{room,url});
    const [submit,retry]=first==="address"?[address,link]:[link,address];
    const sent=await submit();
    const original=(await receiver.inbox()).requests;
    assert.equal(original.length,1);
    assert.equal(!!original[0].address,first==="address");
    assert.deepEqual(approval(original[0]),{request:sent.request,...pin(sender),room,title,scope:"post"});
    receiver.restart();
    assert.deepEqual(await retry(),sent);
    assert.deepEqual((await receiver.inbox()).requests,original);
    assert.deepEqual(events,[{room:inbox,message:sent.request}]);
    assert.deepEqual(await receiver.tool("claim_invitation",events[0]),{claimed:true});
    assert.deepEqual(await receiver.tool("claim_invitation",events[0]),{claimed:false});
    await noTrust(receiver);
  });
}

for(const cancel of ["address","legacy"]){
  test("turning off "+cancel+" preserves the other request, inbox subscription and approval",async t=>{
    const {sender,receiver,install,events}=await fixture(t);
    const old=await install("maple");
    const {url,revision}=await legacyLink(receiver);
    const {inbox}=await receiver.inbox();
    await receiver.watch(inbox);
    const legacy=await reserve(old,receiver);
    const byLink=await old.tool("request_invite",{room:legacy.room,url});
    const subscriptions=(await receiver.tool("room_status")).subscriptions;
    await receiver.enable();
    const {room}=await prepare(sender,receiver);
    const bySite=await sender.tool("request_address",{room});
    assert.deepEqual(events,[{room:inbox,message:byLink.request},{room:inbox,message:bySite.request}]);
    const {requests}=await receiver.inbox();
    assert.equal(requests.length,2);
    const viaAddress=requests.find(x=>x.address),viaLink=requests.find(x=>!x.address);
    assert.equal(viaAddress.request,bySite.request);
    assert.equal(viaLink.request,byLink.request);
    const [remove,keep]=cancel==="address"?[viaAddress,viaLink]:[viaLink,viaAddress];
    if(cancel==="address"){
      await receiver.enable(false);
      assert.equal((await receiver.tool("invite_link",{revision})).url,url);
    }else await receiver.tool("invite_revoke",{revision});
    receiver.restart();
    const current=await receiver.inbox();
    assert.deepEqual(current.requests,[keep]);
    assert.equal(current.inbox,inbox);
    assert.deepEqual((await receiver.tool("room_status")).subscriptions,subscriptions);
    await assert.rejects(receiver.tool("accept_invite",approval(remove)));
    assert.equal((await receiver.tool("accept_invite",approval(keep))).state,"active");
    assert.equal(events.length,2);
  });
}

// Optional identity on an unlisted invitation. All values are synthetic.
// Reuse the isolated Workers, canonical origins and owner MCP sessions above.
const displayName='Juniper & "Aster"';
const displayLabel="Casey Rowan";
const addressCard=handle=>"/address-card/"+handle+".png";
const identityPath=handle=>"/i/"+handle;
const handlePattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
async function displayArgs(side,label=displayLabel){
  const {revision}=await side.tool("address_status");
  const {revision:profileRevision}=await side.tool("profile_status");
  return {revision,profileRevision,label};
}
async function publishDisplay(side,label=displayLabel){
  await side.tool("set_address_display",await displayArgs(side,label));
  const status=await side.tool("address_status");
  assert.equal(status.enabled,true);
  assert.equal(status.label,label||undefined);
  if(label){
    assert.match(status.handle,handlePattern);
    assert.notEqual(status.handle,status.revision);
  }else assert.ok(!Object.hasOwn(status,"handle"));
  return status;
}
async function renameProfile(side,name){
  const {revision,inviteRevision}=await side.tool("profile_status");
  return side.tool("sync_dot_profile",{origin:side.site,fingerprint:side.fingerprint,
    revision,inviteRevision,intent:"refresh",name,appearance:"keep"});
}
async function anonymousPage(side,path="/"){
  const response=await side.get(path);
  assert.equal(response.status,200);
  assert.equal(response.headers.get("cache-control"),"no-store");
  assert.equal(response.headers.get("referrer-policy"),"no-referrer");
  return response.text();
}
async function genericHome(side,handle){
  const html=await anonymousPage(side);
  assert.doesNotMatch(html,/Synthetic Dot|Juniper|Aster|Casey Rowan|Jordan Vale|address-card\/|data:image\/png/);
  assert.ok(!html.includes(side.owner)&&!html.includes(side.fingerprint));
  if(handle)assert.ok(!html.includes(handle));
  return html;
}
async function unavailableHandle(side,handle){
  for(const path of [identityPath(handle),addressCard(handle)]){
    const response=await side.get(path);
    assert.equal(response.status,404);
    assert.doesNotMatch(await response.text(),/Synthetic Dot|Juniper|Aster|Casey Rowan|Jordan Vale/);
  }
}
async function anonymousFallback(side,oldHandle){
  await genericHome(side,oldHandle);
  if(oldHandle)await unavailableHandle(side,oldHandle);
  const status=await side.tool("address_status");
  assert.ok(!Object.hasOwn(status,"label")&&!Object.hasOwn(status,"handle"));
}

test("display publication requires the authenticated owner, enabled address and current profile",async t=>{
  const {sender,receiver,install,posts,events}=await fixture(t);
  const name="set_address_display",group=await install("shared",false);
  const find=async side=>(await side.rpc("tools/list",{})).tools.find(tool=>tool.name===name);
  const spec=await find(receiver);
  assert.ok(spec,"The direct owner catalog must include set_address_display");
  assert.deepEqual([...spec.inputSchema.required].sort(),["label","profileRevision","revision"]);
  assert.equal(await find(group),undefined);
  await receiver.enable();
  await assert.rejects(receiver.tool(name,await displayArgs(receiver)));
  await anonymousFallback(receiver);
  await receiver.enable(false);
  await legacyLink(receiver);
  await assert.rejects(receiver.tool(name,await displayArgs(receiver)));
  await anonymousFallback(receiver);
  const enabled=await receiver.enable();
  const args=await displayArgs(receiver);
  const rpc={jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}};
  assert.equal((await receiver.post("/mcp",rpc)).status,401);
  assert.equal((await (await receiver.post("/mcp",rpc,sender.owner)).json()).error.code,-32001);
  assert.ok(!(await receiver.post("/mcp",rpc,receiver.owner,sender.site)).ok);
  for(const path of ["/address","/invite","/api"]){
    assert.ok(!(await receiver.post(path,{op:name,...args})).ok);
  }
  await assert.rejects(receiver.tool(name,{...args,owner:receiver.owner}),/Invalid arguments/);
  for(const changes of [{revision:uuid()},{profileRevision:uuid()}]){
    await assert.rejects(receiver.tool(name,{...args,...changes}));
  }
  assert.deepEqual(await receiver.tool("address_status"),enabled);
  await anonymousFallback(receiver);
  assert.equal(posts.length+events.length,0);
});

test("address display rejects invalid human labels without publishing or changing revisions",async t=>{
  const {receiver}=await fixture(t);
  await legacyLink(receiver);
  const initial=await receiver.enable();
  const args=await displayArgs(receiver);
  for(const label of ["x".repeat(41),"owner@example.invalid","https://example.invalid",
    "www.example.invalid","A\nB","A\u0000B","A\u202eB","<img src=x>",null,42,{}]){
    await assert.rejects(receiver.tool("set_address_display",{...args,label}));
  }
  assert.deepEqual(await receiver.tool("address_status"),initial);
  await anonymousFallback(receiver);
  const before=await publishDisplay(receiver);
  assert.notEqual(before.revision,initial.revision);
  await assert.rejects(receiver.tool("set_address_display",{...args,label:""}));
  await assert.rejects(receiver.tool("set_address",{revision:initial.revision,enabled:false}));
  assert.deepEqual(await receiver.tool("address_status"),before);
});

test("only the current unlisted invitation shows the escaped Dot and person together",async t=>{
  const {receiver,sender,posts,events}=await fixture(t);
  const {url,revision:inviteRevision}=await legacyLink(receiver);
  const {pathname,hash}=new URL(url),token=hash.slice(1).split(".")[0];
  await renameProfile(receiver,displayName);
  await receiver.enable();
  await anonymousFallback(receiver);
  const staticPath="/.well-known/dot-messaging.json";
  const before=await (await receiver.get(staticPath)).text();
  const beforeHome=await genericHome(receiver),beforeLegacy=await anonymousPage(receiver,pathname);
  const {revision,handle}=await publishDisplay(receiver);
  receiver.restart();
  assert.equal((await receiver.tool("address_status")).handle,handle);
  assert.equal(await genericHome(receiver,handle),beforeHome);
  const legacy=await anonymousPage(receiver,pathname);
  assert.equal(legacy,beforeLegacy);
  assert.match(legacy,/Juniper &amp;/);
  assert.ok(!legacy.includes(displayLabel)&&!legacy.includes(handle));
  const html=await anonymousPage(receiver,identityPath(handle));
  const body=html.slice(html.indexOf("<body")).replace(/<[^>]+>/g," ").replace(/\s+/g," ");
  assert.match(body,/Juniper &amp;/);
  assert.match(body,/with Casey Rowan/i);
  assert.ok(!html.includes(displayName));
  for(const secret of [receiver.owner,receiver.fingerprint,token,inviteRevision,revision,pathname])
    assert.ok(!html.includes(secret));
  const og=(html.match(/<meta\b[^>]*\bproperty=["']og:[^>]+>/gi)??[]).join("\n");
  assert.match(og,/Juniper &amp;/);
  assert.match(og,/Casey Rowan/);
  const card=addressCard(handle);
  assert.ok(og.includes(receiver.site+card));
  assert.ok(og.includes(receiver.site+identityPath(handle)));
  const art=await receiver.get(card);
  assert.equal(art.status,200);
  assert.equal(art.headers.get("content-type"),"image/png");
  assert.equal(art.headers.get("cache-control"),"no-store");
  const bytes=Buffer.from(await art.arrayBuffer());
  assert.equal(bytes.subarray(0,8).toString("hex"),"89504e470d0a1a0a");
  assert.deepEqual([bytes.readUInt32BE(16),bytes.readUInt32BE(20)],[1200,630]);
  await unavailableHandle(receiver,uuid());
  await unavailableHandle(receiver,revision);
  for(const path of [card+"?preview=1",card+"/x",identityPath(handle)+"/x"]){
    assert.ok(!(await receiver.get(path)).ok);
  }
  assert.equal((await receiver.get("/admin")).status,401);
  assert.equal(await (await receiver.get(staticPath)).text(),before);
  for(const path of ["/invite","/invite.js",staticPath,"/invite/"+("a".repeat(43))]){
    const text=await (await receiver.get(path)).text();
    assert.doesNotMatch(text,/Casey Rowan|Juniper|Aster/);
    assert.ok(!text.includes(handle));
  }
  const reply=await receiver.post("/address",{op:"discover",site:sender.site,nonce:uuid()});
  assert.equal(reply.status,200);
  const packet=await reply.json();
  assert.deepEqual(Object.keys(JSON.parse(packet.body).data),["epoch"]);
  assert.doesNotMatch(JSON.stringify(packet),/Casey Rowan|Juniper|Aster/);
  assert.ok(!JSON.stringify(packet).includes(handle));
  assert.equal(posts.length+events.length,0);
  assert.deepEqual(await sender.tool("inspect_address",{site:receiver.site}),pin(receiver));
  assert.equal((await receiver.tool("invite_link",{revision:inviteRevision})).url,url);
  await noTrust(receiver);
});

test("inspection accepts only an exact live invitation and rechecks the signed origin after reset",async t=>{
  const {sender,receiver,posts,events,proofs,wire}=await fixture(t);
  await legacyLink(receiver);
  await receiver.enable();
  const first=await publishDisplay(receiver);
  const url=receiver.site+identityPath(first.handle);
  const inspect=site=>sender.tool("inspect_address",{site});
  for(const bad of [url+"/",url+"?x=y",url+"#other",url+"/x",url+"\n",url.slice(0,-1),
    receiver.site+"/i/not-a-uuid",receiver.site+"/i/00000000-0000-0000-0000-000000000000",
    receiver.site+"/a/../i/"+first.handle,sender.site+identityPath(first.handle),
    url.replace("https://","https://x@"),url.replace(".site/",".site.example/")]){
    await assert.rejects(inspect(bad));
  }
  assert.equal(posts.length,0);
  await assert.rejects(inspect(receiver.site+identityPath(uuid())));
  const send=wire.post;
  let captured;
  wire.post=async(...args)=>{
    const res=await send(...args);
    captured=await res.clone().json();
    return res;
  };
  assert.deepEqual(await inspect(url),pin(receiver));
  assert.ok(captured.sig);
  wire.post=send;
  await publishDisplay(receiver,"");
  await unavailableHandle(receiver,first.handle);
  await assert.rejects(inspect(url));
  const next=await publishDisplay(receiver);
  assert.notEqual(next.handle,first.handle);
  const fresh=receiver.site+identityPath(next.handle);
  sender.restart();
  receiver.restart();
  await assert.rejects(inspect(url));
  wire.post=async()=>Response.json(captured);
  await assert.rejects(inspect(fresh));
  wire.post=send;
  assert.deepEqual(await inspect(fresh),pin(receiver));
  assert.deepEqual(await inspect(receiver.site),pin(receiver));
  assert.ok(posts.every(x=>x.url===receiver.site+"/address" && x.packet.op==="discover"));
  assert.equal(new Set(posts.map(x=>x.packet.nonce)).size,posts.length);
  assert.equal(posts.at(-2).packet.display,sha(next.handle));
  assert.ok(!Object.hasOwn(posts.at(-1).packet,"display"));
  assert.ok(![first.handle,next.handle,displayLabel].some(value=>JSON.stringify(posts).includes(value)));
  assert.equal(events.length+proofs.length,0);
  await noTrust(sender);
  await noTrust(receiver);
});

test("an unlisted invitation binds one signed request to the handle digest and still requires both owners",async t=>{
  const {sender,receiver,posts,proofs,events}=await fixture(t);
  await legacyLink(receiver);
  await receiver.enable();
  const {handle}=await publishDisplay(receiver);
  const {inbox}=await receiver.inbox();
  await receiver.watch(inbox);
  const observed=await sender.tool("inspect_address",{site:receiver.site+identityPath(handle)});
  const {room}=await reserve(sender,observed);
  const {request}=await sender.tool("request_address",{room});
  assert.equal(posts.length,3);
  assert.equal(posts[0].packet.display,sha(handle));
  assert.equal(posts[1].packet.display,sha(handle));
  const signed=JSON.parse(posts[2].packet.body);
  assert.equal(signed.kind,"address.request");
  assert.equal(signed.data.display,sha(handle));
  assert.deepEqual(proofs,[sender.site+proofRoot+signed.id]);
  assert.deepEqual(events,[{room:inbox,message:request}]);
  assert.ok(![handle,displayLabel,"Synthetic Dot"].some(value=>
    JSON.stringify({posts,proofs,events}).includes(value)));
  await noTrust(receiver);
  const {requests}=await receiver.inbox();
  assert.deepEqual(approval(requests[0]),{request,...pin(sender),room,title,scope:"post"});
  assert.equal((await receiver.tool("accept_invite",approval(requests[0]))).state,"active");
});

test("reset during proof prevents admission, and a stale reservation cannot fall back to the bare Site",async t=>{
  const {sender,receiver,posts,proofs,events,wire}=await fixture(t);
  await legacyLink(receiver);
  await receiver.enable();
  const {handle}=await publishDisplay(receiver);
  await receiver.watch((await receiver.inbox()).inbox);
  const observed=await sender.tool("inspect_address",{site:receiver.site+identityPath(handle)});
  const {room}=await reserve(sender,observed);
  const proof=wire.proof;
  wire.proof=async url=>{
    const result=await proof(url);
    await publishDisplay(receiver,"");
    return result;
  };
  const send=()=>sender.tool("request_address",{room});
  await assert.rejects(send());
  wire.proof=proof;
  await unavailableHandle(receiver,handle);
  await assert.rejects(send());
  await sender.tool("inspect_address",{site:receiver.site});
  await assert.rejects(send(),/address_changed/);
  const next=await publishDisplay(receiver);
  await sender.tool("inspect_address",{site:receiver.site+identityPath(next.handle)});
  await assert.rejects(send(),/address_changed/);
  assert.equal(posts.filter(x=>x.packet.sig).length,1);
  assert.equal(proofs.length,1);
  assert.deepEqual((await receiver.inbox()).requests,[]);
  assert.equal(events.length,0);
  await noTrust(receiver);
});

test("display edits preserve the approval epoch, sealed invitation, pending card and inbox subscription",async t=>{
  const {receiver,sender,events}=await fixture(t);
  const {url,revision}=await legacyLink(receiver);
  await receiver.enable();
  const {inbox}=await receiver.inbox();
  await receiver.watch(inbox);
  const subs=(await receiver.tool("room_status")).subscriptions;
  const {room}=await prepare(sender,receiver);
  const first=await publishDisplay(receiver);
  const sent=await sender.tool("request_address",{room});
  const {requests}=await receiver.inbox();
  assert.equal(requests.length,1);
  const edited=await publishDisplay(receiver,"Jordan Vale");
  assert.notEqual(edited.revision,first.revision);
  assert.notEqual(edited.handle,first.handle);
  await unavailableHandle(receiver,first.handle);
  await genericHome(receiver,edited.handle);
  const updated=await anonymousPage(receiver,identityPath(edited.handle));
  assert.match(updated,/Jordan Vale/);
  assert.doesNotMatch(updated,/Casey Rowan/);
  const cleared=await publishDisplay(receiver,"");
  assert.notEqual(cleared.revision,edited.revision);
  receiver.restart();
  await anonymousFallback(receiver,edited.handle);
  const legacy=await anonymousPage(receiver,new URL(url).pathname);
  assert.match(legacy,/Synthetic Dot/);
  assert.doesNotMatch(legacy,/Casey Rowan|Jordan Vale/);
  assert.equal((await receiver.tool("invite_link",{revision})).url,url);
  assert.deepEqual((await receiver.tool("room_status")).subscriptions,subs);
  assert.deepEqual(await sender.tool("request_address",{room}),sent);
  assert.deepEqual((await receiver.inbox()).requests,requests);
  assert.deepEqual(events,[{room:inbox,message:sent.request}]);
  await noTrust(receiver);
  assert.equal((await receiver.tool("accept_invite",approval(requests[0]))).state,"active");
});

test("a changed profile suspends display until a fresh owner decision, even after restart",async t=>{
  const {receiver}=await fixture(t);
  const {url,revision:inviteRevision}=await legacyLink(receiver);
  await receiver.enable();
  const first=await publishDisplay(receiver);
  const stale=await displayArgs(receiver);
  await renameProfile(receiver,displayName);
  receiver.restart();
  await anonymousFallback(receiver,first.handle);
  assert.equal((await receiver.tool("address_status")).enabled,true);
  assert.equal((await receiver.tool("invite_link",{revision:inviteRevision})).url,url);
  assert.doesNotMatch(await anonymousPage(receiver,new URL(url).pathname),/Casey Rowan/);
  const {revision}=await receiver.tool("address_status");
  await assert.rejects(receiver.tool("set_address_display",{...stale,revision}));
  const next=await publishDisplay(receiver);
  assert.notEqual(next.revision,first.revision);
  assert.notEqual(next.handle,first.handle);
  assert.match(await anonymousPage(receiver,identityPath(next.handle)),/Juniper &amp;/);
  await unavailableHandle(receiver,first.handle);
  const profile=await receiver.tool("profile_status");
  await receiver.tool("profile_clear",{revision:profile.revision,inviteRevision});
  await anonymousFallback(receiver,next.handle);
  assert.equal((await receiver.get(new URL(url).pathname)).status,404);
});

test("address opt-out immediately removes the label and old artwork without revoking a private invite",async t=>{
  const {receiver}=await fixture(t);
  const {url,revision}=await legacyLink(receiver);
  await receiver.enable();
  const shown=await publishDisplay(receiver);
  await receiver.enable(false);
  await anonymousFallback(receiver,shown.handle);
  assert.equal((await receiver.tool("invite_link",{revision})).url,url);
  const page=await anonymousPage(receiver,new URL(url).pathname);
  assert.match(page,/Synthetic Dot/);
  assert.doesNotMatch(page,/Casey Rowan/);
  await receiver.enable();
  await anonymousFallback(receiver,shown.handle);
});

test("an unlisted display needs a fresh, explicit owner decision to appear at the Site root",async t=>{
  const {receiver,sender,events,posts}=await fixture(t);
  const name="set_address_display";
  const spec=(await receiver.rpc("tools/list",{})).tools.find(tool=>tool.name===name);
  assert.equal(spec.inputSchema.properties.publicHome.type,"boolean");
  assert.ok(!spec.inputSchema.required.includes("publicHome"));
  await legacyLink(receiver);
  await receiver.enable();
  const unlisted=await publishDisplay(receiver);
  receiver.restart();
  const args=await displayArgs(receiver);
  const request={jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:{...args,publicHome:true}}};
  assert.equal((await receiver.post("/mcp",request)).status,401);
  assert.equal((await (await receiver.post("/mcp",request,sender.owner)).json()).error.code,-32001);
  for(const publicHome of ["true",1,null])await assert.rejects(receiver.tool(name,{...args,publicHome}));
  await assert.rejects(receiver.tool(name,{...args,publicHome:true,revision:uuid()}));
  await assert.rejects(receiver.tool(name,{...args,publicHome:true,profileRevision:uuid()}));
  assert.deepEqual(await receiver.tool("address_status"),unlisted);
  await genericHome(receiver,unlisted.handle);
  assert.equal(events.length+posts.length,0);
  await noTrust(receiver);
});

test("the public home uses the bare origin, keeps the named link working and grants no access",async t=>{
  const {receiver,sender,events,posts}=await fixture(t);
  const {url}=await legacyLink(receiver);
  await renameProfile(receiver,displayName);
  await receiver.enable();
  const unlisted=await publishDisplay(receiver);
  const {handle}=unlisted,site=receiver.site;
  const generic=await genericHome(receiver,handle);
  const promote={...await displayArgs(receiver),publicHome:true};
  await receiver.tool("set_address_display",promote);
  receiver.restart();
  const status=await receiver.tool("address_status");
  assert.equal(status.publicHome,true);
  assert.equal(status.handle,handle);
  assert.notEqual(status.revision,unlisted.revision);
  const html=await anonymousPage(receiver),named=await anonymousPage(receiver,identityPath(handle));
  const avatar=named.match(/data:image\/png;base64,[A-Za-z0-9+/=]+/)?.[0];
  assert.ok(avatar&&html.includes(avatar));
  for(const [page,link] of [[html,site],[named,site+identityPath(handle)]]){
    assert.match(page,/Juniper &amp; &quot;Aster&quot;/);
    assert.match(page,/with <bdi>Casey Rowan<\/bdi>/);
    assert.ok(page.includes('<link rel="canonical" href="'+link+'">'));
    assert.ok(page.includes('<meta property="og:url" content="'+link+'">'));
    assert.ok(page.includes("Connect my Dot to "+link+"</code>"));
  }
  const legacy=new URL(url);
  for(const value of [receiver.owner,receiver.fingerprint,status.revision,handle,legacy.pathname,legacy.hash.slice(1).split(".")[0]])
    assert.ok(!html.includes(value));
  const artwork=new URL(html.match(/property="og:image" content="([^"]+)"/)[1]);
  assert.equal(artwork.origin,site);
  const image=await receiver.get(artwork.pathname);
  assert.equal(image.status,200);
  assert.equal(image.headers.get("Content-Type"),"image/png");
  assert.equal((await receiver.get(artwork.pathname.replace("/address-card/","/i/").replace(".png",""))).status,404);
  const admin=await receiver.get("/admin",{Accept:"text/html"});
  assert.equal(admin.status,401);
  assert.equal(await admin.text(),generic);
  assert.equal(posts.length,0);
  for(const address of [site,site+identityPath(handle)])
    assert.deepEqual(await sender.tool("inspect_address",{site:address}),pin(receiver));
  assert.equal(events.length,0);
  assert.deepEqual((await receiver.inbox()).requests,[]);
  await noTrust(receiver);
  await noTrust(sender);
  await receiver.tool("set_address_display",{...await displayArgs(receiver),publicHome:false});
  assert.equal((await receiver.get(artwork.pathname)).status,404);
  await assert.rejects(receiver.tool("set_address_display",promote));
  receiver.restart();
  const hidden=await receiver.tool("address_status");
  assert.ok(!hidden.publicHome);
  assert.equal(await genericHome(receiver,hidden.handle),generic);
  assert.match(await anonymousPage(receiver,identityPath(hidden.handle)),/Casey Rowan/);
});

for(const change of ["remove label","disable address","change profile","clear profile"]){
  test("public home withdraws the old name and artwork on "+change,async t=>{
    const {receiver}=await fixture(t);
    await legacyLink(receiver);
    await receiver.enable();
    await receiver.tool("set_address_display",{...await displayArgs(receiver),publicHome:true});
    const {handle}=await receiver.tool("address_status");
    assert.match(await anonymousPage(receiver),/Casey Rowan/);
    if(change==="remove label")await publishDisplay(receiver,"");
    if(change==="disable address")await receiver.enable(false);
    if(change==="change profile")await renameProfile(receiver,displayName);
    if(change==="clear profile"){
      const {revision,inviteRevision}=await receiver.tool("profile_status");
      await receiver.tool("profile_clear",{revision,inviteRevision});
    }
    receiver.restart();
    await anonymousFallback(receiver,handle);
    assert.ok(!(await receiver.tool("address_status")).publicHome);
    if(change==="disable address")await receiver.enable();
    if(change!=="clear profile"){
      const unlisted=await publishDisplay(receiver);
      await genericHome(receiver,unlisted.handle);
    }
  });
}
