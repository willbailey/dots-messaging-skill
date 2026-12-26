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
    const get=path=>app.fetch(new Request(site+path),env);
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
