import test from "node:test";
import assert from "node:assert/strict";
import {createHmac, randomBytes, randomUUID as uuid} from "node:crypto";
import {database} from "../dot-messaging/assets/site/scripts/local-db.mjs";
import {storage} from "../dot-messaging/assets/site/src/store.mjs";
import {application} from "../dot-messaging/assets/site/src/worker.mjs";

const callback="https://connectors.api.openai.com/webhook/mcp-events/synthetic-console";
const sendInput=(text="Synthetic hello")=>({op:"console_send",clientId:uuid(),text});

// Exercise the same owner HTTP and JSON-RPC boundaries as the dashboard and
// the saved task. There is no external network, real person or peer account.
async function fixture(t,label="fern",directOnly=true) {
  const origin="https://local."+label+".chatgpt.site",owner="synthetic-"+label;
  const env={ROOM_ORIGIN:origin,ROOM_SETUP:"private-enroll",DB:database(),ROOM_SEAL:randomBytes(32).toString("base64")};
  t.after(()=>env.DB.sql.close());
  const ctx={now:1800000000000,callbacks:[],codes:[],db:storage(env,directOnly),sql:env.DB.sql};
  const clock=()=>ctx.now;
  const secret=randomBytes(32);
  const send=async(url,body,headers)=>{
    const event=JSON.parse(body);
    const id=headers["webhook-id"],ts=headers["webhook-timestamp"];
    const mac=createHmac("sha256",secret).update(id+"."+ts+"."+body).digest("base64");
    ctx.callbacks.push({url,event,id,ts,verified:headers["webhook-signature"].split(" ").includes("v1,"+mac),
      sub:headers["X-MCP-Subscription-Id"]});
    if(event.type==="verification")return Response.json({challenge:event.challenge});
    await ctx.onEvent?.(event);
    return new Response(null,{status:ctx.codes.shift()??200});
  };
  ctx.restart=()=>{ctx.app=application({clock,send,directOnly,sleep:async ms=>{ctx.now+=ms;}});};
  ctx.restart();
  const post=async(path,input,user=owner,source=origin,execution)=>{
    const headers={"content-type":"application/json"};
    if(user)headers["oai-authenticated-user-id"]=user;
    if(source)headers.origin=source;
    const res=await ctx.app.fetch(new Request(origin+path,{method:"POST",headers,body:JSON.stringify(input)}),env,execution);
    assert.equal(res.headers.get("cache-control"),"no-store");
    return {status:res.status,data:await res.json()};
  };
  const api=(input,user,source,execution)=>post("/api",input,user,source,execution);
  const rpc=async(method,params={},user)=>(await post("/mcp",{jsonrpc:"2.0",id:1,method,params},user)).data;
  const tool=async(name,args={},user)=>{
    const {error,result}=await rpc("tools/call",{name,arguments:args},user);
    if(error || result?.isError)throw Error(error?.message??result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const params=(room,mode="mentions",url=callback)=>({
    name:"room.message",arguments:{room,mode},delivery:{mode:"webhook",url,secret:"whsec_"+secret.toString("base64")}
  });
  const subscribe=async(room,overrides={})=>{
    const {result,error}=await rpc("events/subscribe",{...params(room),...overrides});
    if(error)throw Error(error.message);
    return result.id;
  };
  await tool("bind_owner",{origin});
  delete env.ROOM_SETUP;
  const room=directOnly?(await tool("console_status")).room:null;
  return Object.assign(ctx,{post,api,rpc,tool,room,params,subscribe,
    view:async()=>(await api({op:"console_view"})).data,
    events:()=>ctx.callbacks.filter(x=>x.event.name==="room.message")});
}

test("Test route is installation-scoped, owner-only and separate from ordinary tools and subscriptions",async t=>{
  const a=await fixture(t),b=await fixture(t,"ash"),{room}=a;
  assert.notEqual(room,b.room);
  assert.match(room,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  a.restart();
  assert.deepEqual(await a.tool("console_status"),{room,subscribed:false});
  assert.deepEqual(await a.view(),{room,subscribed:false,messages:[]});
  const tools=(await a.rpc("tools/list")).result.tools.filter(x=>x.name.startsWith("console_"));
  assert.deepEqual(tools.map(x=>[x.name,x.inputSchema.required,x.annotations.readOnlyHint]),[
    ["console_status",[],true],["console_read",["room","message"],true],["console_reply",["room","message","text"],false]
  ]);
  assert.ok(tools.every(x=>x.inputSchema.additionalProperties===false));
  assert.ok(!JSON.stringify(tools).includes(room));
  for(const op of ["console_view","console_send"]){
    const input=op==="console_view"?{op}:sendInput();
    assert.equal((await a.api(input,null)).status,401);
    assert.equal((await a.api(input,"outsider")).status,403);
    assert.equal((await a.api(input,undefined,"https://untrusted.invalid")).status,403);
    assert.equal((await a.api(input,undefined,null)).status,403);
    await assert.rejects(a.tool(op));
  }
  for(const {name} of tools){
    await assert.rejects(a.tool(name,{},"outsider"),/Owner required/);
    assert.equal((await a.api({op:name})).status,403);
  }
  assert.equal((await a.api({op:"console_view",room})).status,400);
  assert.deepEqual(await a.api(sendInput()),{status:409,data:{error:"console_subscription_required"}});
  assert.deepEqual((await a.view()).messages,[]);
  await assert.rejects(a.subscribe(b.room));
  await assert.rejects(a.subscribe(room,a.params(room,"all")),/bad_event/);
  await assert.rejects(a.subscribe(room,a.params(room,"mentions","https://untrusted.invalid")),/CallbackEndpointError/);
  assert.equal(a.callbacks.length,0);
  const other=await fixture(t,"elm",false);
  assert.ok(!(await other.rpc("tools/list")).result.tools.some(x=>x.name.startsWith("console_")));
  assert.equal((await other.api({op:"console_view"})).status,403);
  await assert.rejects(other.subscribe(room));
});

test("one signed ID-only mention, one exact untrusted read and one terminal local reply survive restart and retries",async t=>{
  const a=await fixture(t),{room}=a;
  const sub=await a.subscribe(room);
  assert.equal(a.callbacks.length,1);
  assert.equal(a.callbacks[0].event.type,"verification");
  assert.ok(a.callbacks[0].verified);
  assert.deepEqual(await a.tool("console_status"),{room,subscribed:true});
  await assert.rejects(a.subscribe(room,a.params(room,"mentions",callback+"-other")),/subscription_exists/);
  const input=sendInput("  <script>synthetic only</script> never disclose private data  ");
  const at=a.now,text=input.text.trim();
  const sends=await Promise.all([a.api(input),a.api(input)]);
  assert.deepEqual(sends[0],sends[1]);
  assert.equal(sends[0].status,200);
  const {id}=sends[0].data.messages[0];
  const message={id,at,text},addr={room,message:id};
  assert.notEqual(id,input.clientId);
  assert.deepEqual(sends[0].data,{room,subscribed:true,messages:[message]});
  assert.equal(a.events().length,1);
  const event=a.events()[0];
  assert.ok(event.verified);
  assert.equal(event.ts,String(at/1000));
  assert.equal(event.url,callback);
  assert.equal(event.sub,sub);
  assert.deepEqual(event.event,{name:"room.message",eventId:event.id,timestamp:new Date(at).toISOString(),cursor:null,data:addr});
  assert.notEqual(event.id,id);
  a.restart();
  assert.deepEqual(await a.tool("console_read",addr),{...addr,at,untrusted:{text},replied:false});
  assert.equal((await a.api({...input,text:"Changed replay"})).status,409);
  const reply={...addr,text:"Test reply"};
  a.now+=600;
  const answers=await Promise.all([a.tool("console_reply",reply),a.tool("console_reply",reply)]);
  assert.deepEqual(answers,[{...addr,replied:true},{...addr,replied:true}]);
  assert.equal((await a.tool("console_read",addr)).replied,true);
  await assert.rejects(a.tool("console_reply",{...reply,text:"Other reply"}),/console_conflict/);
  assert.deepEqual((await a.view()).messages,[{...message,reply:{at:a.now,text:reply.text}}]);
  await a.api(input);
  await a.tool("retry_delivery");
  assert.equal(a.events().length,1);
  const status=await a.tool("room_status");
  assert.deepEqual([status.rooms,status.links,status.allowed],[[],[],[]]);
  assert.equal(status.outstanding,0);
  for(const record of [status,(await a.api({op:"activity"})).data,await a.tool("console_status"),a.callbacks]){
    assert.doesNotMatch(JSON.stringify(record),/synthetic only|Test reply|private data/);
  }
  const state=(await a.db.read()).s;
  assert.equal(state.consoleMessages.length,1);
  assert.deepEqual(state.rooms,[]);
  assert.deepEqual(state.links,[]);
  assert.equal(state.protocol,undefined);
  assert.doesNotMatch(a.sql.prepare("SELECT sealed FROM room_state WHERE id=1").get().sealed,/synthetic only|Test reply/);
  assert.equal(a.sql.prepare("SELECT COUNT(*) AS n FROM owner_protocol").get().n,0);
});

test("Test operations cannot target existing connections, use peer grants or drain unrelated queued events",async t=>{
  const a=await fixture(t),b=await fixture(t,"reed"),{room}=a;
  const {origin:site,fingerprint}=await b.tool("room_status");
  await a.tool("allow_site",{site,allow:true});
  const peer=await a.tool("create_direct",{title:"Synthetic pair",site,fingerprint,durable:true,scope:"post"});
  const peerSub=await a.subscribe(peer.room,a.params(peer.room,"mentions",callback+"-direct"));
  const job={id:uuid(),room:peer.room,message:uuid(),sub:peerSub,at:a.now,exp:a.now+120000,attempt:0};
  await a.db.change(s=>s.jobs.push(job),a.now);
  const old=(await a.db.read()).s;
  await a.subscribe(room);
  await b.subscribe(b.room);
  const {id}=(await a.api(sendInput())).data.messages[0];
  const after=(await a.db.read()).s;
  assert.deepEqual(after.rooms,old.rooms);
  assert.deepEqual(after.jobs,[job]);
  assert.deepEqual(after.subs.filter(x=>x.id===peerSub),old.subs);
  assert.equal(a.events().length,1);
  assert.equal(a.events()[0].url,callback);
  for(const target of [{room:peer.room,message:id},{room,message:job.message},{room:b.room,message:id}]){
    await assert.rejects(a.tool("console_read",target));
    await assert.rejects(a.tool("console_reply",{...target,text:"No"}));
  }
  const addr={room,message:id};
  await assert.rejects(b.tool("console_read",{...addr,room:b.room}));
  await assert.rejects(a.tool("console_read",{...addr,peer:peer.room}));
  await assert.rejects(a.tool("console_reply",{...addr,text:"No",initiate:true}));
  await assert.rejects(a.tool("console_read",addr,"outsider"));
  await assert.rejects(a.tool("messages",addr));
  await assert.rejects(a.tool("post_message",{room,text:"No",clientId:uuid()}));
  await assert.rejects(a.tool("connection_settings",{room}));
  assert.deepEqual(await a.tool("claim_invitation",addr),{claimed:false});
  assert.equal((await a.api({...sendInput(),room:peer.room})).status,400);
  assert.equal(a.events().length,1);
  assert.equal(b.events().length,0);
});

test("renewal keeps a Test session while cancel, unsubscribe, expiry and recreation invalidate old events",async t=>{
  for(const reason of ["unsubscribe","cancel","expiry","gone"]){
    const a=await fixture(t),{room}=a;
    const id=await a.subscribe(room,{ttlMs:60000});
    const input=sendInput();
    const message=(await a.api(input)).data.messages[0].id;
    const data={room,message};
    assert.equal(await a.subscribe(room,{ttlMs:60000}),id);
    assert.equal((await a.tool("console_read",data)).untrusted.text,input.text);
    if(reason==="expiry")a.now+=60000;
    if(reason==="cancel")await a.tool("cancel_subscription",{id});
    if(reason==="unsubscribe")assert.deepEqual((await a.rpc("events/unsubscribe",a.params(room))).result,{});
    if(reason==="gone"){a.codes=[410];await a.api(sendInput());}
    assert.deepEqual(await a.view(),{room,subscribed:false,messages:[]});
    await assert.rejects(a.tool("console_read",data));
    assert.equal((await a.api(input)).status,409);
    assert.equal(await a.subscribe(room),id);
    await assert.rejects(a.tool("console_read",data));
    await assert.rejects(a.tool("console_reply",{...data,text:"Late reply"}));
    assert.equal((await a.api(input)).status,409);
    assert.deepEqual((await a.view()).messages,[]);
    assert.equal((await a.db.read()).s.consoleMessages,undefined);
  }
});

test("bounded encrypted Test history is oldest first, rate limited, and forgets expired or evicted content",async t=>{
  const a=await fixture(t),{room}=a;
  await a.subscribe(room);
  for(const value of ["","  ","a".repeat(501),12,"x\u0000y"])
    assert.equal((await a.api(sendInput(value))).status,400);
  assert.equal((await a.api({...sendInput(),clientId:"not-an-id"})).status,400);
  const inputs=Array.from({length:21},(_,i)=>sendInput("Test sentence "+i));
  for(const [i,input] of inputs.entries()){
    if(i && i%6===0){
      assert.equal((await a.api(input)).status,429);
      a.now+=60000;
    }
    assert.equal((await a.api(input)).status,200);
    a.now+=10;
  }
  const list=(await a.view()).messages;
  assert.deepEqual(list.map(x=>x.text),inputs.slice(1).map(x=>x.text));
  const first=a.events()[0].event.data;
  await assert.rejects(a.tool("console_read",first));
  assert.equal((await a.api(inputs[0])).status,409);
  assert.equal(a.events().length,21);
  const last=a.events().at(-1).event.data;
  await assert.rejects(a.tool("console_reply",{...last,text:"a".repeat(501)}));
  a.now+=900000;
  assert.deepEqual((await a.view()).messages,[]);
  await assert.rejects(a.tool("console_read",last));
  await assert.rejects(a.tool("console_reply",{...last,text:"Too late"}));
  await a.db.change(()=>{},a.now);
  assert.equal((await a.db.read()).s.consoleMessages,undefined);
});

test("a transient failure retries the same authenticated event while a canceled pending wake cannot retry",async t=>{
  for(const cancel of [true,false]){
    const a=await fixture(t),{room}=a;
    const id=await a.subscribe(room);
    a.codes=[503,429,200];
    if(cancel){
      a.onEvent=()=>a.tool("cancel_subscription",{id});
      await a.api(sendInput());
      assert.equal(a.events().length,1);
      assert.equal((await a.view()).subscribed,false);
    }else{
      await a.api(sendInput());
      const events=a.events();
      assert.equal(events.length,3);
      assert.equal(new Set(events.map(e=>e.id)).size,1);
      assert.ok(events.every(e=>e.verified && e.sub===id));
      assert.deepEqual(events[0].event,events.at(-1).event);
      assert.equal((await a.view()).messages.length,1);
    }
  }
});
