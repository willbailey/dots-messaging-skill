// Exercise the signed transition through the authenticated MCP entry point.
// Every request terminates at a synthetic installation or in-memory callback.
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID as uuid } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { application } from "../dot-messaging/assets/site/src/worker.mjs";
import { database, migrateHistory } from "../dot-messaging/assets/site/scripts/local-db.mjs";
import { storage } from "../dot-messaging/assets/site/src/store.mjs";
import { keys, sign, verify } from "../dot-messaging/assets/site/src/security.mjs";
import { retention } from "../dot-messaging/assets/site/src/rooms.mjs";

const title = "Synthetic walking group", scope = "negotiate";
const digest = data => createHash("sha256").update(data).digest("hex");
const ownerA = "synthetic-alder", ownerB = "synthetic-birch";
const peerRow = s => s.rooms[0] ?? s.links[0];

// Independent Node HMAC implementation for the private, synthetic v1 fixture.
function fixtureCommitment(state,p,data) {
  const {ticket,peer:{epoch},binding}=peerRow(state).dialog;
  return createHmac("sha256",ticket).update(JSON.stringify(["dot-room/peer-packet/1",
    p.id,p.kind,p.from,p.to,p.reply,p.iat,p.exp,epoch,binding.scope,binding.title,data])).digest("base64");
}
async function signedFixture(sender,target,kind,fields,now,alter={}) {
  const state=await sender.state(), {commitment,...data}=fields;
  return sign(state,target.site,kind,p=>({...data,commitment:fixtureCommitment(state,{...p,...alter},data)}),now);
}

async function pair(t, {finite=false, muted=false, pending=false, initial=application}={}) {
  const sites = new Map(), frames = [], events = [], callbacks = new Map();
  t.mock.method(globalThis,"fetch",()=>assert.fail("Local tests must never use the network"));
  let now=Date.now(), lose=null, lost=0, before;
  const clock=()=>now;
  async function send(url,body,headers) {
    const packet=JSON.parse(body);
    if (callbacks.has(url)) {
      const {secret,room}=callbacks.get(url);
      const id=headers["webhook-id"],time=headers["webhook-timestamp"];
      const mac=createHmac("sha256",secret).update(id+"."+time+"."+body).digest("base64");
      assert.ok(headers["webhook-signature"].split(" ").includes("v1,"+mac));
      assert.equal(Number(time),Math.floor(now/1000));
      if (packet.type==="verification") return Response.json({challenge:packet.challenge});
      assert.equal(packet.name,"room.message");
      assert.equal(packet.eventId,id);
      assert.equal(packet.data.room,room);
      assert.deepEqual(Object.keys(packet.data).sort(),["message","room"]);
      events.push(packet);
      return new Response(null,{status:202});
    }
    const target=sites.get(url);
    assert.ok(target,"Unrecognized destination");
    const {kind}=JSON.parse(packet.body);
    if (before?.kind===kind) {
      const {action}=before;
      before=undefined;
      const blocked=await action();
      if (blocked instanceof Response) return blocked;
    }
    const response=await target.receive(packet);
    frames.push({kind,packet,target,status:response.status});
    if (lose===kind && response.ok) {
      // Drop only the receipt. The other Worker has already committed its state.
      lost++;
      return new Response(null,{status:503});
    }
    return response;
  }
  async function install(label,owner) {
    const site="https://direct."+label+".chatgpt.site";
    let legacy=initial!==application;
    const env={ROOM_ORIGIN:site,ROOM_SEAL:randomBytes(32).toString("base64"),
      ROOM_SETUP:"private-enroll",DB:database({legacy}),BUCKET:{}};
    t.after(()=>env.DB.sql.close());
    let app;
    const db=storage(env,true);
    const local={site,owner,db,sql:env.DB.sql,binding:env.DB};
    local.restart=(factory=application)=>{
      if (legacy && factory===application) {
        migrateHistory(env.DB.sql);
        legacy=false;
      }
      app=factory({send,clock,sleep:async ms=>{now+=ms}});
    };
    local.restart(initial);
    const request=(path,data,user,source)=>app.fetch(new Request(site+path,{method:"POST",
      headers:{"Content-Type":"application/json",...(source?{Origin:source}:{}),
        ...(user?{"oai-authenticated-user-id":user}:{})},
      body:JSON.stringify(data)}),env);
    local.receive=packet=>request("/room/v1",packet);
    local.api=(data,user=owner,source=site)=>request("/api",data,user,source);
    local.publicPage=path=>app.fetch(new Request(site+path),env);
    local.rpc=async(method,params,user=owner)=>
      (await request("/mcp",{jsonrpc:"2.0",id:1,method,params},user)).json();
    local.tool=async(name,args={},user=owner)=>{
      const {result,error}=await local.rpc("tools/call",{name,arguments:args},user);
      if (error || result?.isError) throw Error(error?.message ?? result.content[0].text);
      return JSON.parse(result.content[0].text);
    };
    local.status=()=>local.tool("room_status",{includeSupport:true});
    local.sync=()=>local.tool("sync_peer",{room:local.id,preferPeer:true});
    local.state=async()=>(await db.read()).s;
    local.row=async()=>peerRow(await local.state());
    local.phase=async()=>(await local.row()).dialog?.peer;
    local.subscribe=async()=>{
      const url="https://connectors.api.openai.com/webhook/mcp-events/test-"+label;
      const secret=randomBytes(32);
      callbacks.set(url,{secret,room:local.id});
      const delivery={mode:"webhook",url,secret:"whsec_"+secret.toString("base64")};
      const {result}=await local.rpc("events/subscribe",{name:"room.message",
        arguments:{room:local.id,mode:"mentions"},delivery});
      assert.ok(result?.id);
    };
    local.pin=(await local.tool("bind_owner",{origin:site})).fingerprint;
    delete env.ROOM_SETUP;
    sites.set(site+"/room/v1",local);
    return local;
  }
  const a=await install("alder",ownerA), b=await install("birch",ownerB);
  assert.notEqual(a.pin,b.pin);
  for(const [own,other] of [[a,b],[b,a]]) await own.tool("allow_site",{site:other.site,allow:true});
  const {room}=await a.tool("create_direct",{site:b.site,fingerprint:b.pin,title,
    ...(finite?{}:{scope,durable:true,muted,steering:"Private A"})});
  const {peer,link}=await b.tool("request_direct",{room,site:a.site,fingerprint:a.pin});
  a.id=room; b.id=link;
  let channel;
  if (finite) {
    await a.tool("authorize",{room,member:peer,fingerprint:b.pin,decision:"approve",days:1,scope:"post"});
    await b.tool("authorize_link",{room:link,title,fingerprint:a.pin,decision:"approve",days:1,scope:"post"});
  } else if (!pending) {
    const decision=await b.tool("connect_peer",{room:link,peer,site:a.site,fingerprint:a.pin,
      title,scope,muted,steering:"Private B"});
    assert.equal(decision.state,"active");
    channel=decision.channel;
  }
  for(const [own,other] of [[a,b],[b,a]]) {
    own.head=()=>own.tool("channel_status",{room:own.id,channel});
    own.revoke=()=>own.tool("revoke_peer",{room:own.id,peer,fingerprint:other.pin});
    own.read=(message,user=own.owner)=>own.tool("messages",{room:own.id,message},user);
    own.history=(args={})=>own.tool("conversation_history",{room:own.id,...args});
    own.record=allow=>own.tool("set_history",{room:own.id,allow});
    own.erase=message=>own.tool("delete_history",{room:own.id,message});
    own.post=(extra={})=>own.tool("channel_message",{room:own.id,channel,turn:1,
      text:"Synthetic message",clientId:uuid(),...extra});
  }
  return {a,b,peer,room,link,channel,frames,events,clock,advance:ms=>now+=ms,
    before:(kind,action)=>before={kind,action},
    drop:kind=>lose=kind,lost:()=>lost,restart:()=>{a.restart();b.restart()}};
}

// Compare actual durable state, including signing keys, grants, subscriptions,
// private sharing rules and filters. Do not print any secret on a failure.
async function unchanged(side) {
  const state=await side.state();
  const {owner,origin,key,allowed,subs}=state;
  const {id,connection,grant,mode,until,members,sharing,sharingRevision,imageReceipt,
    host,pub,peer,fingerprint,direct}=peerRow(state);
  return digest(JSON.stringify({owner,origin,key,allowed,subs,id,connection,grant,mode,until,
    members,sharing,sharingRevision,imageReceipt,host,pub,peer,fingerprint,direct}));
}
async function migrated({a,b,channel}) {
  const left=await a.phase(), right=await b.phase();
  assert.ok(left?.epoch);
  assert.equal(left.epoch,right?.epoch);
  assert.deepEqual(left.base,right.base);
  for(const side of [a,b]) {
    const phase=await side.phase();
    assert.equal(phase.phase,"active");
    const head=await side.head();
    assert.equal(head.channel,channel);
    assert.equal(head.transport,"p2p");
    assert.equal(head.open,true);
  }
  return left.epoch;
}

test("signed migration from either side preserves consent, identity, filters, tasks and owner settings",async t=>{
  for(const from of ["a","b"]) await t.test(from,async t=>{
    const w=await pair(t);
    const {a,b,peer,room,link,channel}=w;
    await a.subscribe(); await b.subscribe();
    await a.tool("set_sharing",{room,channel,peer,fingerprint:b.pin,revision:"none",policy:"Private A"});
    await b.tool("set_image_receipt",{room:link,peer,fingerprint:a.pin,title,
      revision:"none",allow:true});
    const before=await Promise.all([a,b].map(unchanged));
    for (const side of [a,b]) {
      const visible=await side.status();
      assert.ok(visible.support.features.includes("p2p"));
      assert.ok(peerRow(visible).peerSupport.features.includes("p2p"));
      assert.equal(visible.subscriptions.length,1);
    }
    const catalog=(await a.rpc("tools/list",{})).result.tools;
    assert.equal(catalog.find(x=>x.name==="sync_peer").inputSchema.properties.preferPeer.type,"boolean");
    await assert.rejects(a.tool("sync_peer",{room,preferPeer:true},ownerB));
    await a.tool("sync_peer",{room});
    await b.head();
    assert.ok(!w.frames.some(f=>f.kind.startsWith("transport.")));
    assert.equal((await w[from].sync()).transport,"p2p");
    const epoch=await migrated(w);
    for (const expected of ["transport.ready","transport.prepare","transport.commit"])
      assert.ok(w.frames.some(f=>f.kind===expected&&f.status===200));
    w.restart();
    assert.equal((await w[from].sync()).transport,"p2p");
    assert.equal(await migrated(w),epoch);
    assert.deepEqual(await Promise.all([a,b].map(unchanged)),before);
    assert.deepEqual(w.events,[]);
    assert.doesNotMatch(JSON.stringify(w.frames.map(f=>f.packet)),/Private [AB]|whsec_/);
  });
});

test("legacy traffic remains readable until drained, and the cutover retains the last committed turn",async t=>{
  const w=await pair(t);
  const {a,b,link}=w;
  const first=await a.post();
  for(const side of [a,b]) {
    const wait=await side.sync();
    assert.equal(wait.transport,"available");
    assert.equal(wait.reason,side===a?"recent_messages":"peer_busy");
    assert.equal(await side.phase(),undefined);
  }
  const read=await b.tool("messages",{room:link,message:first.id});
  assert.equal(read.untrustedPeerData.untrusted[0].text,"Synthetic message");
  const second=await b.post({turn:2,reply:first.id,text:"Synthetic response"});
  w.advance(retention-1);
  assert.equal((await a.sync()).transport,"available");
  w.advance(2);
  assert.equal((await b.sync()).transport,"p2p");
  await migrated(w);
  for (const side of [a,b]) {
    const state=await side.phase();
    assert.equal(state.base.count,2);
    assert.equal(state.base.last,second.id);
    assert.deepEqual(state.log,[]);
    assert.equal((await side.head()).count,2);
  }
  await assert.rejects(a.post());
});

test("a leased job and a live private transfer each defer cutover without being discarded",async t=>{
  const w=await pair(t);
  const {a,b,room,link,channel}=w;
  // Simulate a dispatcher holding the current job across an upgrade.
  const id=uuid();
  await a.db.change(s=>s.jobs.push({id,room,channel,lease:w.clock()+30000,
    at:w.clock(),exp:w.clock()+30000,attempt:1}),w.clock());
  assert.equal((await a.sync()).reason,"in_flight");
  assert.ok((await a.state()).jobs.some(job=>job.id===id));
  w.advance(31000);
  const file=await b.tool("begin_attachment",{room:link,channel,name:"sample.txt",
    size:5,sha256:digest("hello")});
  assert.equal((await a.sync()).reason,"peer_busy");
  assert.equal((await b.sync()).reason,"transfer_pending");
  assert.ok((await b.state()).files.some(f=>f.attachment===file.attachment));
  w.advance(3600001);
  assert.equal((await a.sync()).transport,"p2p");
  await migrated(w);
});

test("a legacy send racing the freeze retains the committed message and defers migration",async t=>{
  const w=await pair(t);
  let sent;
  w.before("transport.prepare",async()=>{sent=await w.a.post()});
  const response=await w.b.sync();
  assert.equal(response.transport,"available");
  assert.equal(response.reason,"peer_busy");
  assert.ok(sent.id);
  for (const side of [w.a,w.b]) {
    assert.equal(await side.phase(),undefined);
    assert.equal((await side.head()).last,sent.id);
  }
  const read=await w.b.tool("messages",{room:w.link,message:sent.id});
  assert.equal(read.untrustedPeerData.untrusted[0].text,"Synthetic message");
  w.advance(retention+1);
  assert.equal((await w.b.sync()).transport,"p2p");
  await migrated(w);
  assert.equal((await w.b.phase()).base.last,sent.id);
});

test("muted peers upgrade without any new watch or notification",async t=>{
  const w=await pair(t,{muted:true});
  const before=await Promise.all([w.a,w.b].map(unchanged));
  assert.equal((await w.a.sync()).transport,"p2p");
  await migrated(w);
  assert.deepEqual(await Promise.all([w.a,w.b].map(unchanged)),before);
  for(const side of [w.a,w.b]) {
    assert.equal((await side.row()).mode,"off");
    assert.equal((await side.state()).subs.length,0);
  }
  assert.deepEqual(w.events,[]);
});

test("no conversion for a finite grant or missing local decision",async t=>{
  for(const option of ["finite","pending"]) await t.test(option,async t=>{
    const w=await pair(t,{[option]:true});
    const before=await Promise.all([w.a,w.b].map(unchanged));
    for (const side of [w.a,w.b]) {
      const result=await side.sync().catch(()=>null);
      assert.notEqual(result?.transport,"p2p");
      assert.equal(await side.phase(),undefined);
      await assert.rejects(side.post());
    }
    assert.deepEqual(await Promise.all([w.a,w.b].map(unchanged)),before);
    assert.ok(!w.frames.some(f=>f.kind.startsWith("transport.")));
  });
});

test("foreground preference honors an existing finite channel and its original expiry",async t=>{
  const w=await pair(t,{finite:true});
  const {a,b,room,link}=w;
  await b.tool("watch",{room:link,mode:"mentions"});
  await a.subscribe(); await b.subscribe();
  const channel=uuid(), expiresAt=(await b.row()).grant.exp;
  const args={channel,expiresAt,title,scope:"post"};
  await a.tool("open_channel",{...args,room,site:b.site,fingerprint:b.pin,acceptStarts:false});
  await b.tool("open_channel",{...args,room:link,site:a.site,fingerprint:a.pin});
  const before=await Promise.all([a,b].map(unchanged));
  const first=await a.post({channel,preferPeer:true});
  assert.equal((await b.tool("channel_status",{room:link,channel})).last,first.id);
  assert.deepEqual(await Promise.all([a,b].map(unchanged)),before);
  w.advance(expiresAt-w.clock()+1);
  await assert.rejects(b.post({channel,preferPeer:true,turn:2,reply:first.id}));
  assert.equal((await b.row()).grant.exp,expiresAt);
  assert.ok(!w.frames.some(f=>f.kind.startsWith("transport.")));
});

test("lost prepare or commit acknowledgments reconcile the original epoch from either installation",async t=>{
  for (const kind of ["transport.prepare","transport.commit"]) {
    for (const from of ["a","b"]) await t.test(kind+" from "+from,async t=>{
      const w=await pair(t);
      const before=await Promise.all([w.a,w.b].map(unchanged));
      w.drop(kind);
      const halted=await w[from].sync();
      assert.ok(w.lost()>0);
      assert.equal(halted.transport,"upgrading");
      const epoch=(await w.a.phase())?.epoch;
      assert.ok(epoch);
      w.drop(null);
      w.advance(61000); // old control packets cannot be retried verbatim
      w.restart();
      const other=from==="a"?w.b:w.a;
      assert.equal((await other.sync()).transport,"p2p");
      assert.equal(await migrated(w),epoch);
      assert.deepEqual(await Promise.all([w.a,w.b].map(unchanged)),before);
      assert.deepEqual(w.events,[]);
    });
  }
});

test("two concurrent initiators converge on one cutover, with no new grants or accidental sends",async t=>{
  const w=await pair(t);
  const before=await Promise.all([w.a,w.b].map(unchanged));
  const calls=await Promise.allSettled([w.a.sync(),w.b.sync()]);
  assert.ok(calls.some(call=>call.status==="fulfilled" && call.value.transport==="p2p"));
  const epoch=await migrated(w);
  assert.deepEqual(await Promise.all([w.a,w.b].map(unchanged)),before);
  for(const side of [w.a,w.b]) {
    assert.equal((await side.phase()).epoch,epoch);
    assert.equal((await side.state()).audit.filter(x=>x.action==="transport_active").length,1);
    assert.equal((await side.head()).count,0);
  }
});

test("loss of the pinned identity while frozen stops recovery and never re-pairs",async t=>{
  const w=await pair(t);
  w.drop("transport.prepare");
  await w.a.sync();
  assert.ok(w.lost()>0);
  w.drop(null);
  const epoch=(await w.a.phase()).epoch;
  const wrongPin=digest("not the approved key");
  await w.b.db.change(s=>{s.links[0].fingerprint=wrongPin},w.clock());
  w.restart();
  await assert.rejects(w.b.sync());
  const attempt=await w.a.sync().catch(()=>null);
  assert.notEqual(attempt?.transport,"p2p");
  for(const side of [w.a,w.b]) {
    const peer=await side.phase();
    assert.equal(peer.epoch,epoch);
    assert.equal(peer.phase,"prepared");
    assert.equal((await side.row()).connection.fingerprint,side===w.a?w.b.pin:w.a.pin);
    await assert.rejects(side.post());
  }
  assert.deepEqual(w.events,[]);
});

test("control frames reject replay, expiry, unauthorized keys, changed channel and stale epoch",async t=>{
  const w=await pair(t);
  await w.a.sync();
  const epoch=await migrated(w);
  const controls=w.frames.filter(frame=>frame.kind.startsWith("transport."));
  assert.ok(controls.length>=2);
  for(const {target,packet,status} of controls) {
    assert.equal(status,200);
    assert.equal((await target.receive(packet)).status,409);
  }
  const commit=controls.find(f=>f.kind==="transport.commit");
  assert.ok(commit);
  const {target,packet}=commit, frame=JSON.parse(packet.body);
  const sender=target===w.a?w.b:w.a;
  const real=await sender.state();
  for(const [key,overrides] of [[await keys(),{}],[real.key,{channel:uuid()}],
    [real.key,{peer:uuid()}],[real.key,{epoch:uuid()}],[real.key,{ticket:uuid()}],
    [real.key,{title:"Other topic"}],[real.key,{scope:"post"}],
    [real.key,{base:{count:1,last:uuid(),lastFrom:"host"}}]]) {
    const changed=await sign({origin:real.origin,key},target.site,frame.kind,
      {...frame.data,...overrides},w.clock());
    assert.ok(!(await target.receive(changed)).ok);
  }
  w.advance(60001);
  assert.equal((await target.receive(packet)).status,403);
  assert.equal(await migrated(w),epoch);
});

test("revocation during an interrupted handoff survives restart and a delayed signed commit",async t=>{
  for(const side of ["a","b"]) await t.test(side,async t=>{
    const w=await pair(t);
    w.drop("transport.commit");
    await w.a.sync();
    assert.ok(w.lost()>0);
    const {target,packet}=w.frames.find(f=>f.kind==="transport.commit");
    const frame=JSON.parse(packet.body);
    const sender=target===w.a?w.b:w.a;
    const late=await sign(await sender.state(),target.site,frame.kind,frame.data,w.clock());
    w.drop(null);
    await w[side].revoke();
    w.restart();
    assert.ok(!(await target.receive(late)).ok);
    for(const end of [w.a,w.b]) {
      assert.equal((await end.row()).connection.state,"revoked");
      const result=await end.sync().catch(()=>null);
      assert.notEqual(result?.transport,"p2p");
      await assert.rejects(end.post());
      assert.equal((await end.row()).connection.state,"revoked");
      assert.equal(await end.phase(),undefined);
    }
    assert.deepEqual(w.events,[]);
  });
});

async function directPair(t) {
  const w=await pair(t);
  await w.a.subscribe(); await w.b.subscribe();
  assert.equal((await w.a.sync()).transport,"p2p");
  await migrated(w);
  return w;
}

test("both owners retain the exact bound signed requests and replies with no extra round trip or grant fields",async t=>{
  const w=await pair(t,{muted:true}), {a,b}=w;
  await a.sync();
  const recorded=new Map();
  for(const side of [a,b]){
    const receive=side.receive;
    side.receive=async packet=>{
      const response=await receive(packet);
      if(response.ok)recorded.set(packet,await response.clone().json());
      return response;
    };
  }
  const start=w.frames.length;
  const sent=await a.post();
  w.restart();
  await b.read(sent.id);
  const answer=await b.post({turn:2,reply:sent.id});
  await a.read(answer.id);
  const frames=w.frames.slice(start);
  assert.deepEqual(frames.map(f=>f.kind),Array(2).fill(["peer.check","peer.check","peer.deliver","peer.read"]).flat());
  const exact=new Map();
  for(const {packet,target,kind} of frames){
    const sender=target===a?b:a;
    const response=recorded.get(packet);
    for(const [wire,from,to,method,reply] of [[packet,sender,target,kind,null],
      [response,target,sender,kind+".ok",JSON.parse(packet.body).id]]){
      const state=await from.state();
      const p=await verify(wire,to.site,w.clock(),{from:from.site,pub:state.key.pub,kind:method,reply});
      if(kind==="peer.check"){
        assert.equal(p.data.boundPackets,1);
        continue;
      }
      const {commitment,...data}=p.data;
      assert.equal(commitment,fixtureCommitment(state,p,data));
      for(const key of ["ticket","epoch","scope","title"])assert.ok(!Object.hasOwn(data,key));
      assert.equal(p.v,1);
      exact.set(p.id,wire);
    }
  }
  assert.equal(exact.size,8);
  for(const side of [a,b]){
    const {archive}=(await wireView(side)).channels[0];
    const {items}=await wireView(side,"protocol_page",{archive,inline:true});
    const {ticket,peer:{epoch}}=(await side.row()).dialog;
    for(const excluded of [ticket,epoch,title,"Private A","Private B"])assert.ok(!JSON.stringify(items).includes(excluded));
    const archived=new Map();
    for(const {detail} of items){
      assert.equal(detail.format,"exact");
      archived.set(JSON.parse(detail.packet.body).id,detail.packet);
    }
    assert.deepEqual(archived,exact);
  }
  assert.equal(w.events.length,0);
});

test("invalid signed commitments and mixed formats fail before reservation callbacks, commits or wakes",async t=>{
  const w=await directPair(t), {a,b,room,peer,channel}=w;
  w.before("peer.deliver",()=>new Response(null,{status:503}));
  await assert.rejects(a.post());
  const ref=(await a.phase()).pending;
  const d={room,peer,channel,side:"host",ref};
  const state=await a.state();
  const before=digest(JSON.stringify(await b.state())), traffic=w.frames.length;
  const good=await signedFixture(a,b,"peer.deliver",d,w.clock());
  const invalid=[await sign(state,b.site,"peer.deliver",JSON.parse(good.body).data,w.clock()),
    await sign(state,b.site,"peer.deliver",{...d,commitment:null},w.clock()),
    await signedFixture(a,b,"peer.deliver",{...d,ticket:peerRow(state).dialog.ticket},w.clock()),
    await signedFixture(a,b,"peer.deliver",{...d,ref:{...ref,id:peerRow(state).dialog.ticket}},w.clock()),
    await signedFixture(a,b,"peer.deliver",{...d,ref:{...ref,note:"hidden"}},w.clock()),
    await signedFixture(a,b,"peer.deliver",d,w.clock()-60001)];
  for(const altered of [{kind:"peer.read"},{from:b.site},{to:a.site},{id:uuid()},{reply:uuid()},{exp:w.clock()+100}])
    invalid.push(await signedFixture(a,b,"peer.deliver",d,w.clock(),altered));
  for(const field of ["epoch","ticket","scope","title"]){
    const wrong=structuredClone(state), dialog=peerRow(wrong).dialog;
    if(field==="epoch")dialog.peer.epoch=uuid();
    else if(field==="ticket")dialog.ticket=uuid();
    else dialog.binding[field]=field==="scope"?"post":"Synthetic mismatch";
    invalid.push(await sign(state,b.site,"peer.deliver",p=>({...d,commitment:fixtureCommitment(wrong,p,d)}),w.clock()));
  }
  for(const packet of invalid)assert.equal((await b.receive(packet)).status,403);
  assert.equal(digest(JSON.stringify(await b.state())),before);
  assert.equal(w.frames.length,traffic);
  assert.equal(w.events.length,0);
  assert.equal((await b.receive(good)).status,200);
  assert.equal((await b.receive(good)).status,409);
  assert.equal(w.events.length,1);
});

test("a signed downgrade or stale reply cannot clear a bound outbox or return a body, and retries stay bound",async t=>{
  const w=await directPair(t), {a,b}=w;
  const original=b.receive;
  b.receive=async packet=>{
    const response=await original(packet), p=JSON.parse(packet.body);
    if(p.kind!=="peer.deliver" || !response.ok)return response;
    const {commitment,...data}=JSON.parse((await response.json()).body).data;
    const {ticket,peer:{epoch}}=(await b.row()).dialog;
    return Response.json(await sign(await b.state(),a.site,p.kind+".ok",
      {...data,ticket,epoch,scope,title},w.clock(),p.id));
  };
  await assert.rejects(a.post());
  const {pending}=await a.phase();
  assert.ok(pending);
  assert.equal((await a.history()).count,0);
  assert.equal(w.events.length,1);
  b.receive=original;
  w.restart();
  await a.sync();
  assert.ok(!(await a.phase()).pending);
  assert.equal(w.events.length,1);
  const attempts=w.frames.filter(f=>f.kind==="peer.deliver").map(f=>JSON.parse(f.packet.body));
  assert.equal(attempts.length,2);
  assert.notEqual(attempts[0].data.commitment,attempts[1].data.commitment);
  const reader=a.receive;
  a.receive=async packet=>{
    const response=await reader(packet), p=JSON.parse(packet.body);
    if(p.kind!=="peer.read" || !response.ok)return response;
    const {data}=JSON.parse((await response.json()).body);
    // The Site signature and correlation are fresh, but the proof is from the old nonce.
    return Response.json(await sign(await a.state(),b.site,p.kind+".ok",data,w.clock(),p.id));
  };
  await assert.rejects(b.read(pending.id));
  assert.equal((await b.history()).count,0);
  a.receive=reader;
  await b.read(pending.id);
  const request=w.frames.find(f=>f.kind==="peer.read").packet;
  const {commitment,...data}=JSON.parse(request.body).data;
  const {ticket,peer:{epoch}}=(await b.row()).dialog;
  const legacy=await sign(await b.state(),a.site,"peer.read",{...data,ticket,epoch,scope,title},w.clock());
  assert.equal((await a.receive(legacy)).status,403);
  const revoked=await signedFixture(b,a,"peer.read",data,w.clock());
  await a.revoke();
  assert.equal((await a.receive(revoked)).status,403);
});

test("revocation while a bound delivery is confirming its reservation prevents commit and wake",async t=>{
  const w=await directPair(t), {a,b}=w;
  const receive=a.receive;
  let stopped=false;
  a.receive=async packet=>{
    const response=await receive(packet), p=JSON.parse(packet.body);
    if(p.kind==="peer.check" && p.data.reserved && response.ok){
      await b.revoke();
      stopped=true;
    }
    return response;
  };
  await assert.rejects(a.post());
  assert.ok(stopped);
  for(const side of [a,b]){
    assert.equal((await side.row()).connection.state,"revoked");
    assert.equal((await side.history()).count,0);
    assert.equal(side.sql.prepare("SELECT COUNT(*) AS n FROM owner_protocol").get().n,0);
  }
  assert.equal(w.events.length,0);
});

test("a 0.9.9 peer, held delivery and pre-upgrade reference keep their original mode until the next new message",async t=>{
  const zip="downloads/dot-messaging-0.9.9.zip";
  assert.equal(digest(readFileSync(zip)),"04717460deafb6c04d709fbc8ce0b774e9e0ee385d0fddd0ae03302867fe1c35");
  const root=mkdtempSync(join(tmpdir(),"legacy-peer-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  execFileSync("unzip",["-q",zip,"dot-messaging/assets/site/src/*.mjs","-d",root]);
  const old=(await import(pathToFileURL(join(root,"dot-messaging/assets/site/src/worker.mjs")).href)).application;
  const w=await directPair(t), {a,b}=w;
  const before=await Promise.all([a,b].map(unchanged));
  b.restart(old);
  const first=await a.post();
  await b.read(first.id);
  w.drop("peer.deliver");
  await assert.rejects(b.post({turn:2,reply:first.id}));
  const second=(await b.phase()).pending;
  const {ticket,peer:{epoch}}=(await a.row()).dialog;
  w.restart();
  w.drop(null);
  await b.sync();
  await a.read(second.id);
  for(const f of w.frames.filter(f=>["peer.deliver","peer.read"].includes(f.kind))){
    const {data}=JSON.parse(f.packet.body);
    assert.equal(data.ticket,ticket);
    assert.ok(!Object.hasOwn(data,"commitment"));
  }
  for(const side of [a,b]){
    const {archive}=(await wireView(side)).channels[0];
    const {items}=await wireView(side,"protocol_page",{archive,inline:true});
    assert.ok(items.length>=8);
    for(const {detail} of items){
      assert.equal(detail.format,"redacted");
      assert.equal(detail.packet,null);
    }
    for(const secret of [ticket,epoch,title])assert.ok(!JSON.stringify(items).includes(secret));
  }
  const start=w.frames.length, third=await a.post({turn:3,reply:second.id});
  await b.read(third.id);
  for(const f of w.frames.slice(start).filter(f=>["peer.deliver","peer.read"].includes(f.kind)))
    assert.ok(JSON.parse(f.packet.body).data.commitment);
  assert.deepEqual(await Promise.all([a,b].map(unchanged)),before);
  assert.deepEqual(w.events.map(e=>e.data.message),[first.id,second.id,third.id]);
});

test("simultaneous P2P starts settle on the same head with one actionable reply",async t=>{
  const w=await directPair(t), {a,b}=w;
  const left={text:"First route",clientId:uuid()},right={text:"Second route",clientId:uuid()};
  // Neither destination receives its first message until both have signed.
  let release;
  const waiting=new Promise(resolve=>{release=resolve});
  w.before("peer.deliver",()=>{w.before("peer.deliver",release); return waiting});
  const [one,two]=await Promise.all([a.post(left),b.post(right)]);
  assert.notEqual(one.id,two.id);
  for (const side of [a,b]) {
    const status=await side.head();
    assert.equal(status.count,2);
    assert.equal(status.last,two.id);
    assert.equal(status.pending,false);
    const {log,sent,received}=await side.phase();
    assert.equal(sent,1); assert.equal(received,1);
    assert.deepEqual(log.map(m=>m.id),[one.id,two.id]);
    assert.equal(log.filter(m=>m.body).length,1);
  }
  assert.equal((await a.post(left)).id,one.id);
  assert.equal((await b.post(right)).id,two.id);
  const fromA=(await b.read(one.id)).untrustedPeerData.untrusted[0];
  const fromB=(await a.read(two.id)).untrusted[0];
  assert.equal(fromA.terminal,true);
  assert.equal(fromB.terminal,false);
  assert.deepEqual([fromA.text,fromB.text],[left.text,right.text]);
  assert.deepEqual(w.events.map(e=>e.data.message).sort(),[one.id,two.id].sort());
  await assert.rejects(b.post({turn:3,reply:two.id}));
  await assert.rejects(a.post({turn:3,reply:one.id}));
  const third=await a.post({turn:3,reply:two.id});
  assert.equal((await b.head()).last,third.id);
  assert.equal(w.events.length,3);
  assert.equal(new Set(w.events.map(ev=>ev.eventId)).size,3);
});

test("a lost P2P acknowledgment recovers the same outbox item without a second wake",async t=>{
  const w=await directPair(t), {a,b}=w;
  const args={clientId:uuid(),text:"Recovery example"};
  w.drop("peer.deliver");
  await assert.rejects(b.post(args));
  assert.ok(w.lost()>0);
  const {pending}=await b.phase();
  assert.equal(w.events.length,1);
  assert.equal(w.events[0].data.message,pending.id);
  assert.equal((await a.phase()).received,1);
  const original=w.frames.find(f=>f.kind==="peer.deliver").packet;
  assert.equal((await a.receive(original)).status,409);
  const {data}=JSON.parse(original.body);
  const changed=await sign(await b.state(),a.site,"peer.deliver",
    {...data,ref:{...data.ref,digest:digest("changed")}},w.clock());
  assert.equal((await a.receive(changed)).status,403); // Fresh signature, stale commitment.
  const conflict=await signedFixture(b,a,"peer.deliver",JSON.parse(changed.body).data,w.clock());
  assert.equal((await a.receive(conflict)).status,409); // Valid commitment, conflicting retry.
  w.drop(null);
  w.advance(61000); w.restart();
  assert.equal((await b.head()).pending,true);
  assert.equal((await b.sync()).transport,"p2p");
  assert.equal((await b.head()).pending,false);
  assert.equal((await b.post(args)).id,pending.id);
  await assert.rejects(b.post({...args,text:"Reused ID"}));
  assert.equal((await a.read(pending.id)).untrusted[0].text,args.text);
  assert.equal((await a.phase()).received,1);
  assert.equal((await b.phase()).sent,1);
  assert.equal(w.events.length,1);
});

test("a missing first P2P delivery permits one crossing but never two blocked outboxes",async t=>{
  const w=await directPair(t), {a,b,channel}=w;
  w.before("peer.deliver",()=>new Response(null,{status:503}));
  await assert.rejects(a.post({text:"First, delayed"}));
  const held=(await a.phase()).pending;
  assert.ok(held.id);
  assert.equal((await b.head()).count,0);
  assert.equal(w.events.length,0);
  const second=await b.post({text:"Crossing start"});
  assert.equal(w.events.length,1);
  await assert.rejects(b.post({turn:2,reply:second.id,initiate:true}));
  assert.equal((await b.head()).pending,false);
  assert.equal((await b.phase()).sent,1);
  const slice=side=>({room:side.id,channel,first:1,last:1});
  await b.tool("approve_transcript",slice(b));
  w.restart();
  assert.equal((await a.sync()).transport,"p2p");
  for(const side of [a,b]) {
    assert.equal((await side.head()).pending,false);
    assert.deepEqual((await side.phase()).log.map(m=>m.id),[held.id,second.id]);
  }
  // An owner who approved the old first message never approved a new first
  // ID inserted by the crossing. Equal turn numbers do not confer consent.
  await a.tool("approve_transcript",slice(a));
  await assert.rejects(a.tool("channel_transcript",slice(a)));
  await assert.rejects(b.tool("channel_transcript",slice(b)));
  const reply=await a.post({turn:3,reply:second.id});
  const follow=await b.post({turn:4,reply:reply.id});
  assert.equal((await a.head()).last,follow.id);
  assert.equal((await b.head()).last,follow.id);
  assert.equal(w.events.length,4);
});

test("P2P keeps the approved relationship past the delivery window and an idle restart",async t=>{
  const w=await pair(t,{muted:true}), {a,b}=w;
  const initial=await Promise.all([a,b].map(unchanged));
  assert.equal((await b.sync()).transport,"p2p");
  const epoch=await migrated(w);
  let first,last;
  for(let turn=1;turn<=50;turn++) {
    if (turn%10===1) w.advance(61000);
    if (turn===25) w.restart();
    const side=turn%2===1?a:b;
    const sent=await side.post({turn,reply:last,text:"Example "+turn});
    if (turn===1) first=sent.id;
    last=sent.id;
  }
  for(const side of [a,b]) {
    assert.equal((await side.phase()).log.length,45);
    assert.equal((await side.head()).count,50);
    await assert.rejects(side.read(first));
  }
  assert.equal((await a.read(last)).untrusted[0].text,"Example 50");
  w.advance(31*86400000); w.restart();
  await assert.rejects(a.read(last));
  await assert.rejects(b.post({turn:51,reply:last}));
  const next=await b.post({turn:51,reply:last,initiate:true});
  assert.equal((await a.head()).last,next.id);
  assert.equal((await a.head()).count,51);
  assert.equal(await migrated(w),epoch);
  assert.deepEqual(await Promise.all([a,b].map(unchanged)),initial);
  assert.deepEqual(w.events,[]);
});

test("P2P reads require exact signed references and retain message text only at its source",async t=>{
  const w=await directPair(t), {a,b}=w;
  const text="Synthetic trail briefing";
  const {id}=await a.post({text,negotiate:true});
  assert.ok(JSON.stringify(await a.row()).includes(text));
  const requests=w.frames.length;
  await assert.rejects(b.read(id,a.owner));
  await assert.rejects(b.read(id,null));
  await assert.rejects(b.read(uuid()));
  assert.equal(w.frames.length,requests);
  const message=await b.read(id);
  assert.equal(message.untrustedPeerData.untrusted[0].text,text);
  assert.equal(message.context.contextOnly,"Private B");
  assert.ok(!JSON.stringify(message).includes("Private A"));
  assert.ok(!JSON.stringify(await b.state()).includes(text));
  assert.ok(!JSON.stringify(w.events).includes(text));
  assert.ok(!JSON.stringify(w.frames.map(f=>f.packet)).includes(text));
  const {packet}=w.frames.find(f=>f.kind==="peer.read");
  assert.equal((await a.receive(packet)).status,409);
  const {data}=JSON.parse(packet.body);
  const peer=await b.state();
  for(const patch of [{channel:uuid()},{epoch:uuid()},{message:uuid()},{digest:digest("other")}]) {
    const altered=await sign(peer,a.site,"peer.read",{...data,...patch},w.clock());
    const result=await a.receive(altered);
    assert.ok(!result.ok);
    assert.ok(!(await result.text()).includes(text));
  }
  // Corrupt the synthetic sender's copy. Even its own authentic signature
  // cannot make a different body match the previously delivered digest.
  await a.db.change(s=>{s.rooms[0].dialog.peer.log[0].body.text="Altered"},w.clock());
  await assert.rejects(b.read(id));
  w.advance(retention+1);
  await assert.rejects(a.read(id));
  await assert.rejects(b.read(id));
  await a.sync();
  assert.equal((await a.phase()).log[0].body,undefined);
});

test("P2P transcript disclosure requires both local owners and the exact same message range",async t=>{
  const w=await directPair(t), {a,b,channel}=w;
  const first=await b.post({text:"A synthetic question"});
  const second=await a.post({turn:2,reply:first.id,text:"A synthetic answer"});
  const range=(side,last=2)=>({room:side.id,channel,first:1,last});
  const approve=(side,last,user)=>side.tool("approve_transcript",range(side,last),user);
  const transcript=(side,last,user)=>side.tool("channel_transcript",range(side,last),user);
  await assert.rejects(approve(a,2,b.owner));
  await assert.rejects(transcript(a));
  await approve(a,2);
  await assert.rejects(transcript(a));
  await approve(b,1);
  await assert.rejects(transcript(b,1));
  await assert.rejects(transcript(a));
  await approve(b,2);
  for(const side of [a,b]) {
    const result=await transcript(side);
    assert.equal(result.complete,true);
    assert.deepEqual(result.untrusted.map(m=>m.id),[first.id,second.id]);
    assert.deepEqual(result.untrusted.map(m=>m.text),["A synthetic question","A synthetic answer"]);
    assert.ok(!JSON.stringify(result).includes("Private"));
    await assert.rejects(transcript(side,1));
    await assert.rejects(transcript(side,2,side===a?b.owner:a.owner));
  }
  await b.post({turn:3,reply:second.id});
  await assert.rejects(transcript(a,3));
  assert.equal((await transcript(a)).untrusted.length,2);
  // Same author, IDs and approval range, but the text is no longer the body
  // that was committed at delivery. Reject both local and remote exports.
  await b.db.change(s=>{
    s.links[0].dialog.peer.log.find(m=>m.id===first.id).body.text="Changed question";
  },w.clock());
  for (const side of [a,b]) await assert.rejects(transcript(side));
  await b.revoke();
  for(const side of [a,b]) {
    await assert.rejects(transcript(side));
    await assert.rejects(side.read(first.id));
  }
  assert.equal(w.events.length,3);
});

// Run the real released Worker against the same sealed rows. In particular,
// rollback must not accidentally reactivate writes through the old sequencer.
async function originalWorker(t) {
  const zip="downloads/dot-messaging-0.6.0.zip";
  assert.equal(digest(readFileSync(zip)),"a53bfb581226edcb8ed1750c29da3bf1e68a48ad7ee5116203a5061841671b1a");
  const root=mkdtempSync(join(tmpdir(),"migration-v1-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const files=["channels","connections","events","files","images","notices","png","relay",
    "rooms","security","store","ui","worker"].map(m=>"dot-messaging/assets/site/src/"+m+".mjs");
  execFileSync("unzip",["-q",zip,...files,"-d",root]);
  return (await import(pathToFileURL(join(root,"dot-messaging/assets/site/src/worker.mjs")).href)).application;
}

test("the published Worker cannot revive the old writer after a lost freeze response",async t=>{
  const old=await originalWorker(t);
  const w=await pair(t);
  w.drop("transport.prepare");
  assert.equal((await w.b.sync()).transport,"upgrading");
  assert.ok(w.lost()>0);
  const marker=await w.a.phase();
  assert.equal(marker.phase,"prepared");
  w.drop(null);
  w.a.restart(old);
  w.b.restart(old);
  for (const side of [w.a,w.b]) await assert.rejects(side.post());
  assert.deepEqual(await w.a.phase(),marker);
  assert.equal((await w.a.row()).dialog.count,0);
  w.restart();
  assert.equal((await w.b.sync()).transport,"p2p");
  assert.equal(await migrated(w),marker.epoch);
});

test("foreground sends can drive an upgrade without an extra owner action or a duplicate wake",async t=>{
  const old=await originalWorker(t);
  const w=await pair(t,{initial:old});
  const {a,b,room,link}=w;
  await a.subscribe(); await b.subscribe();
  const before=await Promise.all([a,b].map(unchanged));
  b.restart();
  const first=await b.post({preferPeer:true});
  assert.equal(w.events.length,1);
  assert.ok(!w.frames.some(f=>f.kind.startsWith("transport.")));
  a.restart();
  // Do not cut over mid-conversation, even with preference on both sides.
  const second=await a.post({preferPeer:true,turn:2,reply:first.id});
  assert.equal(w.events.length,2);
  for (const side of [a,b]) assert.equal(await side.phase(),undefined);
  w.advance(retention+1);
  const args={preferPeer:true,turn:3,reply:second.id,clientId:uuid(),text:"After cutover"};
  const third=await b.post(args);
  assert.equal(third.turn,3);
  await migrated(w);
  assert.equal((await a.phase()).base.last,second.id);
  assert.equal((await a.head()).last,third.id);
  assert.equal((await b.post(args)).id,third.id);
  assert.equal(w.events.length,3);
  const read=await a.tool("messages",{room,message:third.id});
  assert.equal(read.untrusted[0].text,args.text);
  await assert.rejects(b.tool("messages",{room:link,message:second.id}));
  assert.deepEqual(await Promise.all([a,b].map(unchanged)),before);
});

test("rolling upgrade from the published Worker stays on v1 until both can switch, then fences rollback",async t=>{
  const old=await originalWorker(t);
  for (const first of ["a","b"]) await t.test(first+" updates first", async t=>{
    const w=await pair(t,{initial:old});
    await w.a.subscribe(); await w.b.subscribe();
    const before=await Promise.all([w.a,w.b].map(unchanged));
    const current=w[first];
    current.restart();
    assert.equal((await current.sync()).transport,"legacy");
    assert.ok(!w.frames.some(f=>f.kind.startsWith("transport.")));
    assert.equal(await w.a.phase(),undefined);
    assert.equal(await w.b.phase(),undefined);
    const sent=await current.post();
    assert.equal(w.events.length,1);
    w.advance(retention+1);
    w.restart();
    assert.equal((await current.sync()).transport,"p2p");
    const epoch=await migrated(w);
    assert.deepEqual(await Promise.all([w.a,w.b].map(unchanged)),before);
    const {last}=await current.head();
    assert.equal(last,sent.id);
    w.a.restart(old); w.b.restart(old);
    for(const endpoint of [w.a,w.b]) {
      await assert.rejects(endpoint.post({turn:2,reply:last,initiate:true}));
      assert.equal((await endpoint.phase()).epoch,epoch);
    }
    w.restart();
    assert.equal(await migrated(w),epoch);
    assert.equal(w.events.length,1);
    assert.deepEqual(await Promise.all([w.a,w.b].map(unchanged)),before);
  });
});

test("a signed but unreserved successor cannot trigger a callback to the owner",async t=>{
  const w=await directPair(t),{a,b}=w;
  const first=await a.post();
  const sent=w.frames.find(f=>f.kind==="peer.deliver");
  const d=JSON.parse(sent.packet.body).data;
  const ref={...d.ref,id:uuid(),rank:2,seq:2,parent:first.id,initiate:true};
  const packet=await signedFixture(a,b,"peer.deliver",{...d,ref},w.clock());
  assert.equal((await b.receive(packet)).status,403);
  assert.equal((await b.receive(packet)).status,409);
  assert.equal(w.events.length,1);
  assert.equal((await b.head()).count,1);
  assert.equal((await b.phase()).received,1);
  await assert.rejects(b.read(ref.id));
});

test("expired P2P outbox repair advances order without restoring an expired body or waking a Dot",async t=>{
  const w=await directPair(t), {a,b}=w;
  w.before("peer.deliver",()=>new Response(null,{status:503}));
  const request={text:"Expiring synthetic example",clientId:uuid()};
  await assert.rejects(a.post(request));
  const original=(await a.phase()).pending.id;
  w.advance(retention+1);
  w.restart();
  const repaired=await a.post(request);
  assert.deepEqual(repaired,{id:original,turn:1,expired:true});
  assert.equal((await b.head()).last,original);
  assert.equal(w.events.length,0);
  await assert.rejects(b.read(original));
  assert.ok(!(JSON.stringify(await a.state()).includes(request.text)));
  assert.ok((await a.state()).audit.some(x=>x.action==="peer_expired"));
  const next=await a.post({turn:2,reply:original,initiate:true});
  assert.deepEqual(w.events.map(x=>x.data.message),[next.id]);
});

// These tests exercise only the private, authenticated MCP history tools.
// The peer transport still has its own short-lived reference and body window.
const savedIds=async(side,args)=>(await side.history(args)).items.map(x=>x.message);

test("private history records successful sends and verified fetches once, with no receipt or remote lookup",async t=>{
  const w=await directPair(t), {a,b,channel}=w;
  const request={clientId:uuid(),text:"SYNTHETIC_HIKING_HISTORY",negotiate:true};
  for(const side of [a,b]) {
    const empty=await side.history();
    assert.equal(empty.enabled,true);
    assert.deepEqual(empty.items,[]);
    assert.equal(empty.next,null);
  }
  w.before("peer.deliver",()=>new Response(null,{status:503}));
  await assert.rejects(a.post(request));
  assert.deepEqual(await savedIds(a),[]);
  assert.deepEqual(await savedIds(b),[]);
  const sent=await a.post(request);
  assert.equal((await a.post(request)).id,sent.id);
  const afterDelivery=w.frames.length;
  assert.deepEqual(await savedIds(a),[sent.id]);
  assert.deepEqual(await savedIds(b),[]);
  assert.equal(w.frames.length,afterDelivery);
  w.before("peer.read",()=>new Response(null,{status:503}));
  await assert.rejects(b.read(sent.id));
  assert.deepEqual(await savedIds(b),[]);
  await a.db.change(s=>{s.rooms[0].dialog.peer.log[0].body.text="Wrong body"},w.clock());
  await assert.rejects(b.read(sent.id));
  assert.deepEqual(await savedIds(b),[]);
  await a.db.change(s=>{s.rooms[0].dialog.peer.log[0].body.text=request.text},w.clock());
  const beforeReads=w.frames.length;
  await Promise.all([b.read(sent.id),b.read(sent.id)]);
  assert.deepEqual(w.frames.slice(beforeReads).map(f=>f.kind),["peer.read","peer.read"]);
  const beforeHistory=w.frames.length;
  w.restart();
  for(const side of [a,b]) {
    const {items,next}=await side.history();
    assert.equal(items.length,1);
    assert.equal(next,null);
    const [item]=items;
    assert.equal(item.room,side.id);
    assert.equal(item.channel,channel);
    assert.equal(item.message,sent.id);
    assert.equal(item.direction,side===a?"outgoing":"incoming");
    assert.equal(item.text,request.text);
    assert.ok(Number.isSafeInteger(item.at));
    assert.doesNotMatch(JSON.stringify(item),/Private [AB]|whsec_|contextOnly/);
    const encrypted=side.sql.prepare("SELECT seq,bucket,entry,sealed FROM owner_history").all();
    assert.ok(encrypted.length>0);
    assert.ok(!JSON.stringify(encrypted).includes(request.text));
    assert.ok(!JSON.stringify(await side.status()).includes(request.text));
    const activity=await side.api({op:"activity"});
    assert.equal(activity.status,200);
    assert.ok(!(await activity.text()).includes(request.text));
  }
  assert.ok(!JSON.stringify(await b.state()).includes(request.text));
  assert.equal(w.frames.length,beforeHistory);
  assert.equal(w.events.length,1);
});

test("private history honors a local pause while a signed read is in flight",async t=>{
  const w=await directPair(t), {a,b}=w;
  const {id}=await a.post({text:"Pause at retrieval"});
  w.before("peer.read",()=>b.record(false));
  assert.equal((await b.read(id)).untrustedPeerData.untrusted[0].text,"Pause at retrieval");
  assert.equal((await b.history()).enabled,false);
  await b.record(true);
  await b.read(id);
  assert.deepEqual(await savedIds(b),[]);
  assert.deepEqual(await savedIds(a),[id]);
});

test("private history rolls back with an interrupted state transaction",async t=>{
  const w=await directPair(t), {a,b}=w;
  const {id}=await a.post();
  assert.deepEqual(await savedIds(b),[]);
  // Force the final revision update to fail after the synthetic in-memory
  // database has processed the archive insert in the same batch.
  b.sql.exec(`CREATE TEMP TRIGGER fail_history_test BEFORE UPDATE ON room_state
    WHEN EXISTS(SELECT 1 FROM owner_history WHERE sealed IS NOT NULL)
    BEGIN SELECT RAISE(ABORT,'synthetic interruption'); END`);
  await assert.rejects(b.read(id));
  assert.deepEqual(await savedIds(b),[]);
  b.sql.exec("DROP TRIGGER fail_history_test");
  await b.read(id);
  assert.deepEqual(await savedIds(b),[id]);
});

test("private history pause and erasure survive restart and repeated sends or reads without changing access",async t=>{
  const w=await directPair(t), {a,b}=w;
  const before=await Promise.all([a,b].map(unchanged));
  const args={clientId:uuid(),text:"Saved first"};
  const first=await a.post(args);
  await b.read(first.id);
  for(const side of [a,b]) await side.record(false);
  w.restart();
  const paused={turn:2,reply:first.id,text:"Do not save",clientId:uuid()};
  const second=await b.post(paused);
  await a.read(second.id);
  for(const side of [a,b]) {
    assert.equal((await side.history()).enabled,false);
    assert.deepEqual(await savedIds(side),[first.id]);
    await side.record(true);
  }
  w.restart();
  assert.equal((await b.post(paused)).id,second.id);
  await a.read(second.id);
  const third=await a.post({turn:3,reply:second.id,text:"Saved third"});
  await b.read(third.id);
  for(const side of [a,b]) assert.deepEqual(await savedIds(side),[third.id,first.id]);
  await b.erase(first.id);
  await a.erase();
  w.restart();
  assert.equal((await a.post(args)).id,first.id);
  await b.read(first.id);
  await a.read(third.id);
  assert.deepEqual(await savedIds(a),[]);
  assert.deepEqual(await savedIds(b),[third.id]);
  const next=await b.post({turn:4,reply:third.id,text:"Still authorized"});
  await a.read(next.id);
  assert.deepEqual(await savedIds(a),[next.id]);
  assert.deepEqual(await savedIds(b),[next.id,third.id]);
  assert.deepEqual(await Promise.all([a,b].map(unchanged)),before);
  assert.equal(w.events.length,4);
});

test("private history pages past 45 turns and remains local after message expiry, revocation and restart",async t=>{
  const w=await pair(t,{muted:true}), {a,b}=w;
  await a.sync();
  const sent=[];
  for(let turn=1;turn<=51;turn++) {
    // Several sends deliberately share one millisecond. A cursor must not
    // skip their siblings or overlap the preceding page.
    if (turn%10===1) w.advance(61000);
    const {id}=await a.post({turn,reply:sent.at(-1),initiate:true,text:"Trail note "+turn});
    sent.push(id);
    if(turn===1 || turn===51) await b.read(id);
  }
  const newest=sent.toReversed();
  const page=await a.history();
  assert.equal(page.items.length,20);
  assert.ok(Number.isSafeInteger(page.next));
  assert.deepEqual(page.items.map(item=>item.message),newest.slice(0,20));
  const last=await b.post({turn:52,reply:sent.at(-1),text:"Sent after page one"});
  await a.read(last.id);
  const tail=await a.history({before:page.next,limit:40});
  assert.equal(tail.next,null);
  assert.deepEqual(tail.items.map(item=>item.message),newest.slice(20));
  const full=[last.id,...newest], loaded=[last.id,sent.at(-1),sent[0]];
  const head=await a.history({limit:40});
  assert.equal(head.items.length,40);
  assert.deepEqual(head.items.map(item=>item.message),full.slice(0,40));
  assert.deepEqual(await savedIds(b),loaded);
  w.advance(retention+1);
  w.restart();
  await assert.rejects(b.read(sent.at(-1)));
  await b.revoke();
  w.restart();
  const traffic=w.frames.length;
  for(const side of [a,b]) {
    assert.equal((await side.row()).connection.state,"revoked");
    assert.equal(await side.phase(),undefined);
  }
  assert.deepEqual(await savedIds(a,{before:head.next}),full.slice(40));
  assert.deepEqual(await savedIds(b),loaded);
  await b.erase(last.id);
  assert.deepEqual(await savedIds(b),loaded.slice(1));
  await a.erase();
  assert.deepEqual(await savedIds(a),[]);
  assert.deepEqual(await savedIds(b),loaded.slice(1));
  assert.equal(w.frames.length,traffic);
  assert.deepEqual(w.events,[]);
});

test("private history rejects anonymous, other owner, cross-origin, public and signed peer access",async t=>{
  const w=await directPair(t), {a,b,room,link,channel,peer}=w;
  const canary="OWNER_HISTORY_ONLY_"+uuid();
  const {id}=await a.post({text:canary});
  const traffic=w.frames.length;
  const catalog=await a.rpc("tools/list",{});
  for(const [name,args] of [["conversation_history",{room}],["set_history",{room,allow:false}],
    ["delete_history",{room,message:id}]]) {
    assert.ok(catalog.result.tools.some(tool=>tool.name===name));
    for(const user of [null,b.owner]) {
      const reply=await a.rpc("tools/call",{name,arguments:args},user);
      assert.ok(reply.error || reply.result?.isError);
      assert.ok(!JSON.stringify(reply).includes(canary));
      const api=await a.api({op:name,...args},user);
      assert.equal(api.status,user?403:401);
      assert.ok(!(await api.text()).includes(canary));
    }
    assert.equal((await a.api({op:name,...args},a.owner,b.site)).status,403);
    const packet=await sign(await b.state(),a.site,name,{...args,channel,peer},w.clock());
    const denied=await a.receive(packet);
    assert.ok(!denied.ok);
    assert.ok(!(await denied.text()).includes(canary));
  }
  for(const path of ["/","/.well-known/dot-messaging.json","/conversation_history","/api?room="+room]) {
    const page=await a.publicPage(path);
    const raw=await page.text();
    assert.ok(!raw.includes(canary));
    assert.ok(!raw.includes(id));
  }
  for(const args of [{room:link},{room:uuid()},{limit:0},{limit:41},{before:-1},{before:1.5}])
    await assert.rejects(a.history(args));
  await assert.rejects(a.erase("invalid-id"));
  const history=await a.history();
  assert.equal(history.enabled,true);
  assert.deepEqual(history.items.map(item=>item.text),[canary]);
  assert.equal(w.frames.length,traffic);
});

test("private history separates topics even with the same two keys and rejects ciphertext substitution",async t=>{
  const w=await directPair(t), {a,b}=w;
  const first=await a.post({text:"First synthetic topic"});
  const topic="Synthetic gardening group";
  const {room}=await a.tool("create_direct",{site:b.site,fingerprint:b.pin,title:topic,scope,durable:true});
  const {peer,link}=await b.tool("request_direct",{room,site:a.site,fingerprint:a.pin});
  const {channel}=await b.tool("connect_peer",{room:link,peer,site:a.site,fingerprint:a.pin,
    title:topic,scope});
  await a.tool("sync_peer",{room,preferPeer:true});
  const text="Second synthetic topic";
  const second=await a.tool("channel_message",{room,channel,turn:1,text,clientId:uuid()});
  const traffic=w.frames.length;
  assert.deepEqual(await savedIds(a),[first.id]);
  assert.deepEqual(await savedIds(a,{room}),[second.id]);
  await a.erase(second.id);
  await a.record(false);
  assert.deepEqual(await savedIds(a,{room}),[second.id]);
  assert.equal((await a.history({room})).enabled,true);
  assert.deepEqual(await savedIds(a),[first.id]);
  const rows=a.sql.prepare("SELECT seq,bucket,sealed FROM owner_history WHERE sealed IS NOT NULL ORDER BY seq").all();
  assert.equal(rows.length,2);
  assert.notEqual(rows[0].bucket,rows[1].bucket);
  a.sql.prepare("UPDATE owner_history SET sealed=? WHERE seq=?").run(rows[1].sealed,rows[0].seq);
  const denied=await a.rpc("tools/call",{name:"conversation_history",arguments:{room:a.id}});
  assert.ok(denied.error || denied.result?.isError);
  assert.ok(!JSON.stringify(denied).includes(text));
  assert.equal(w.frames.length,traffic);
});

test("private history upgrade from 0.6.0 seeds only local, readable legacy bodies",async t=>{
  const old=await originalWorker(t);
  const w=await pair(t,{initial:old}), {a,b}=w;
  const first=await a.post({text:"Old outgoing"});
  const second=await b.post({turn:2,reply:first.id,text:"Old incoming"});
  const before=await Promise.all([a,b].map(unchanged));
  const traffic=w.frames.length;
  const schema=side=>side.sql.prepare("SELECT name FROM sqlite_schema WHERE name IN ('owner_history','owner_history_page') ORDER BY name").all().map(x=>x.name);
  assert.deepEqual(schema(a),[]);
  const saved=a.sql.prepare("SELECT revision,sealed FROM room_state WHERE id=1").get();
  a.restart();
  assert.deepEqual(schema(a),["owner_history","owner_history_page"]);
  assert.deepEqual(schema(b),[]);
  assert.deepEqual(a.sql.prepare("SELECT revision,sealed FROM room_state WHERE id=1").get(),saved);
  const host=await a.history();
  assert.deepEqual(host.items.map(item=>[item.message,item.direction]),
    [[second.id,"incoming"],[first.id,"outgoing"]]);
  assert.equal(w.frames.length,traffic);
  const third=await a.post({turn:3,reply:second.id,text:"Rolling update"});
  b.restart();
  const after=w.frames.length;
  assert.deepEqual(await savedIds(b),[]);
  assert.equal(w.frames.length,after);
  await b.read(third.id);
  assert.deepEqual(await savedIds(b),[third.id]);
  w.advance(retention+1);
  assert.equal((await b.sync()).transport,"p2p");
  w.restart();
  assert.deepEqual(await savedIds(a),[third.id,second.id,first.id]);
  assert.deepEqual(await savedIds(b),[third.id]);
  assert.deepEqual(await Promise.all([a,b].map(unchanged)),before);
});

test("private history with a 0.6.0 counterpart skips expired legacy bodies and requires actual reads",async t=>{
  const old=await originalWorker(t);
  const w=await pair(t,{initial:old}), {a,b}=w;
  b.restart();
  const first=await b.post({text:"Updated sender"});
  const second=await a.post({turn:2,reply:first.id,text:"Legacy reply"});
  assert.deepEqual(await savedIds(b),[first.id]);
  await b.read(second.id);
  assert.deepEqual(await savedIds(b),[second.id,first.id]);
  w.advance(retention+1);
  w.restart();
  const traffic=w.frames.length;
  assert.deepEqual(await savedIds(a),[]);
  assert.deepEqual(await savedIds(b),[second.id,first.id]);
  assert.equal(w.frames.length,traffic);
});

// Real Worker API, Site authentication and signed cross-Site exchanges. No
// read of this dashboard should initiate a peer request or a message fetch.
async function wireView(site,op="activity",args={}) {
  const res=await site.api({op,...args});
  assert.equal(res.status,200,op);
  assert.equal(res.headers.get("cache-control"),"no-store");
  return res.json();
}
test("wire viewer retains the exact signed notice and receipt, scoped to each owner, with local text on explicit inspection",async t=>{
  const w=await pair(t), {a,b}=w;
  await a.subscribe(); await b.subscribe();
  const text="Synthetic walking route <b>3</b>";
  const sent=await a.post({text});
  const notice=w.frames.find(f=>f.kind==="notice");
  assert.ok(notice);
  const before=w.frames.length;
  for (const side of [a,b]) {
    const v=await wireView(side);
    const archive=v.channels[0].archive;
    const event=v.events.find(e=>e.kind==="delivery" && e.protocol);
    assert.ok(event,"delivery did not link to exact packet");
    assert.ok(!JSON.stringify(v).includes(text));
    const detail=await wireView(side,"protocol_detail",{ref:event.protocol});
    assert.equal(detail.format,"exact");
    assert.equal(detail.kind,"notice");
    assert.equal(detail.direction,side===a?"outgoing":"incoming");
    assert.deepEqual(detail.packet,notice.packet);
    assert.equal(detail.digest,digest(notice.packet.body));
    assert.equal(detail.saved?.text,side===a?text:undefined);
    const page=await wireView(side,"protocol_page",{archive});
    assert.ok(page.items.some(i=>i.ref===event.protocol));
    assert.ok(page.items.some(i=>i.kind==="notice.ok"));
    assert.ok(!JSON.stringify(page).includes(text));
    const inline=await wireView(side,"protocol_page",{archive,inline:true});
    const {saved,...retained}=detail;
    assert.deepEqual(inline.items.find(i=>i.ref===event.protocol).detail,retained);
    assert.ok(!JSON.stringify(inline).includes(text));
    const input={op:"protocol_detail",ref:event.protocol};
    assert.equal((await side.api(input,null)).status,401);
    assert.equal((await side.api(input,side===a?ownerB:ownerA)).status,403);
    assert.equal((await side.api(input,side.owner,"https://other.synthetic.chatgpt.site")).status,403);
    assert.equal((await side.api({...input,room:side.id})).status,400);
    assert.equal((await (side===a?b:a).api(input)).status,404);
    assert.equal((await side.api({op:"protocol_page",archive},null)).status,401);
    assert.equal((await side.api({op:"protocol_page",archive},side===a?ownerB:ownerA)).status,403);
    await assert.rejects(side.tool(input.op,{ref:input.ref}));
  }
  assert.equal(w.frames.length,before);
  await b.read(sent.id);
  const seen=await wireView(b);
  const response=seen.events.find(e=>e.label.endsWith("read.ok"));
  assert.ok(response);
  const actual=await wireView(b,"protocol_detail",{ref:response.protocol});
  assert.equal(actual.saved.text,text);
  assert.equal(actual.format,"exact");
  assert.equal(JSON.parse(actual.packet.body).data.untrusted[0].text,text);
  const receiptCount=seen.events.length;
  assert.equal((await b.receive(notice.packet)).status,409);
  assert.equal((await wireView(b)).events.length,receiptCount);
  w.advance(20*60*1000); w.restart();
  assert.equal((await wireView(b,"protocol_detail",{ref:response.protocol})).saved.text,text);
  await b.erase(sent.id);
  assert.equal((await b.api({op:"protocol_detail",ref:response.protocol})).status,404);
  assert.equal((await wireView(b,"protocol_page",{archive:seen.channels[0].archive})).items.length,0);
  assert.ok((await wireView(a)).events.some(e=>e.protocol));
});

test("wire viewer captures a guest channel message safely and ties it to delivery, then fails closed on revocation",async t=>{
  const w=await pair(t), {a,b}=w;
  await a.subscribe();await b.subscribe();
  const text="Synthetic message body";
  const sent=await b.post({text});
  const req=w.frames.find(f=>f.kind==="channel.message").packet;
  const ticket=JSON.parse(req.body).data.ticket;
  assert.ok(ticket);
  const detailRequest=[];
  for (const side of [a,b]) {
    const v=await wireView(side);
    const e=v.events.find(e=>e.label.endsWith("channel.message"));
    assert.ok(e);
    if (side===a) assert.equal(v.events.find(e=>e.kind==="delivery").protocol,e.protocol);
    const detail=await wireView(side,"protocol_detail",{ref:e.protocol});
    assert.equal(detail.digest,digest(req.body));
    assert.equal(detail.format,"redacted");
    assert.equal(detail.packet,null);
    assert.equal(detail.data.text,text);
    assert.equal(detail.saved.text,text);
    const inline=await wireView(side,"protocol_page",{archive:v.channels[0].archive,inline:true});
    const {saved,...retained}=detail;
    assert.deepEqual(inline.items.find(i=>i.ref===e.protocol).detail,retained);
    for (const x of [ticket,req.sig,"Private A","Private B"]){
      assert.ok(!JSON.stringify(detail).includes(x));
      assert.ok(!JSON.stringify(inline).includes(x));
    }
    assert.ok(!JSON.stringify(await side.history()).includes(req.sig));
    detailRequest.push([side,e.protocol,v.channels[0].archive]);
  }
  await a.revoke();
  for(const [side,ref,archive] of detailRequest){
    assert.equal((await side.api({op:"protocol_detail",ref})).status,404);
    assert.equal((await side.api({op:"protocol_page",archive})).status,404);
    assert.equal((await side.api({op:"protocol_page",archive,inline:true})).status,404);
    assert.equal((await side.history()).items[0].message,sent.id);
    assert.ok(!(await wireView(side)).events.some(e=>e.protocol));
  }
});

test("inline wire pages are bounded, owner-only and separate from saved messages and metadata lists",async t=>{
  const w=await pair(t,{muted:true}), {a,b}=w;
  await a.sync();
  let id;
  for(let turn=1;turn<=11;turn++){
    if(turn===11)w.advance(61000);
    ({id}=await a.post({turn,reply:id,initiate:true,text:"Synthetic private log "+turn}));
  }
  const traffic=w.frames.length;
  const {archive,history:{selector}}=(await wireView(a)).channels[0];
  const input={op:"protocol_page",archive,inline:true};
  const meta=await wireView(a,"protocol_page",{archive});
  const queries=t.mock.method(a.binding,"prepare");
  const page=await wireView(a,"protocol_page",{archive,inline:true});
  assert.equal(page.items.length,20);
  assert.equal(page.next,meta.next);
  assert.ok(Number.isSafeInteger(page.next));
  assert.deepEqual(page.items.map(({detail,...item})=>item),meta.items);
  const tail=await wireView(a,"protocol_page",{archive,inline:true,before:page.next});
  assert.equal(tail.next,null);
  const all=[...page.items,...tail.items];
  assert.equal(all.length,22);
  assert.equal(new Set(all.map(i=>i.ref)).size,22);
  for(const item of all){
    assert.deepEqual(Object.keys(item).sort(),["at","detail","direction","kind","ref"]);
    assert.equal(item.detail.kind,item.kind);
    assert.ok(!Object.hasOwn(item.detail,"saved"));
  }
  assert.ok(!JSON.stringify(all).includes("Synthetic private log"));
  const sql=queries.mock.calls.map(c=>c.arguments[0]);
  queries.mock.restore();
  assert.equal(sql.filter(q=>q.includes("FROM owner_protocol")).length,2);
  assert.ok(!sql.some(q=>q.includes("owner_history")));
  const related={op:"message_protocol",selector,message:id};
  const linked=await wireView(a,"message_protocol",{selector,message:id});
  assert.equal(linked.items.length,2);
  for(const i of [...linked.items,...meta.items])
    assert.deepEqual(Object.keys(i).sort(),["at","direction","kind","ref"]);
  for(const inline of [false,null,1,"true",{},[true]])
    assert.equal((await a.api({...input,inline})).status,400);
  assert.equal((await a.api({...input,message:id})).status,400);
  assert.equal((await a.api({...related,inline:true})).status,400);
  assert.equal((await a.api({op:"protocol_detail",ref:meta.items[0].ref,inline:true})).status,400);
  assert.equal((await a.api(input,null)).status,401);
  assert.equal((await a.api(input,ownerB)).status,403);
  assert.equal((await a.api(input,ownerA,b.site)).status,403);
  assert.equal((await b.api(input)).status,404);
  await assert.rejects(a.tool("protocol_page",{archive,inline:true}));
  assert.equal(w.frames.length,traffic);
});

for(const action of ["erase","revoke"])test("inline wire pages withhold packets after a concurrent "+action,async t=>{
  const {a,b}=await pair(t);
  const text="Synthetic stale wire page";
  const {id}=await b.post({text});
  const {archive}=(await wireView(a)).channels[0];
  const input={op:"protocol_page",archive,inline:true};
  assert.ok((await (await a.api(input)).text()).includes(text));
  const prepare=a.binding.prepare;
  let raced=false;
  t.mock.method(a.binding,"prepare",query=>{
    const statement=prepare(query);
    if(!query.includes("FROM owner_protocol") || raced)return statement;
    return {bind(...args){return {async all(){
      const page=await statement.bind(...args).all();
      raced=true;
      if(action==="erase")await a.erase(id);
      else await a.revoke();
      return page;
    }}}};
  });
  const response=await a.api(input);
  assert.ok(raced);
  assert.equal(response.status,action==="erase"?409:404);
  assert.equal(response.headers.get("cache-control"),"no-store");
  assert.ok(!(await response.text()).includes(text));
});

test("wire viewer distinguishes signed P2P delivery from an approved body read, honors pause and never archives the channel ticket",async t=>{
  const w=await directPair(t), {a,b}=w;
  const text="Synthetic activity A";
  const first=await a.post({text});
  const input=w.frames.find(f=>f.kind==="peer.deliver").packet;
  const {ticket}=(await a.row()).dialog;
  for(const side of [a,b]){
    const v=await wireView(side);
    const e=v.events.find(e=>e.label.endsWith("peer.deliver"));
    assert.ok(e);
    const ref=e.protocol;
    assert.ok(v.events.some(e=>e.kind==="delivery" && e.protocol===ref));
    const detail=await wireView(side,"protocol_detail",{ref});
    assert.equal(detail.digest,digest(input.body));
    assert.deepEqual(detail.packet,input);
    assert.equal(JSON.parse(detail.packet.body).data.ref.id,first.id);
    assert.equal(detail.format,"exact");
    assert.equal(detail.saved?.text,side===a?text:undefined);
    assert.ok(!JSON.stringify(detail).includes(ticket));
  }
  await b.read(first.id);
  const response=(await wireView(b)).events.find(e=>e.label.endsWith("peer.read.ok"));
  const detail=await wireView(b,"protocol_detail",{ref:response.protocol});
  assert.equal(detail.format,"exact");
  assert.equal(JSON.parse(detail.packet.body).data.body.text,text);
  assert.ok(!JSON.stringify(detail).includes(ticket));
  const n=b.sql.prepare("SELECT COUNT(*) AS n FROM owner_protocol").get().n;
  await b.record(false);
  await b.post({turn:2,reply:first.id,text:"not retained locally"});
  assert.equal(b.sql.prepare("SELECT COUNT(*) AS n FROM owner_protocol").get().n,n);
  await b.erase();
  assert.equal(b.sql.prepare("SELECT COUNT(*) AS n FROM owner_protocol").get().n,0);
  assert.equal((await b.api({op:"protocol_detail",ref:response.protocol})).status,404);
  assert.ok(!JSON.stringify(w.events).includes(text));
});
