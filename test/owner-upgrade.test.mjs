// Run two independently keyed, synthetic installations of an actual previous ZIP.
// Both use the same bootstrap --update path as an owner. No external requests.
import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash,createHmac,randomBytes,randomUUID as uuid} from "node:crypto";
import {existsSync,mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {storage} from "../dot-messaging/assets/site/src/store.mjs";

const hash=value=>createHash("sha256").update(value).digest("hex");
const digest=value=>hash(JSON.stringify(value));
const installer="dot-messaging/scripts/bootstrap.mjs";
const topic="Synthetic garden exchange";

async function exercise(t,archive,checksum,protocol) {
  assert.equal(hash(readFileSync(archive)),checksum);
  const root=mkdtempSync(join(tmpdir(),"owner-history-upgrade-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  execFileSync("unzip",["-q",archive,"-d",root]);
  const {database}=await import(pathToFileURL(join(root,"dot-messaging/assets/site/scripts/local-db.mjs")));
  const peers=new Map(),callbacks=new Map(),wakes=[],frames=[];
  t.mock.method(globalThis,"fetch",async (url,init)=>{
    assert.equal(init.redirect,"error");
    if (peers.has(url)) {
      frames.push(JSON.parse(JSON.parse(init.body).body).kind);
      return peers.get(url)(new Request(url,init));
    }
    assert.ok(callbacks.has(url),"Only local test callbacks allowed");
    const {key,room}=callbacks.get(url);
    const h=new Headers(init.headers),id=h.get("webhook-id");
    const mac=createHmac("sha256",key).update(id+"."+h.get("webhook-timestamp")+"."+init.body).digest("base64");
    assert.ok(h.get("webhook-signature").split(" ").includes("v1,"+mac));
    const event=JSON.parse(init.body);
    if(event.type==="verification")return Response.json({challenge:event.challenge});
    assert.equal(event.name,"room.message");
    assert.equal(event.eventId,id);
    assert.equal(event.data.room,room);
    wakes.push(event.data);
    return new Response(null,{status:202});
  });

  async function install(label) {
    const site=join(root,label),project="appgprj_0123456789"+label;
    execFileSync(process.execPath,[join(root,installer),site,project]);
    const entry=pathToFileURL(join(site,"dist/server/index.js")).href;
    let worker=(await import(entry+"?prior")).default;
    const origin="https://direct."+label+".chatgpt.site";
    const env={ROOM_ORIGIN:origin,ROOM_SETUP:"private-enroll",ROOM_SEAL:randomBytes(32).toString("base64"),
      DB:database(),BUCKET:{}};
    const sql=env.DB.sql;
    t.after(()=>sql.close());
    const serve=req=>worker.fetch(req,env);
    peers.set(origin+"/room/v1",serve);
    const request=(path,obj,owner=label)=>serve(new Request(origin+path,{method:"POST",
      headers:{"Content-Type":"application/json",Origin:origin,"oai-authenticated-user-id":owner},
      body:JSON.stringify(obj)}));
    async function rpc(method,params){
      const response=await request("/mcp",{jsonrpc:"2.0",id:1,method,params});
      const {result,error}=await response.json();
      if(error||result?.isError)throw Error(error?.message??result.content[0].text);
      return result;
    }
    const tool=async(name,args={})=>JSON.parse((await rpc("tools/call",{name,arguments:args})).content[0].text);
    const {fingerprint}=await tool("bind_owner",{origin});
    delete env.ROOM_SETUP;
    // Compare digests so even a failed test cannot print private keys, webhook
    // secrets or local rules. Only dynamic delivery and audit state may change.
    async function authority(){
      const {s}=await storage(env,true).read();
      const {owner,key,allowed,subs,rooms,links}=s;
      const grants=[...rooms,...links].map(({id,direct,host,pub,peer,fingerprint,mode,until,members,
        connection,grant,sharing,imageReceipt,dialog})=>({id,direct,host,pub,peer,fingerprint,mode,until,
          members,connection,grant,sharing,imageReceipt,epoch:dialog?.peer?.epoch}));
      assert.equal(subs.length,1);
      assert.deepEqual(grants.map(g=>g.mode),["mentions","off"]);
      return digest({owner,origin:s.origin,key,allowed,subs,grants});
    }
    return {origin,tool,authority,target:{site:origin,fingerprint},
      api:(obj,user)=>request("/api",obj,user),
      async subscribe(room){
        const key=randomBytes(32),url="https://connectors.api.openai.com/webhook/mcp-events/upgrade-"+label;
        callbacks.set(url,{key,room});
        const delivery={mode:"webhook",url,secret:"whsec_"+key.toString("base64")};
        assert.ok((await rpc("events/subscribe",{name:"room.message",arguments:{room,mode:"mentions"},delivery})).id);
      },
      async upgrade(){
        const config=()=>readFileSync(join(site,".openai/hosting.json"),"utf8");
        const files=["room_state","owner_history",...(protocol?["owner_protocol"]:[])];
        const ciphertext=()=>digest(files.map(name=>sql.prepare("SELECT * FROM "+name).all()));
        const before=ciphertext(),settings=config();
        assert.equal(sql.prepare("SELECT count(*) AS n FROM owner_history WHERE sealed IS NOT NULL").get().n>0,true);
        if(protocol)assert.ok(sql.prepare("SELECT 1 FROM owner_protocol LIMIT 1").get());
        execFileSync(process.execPath,[installer,site,project,"--update"]);
        assert.deepEqual(JSON.parse(config()),JSON.parse(settings));
        for(const file of ["0001_owner_history.sql","0002_owner_protocol.sql"])
          sql.exec(readFileSync(join(site,"dist/drizzle",file),"utf8"));
        worker=(await import(entry+"?updated")).default;
        assert.equal(ciphertext(),before);
        assert.equal((await tool("room_status")).fingerprint,fingerprint);
      }
    };
  }

  const a=await install("alder"),b=await install("birch");
  assert.notEqual(a.target.fingerprint,b.target.fingerprint);
  for(const [local,other] of [[a,b],[b,a]])await local.tool("allow_site",{site:other.origin,allow:true});
  async function open(title,muted){
    const scope="negotiate";
    const {room}=await a.tool("create_direct",{title,...b.target,durable:true,scope,muted,steering:"Synthetic A"});
    const {peer,link}=await b.tool("request_direct",{room,...a.target});
    const {channel}=await b.tool("connect_peer",{room:link,peer,...a.target,title,scope,muted,steering:"Synthetic B"});
    assert.equal((await a.tool("sync_peer",{room,preferPeer:true})).transport,"p2p");
    return {room,link,channel,peer};
  }
  const {room,link,channel,peer}=await open(topic,false);
  const quiet=await open("Other synthetic topic",true);
  await a.subscribe(room);
  await b.subscribe(link);
  await a.tool("set_sharing",{room,channel,peer,fingerprint:b.target.fingerprint,revision:"none",policy:"Synthetic local rule"});
  await b.tool("set_image_receipt",{room:link,peer,fingerprint:a.target.fingerprint,title:topic,revision:"none",allow:true});
  const consent=()=>Promise.all([a.authority(),b.authority()]);
  const approved=await consent();
  const send=(local,turn,reply,text)=>({room:local===a?room:link,channel,clientId:uuid(),turn,reply,text});
  async function exchange(from,input) {
    const dest=from===a?b:a,here=dest===a?room:link;
    const expected=wakes.length+1;
    const {id}=await from.tool("channel_message",input);
    assert.equal(wakes.length,expected);
    assert.deepEqual(wakes.at(-1),{room:here,message:id});
    const read=await dest.tool("messages",wakes.at(-1));
    assert.equal((read.untrustedPeerData??read).untrusted[0].text,input.text);
    return id;
  }
  const initial=send(a,1,undefined,"Synthetic message before upgrade");
  const first=await exchange(a,initial);
  await a.upgrade();
  assert.deepEqual(await consent(),approved);
  assert.equal((await a.tool("channel_message",initial)).id,first);
  assert.equal(wakes.length,1);
  const second=await exchange(b,send(b,2,first,"Mixed version reply"));
  await b.upgrade();
  assert.deepEqual(await consent(),approved);
  const third=await exchange(a,send(a,3,second,"Both upgraded"));
  const fourth=await exchange(b,send(b,4,third,"Confirmed after upgrade"));
  assert.equal(wakes.length,4);
  assert.ok(frames.includes("peer.deliver"));
  assert.deepEqual(await consent(),approved);
  assert.ok(!frames.includes("agent.read"));
  const traffic=frames.length;
  for(const [side,id] of [[a,room],[b,link]]){
    const ids=[fourth,third,second,first];
    const history=await side.tool("conversation_history",{room:id});
    assert.deepEqual(history.items.map(i=>i.message),ids);
    const view=await (await side.api({op:"activity"})).json();
    const entry=view.channels.find(c=>c.topic===topic);
    assert.equal(entry.history.capacity,null);
    const {selector}=entry.history;
    const input={op:"conversation_history",selector,limit:20};
    assert.equal((await side.api(input,"outsider")).status,403);
    const page=await (await side.api(input)).json();
    assert.deepEqual(page.items.map(i=>i.message),ids);
    assert.equal(page.items.at(-1).text,initial.text);
    if(protocol){
      const record=await (await side.api({op:"message_protocol",selector,message:first})).json();
      assert.ok(record.items.length);
      const detail=await (await side.api({op:"protocol_detail",ref:record.items[0].ref})).json();
      assert.equal(detail.saved.message,first);
      assert.equal(detail.saved.text,initial.text);
    }
  }
  assert.equal(frames.length,traffic,"Local inspection must not fetch peer data");
  await a.tool("channel_message",{room:quiet.room,channel:quiet.channel,turn:1,text:"Muted topic",clientId:uuid()});
  assert.equal(wakes.length,4);
  assert.deepEqual(await consent(),approved);
}

test("published 0.7.0 ZIP upgrades in place with both signed delivery directions, original credentials and private history",
  t=>exercise(t,"downloads/dot-messaging-0.7.0.zip","9f131a1923a5190026b840c14a5019a59f7840919a76fbb2d73f30ae9acf6145",false));

test("0.9.0 ZIP upgrades with unchanged consent, delivery, packet history and no implicit read disclosures",
  t=>exercise(t,"downloads/dot-messaging-0.9.0.zip","2289219ad026506ffed536fa46e8f3203dc7a4fc010a2488f3f95767297d395a",true));

// A private candidate is intentionally absent from public source distributions.
const priorCandidate="release/dot-messaging-0.8.0.zip";
if(existsSync(priorCandidate))test("prior 0.8.0 candidate also preserves encrypted packets and their saved-message links",
  t=>exercise(t,priorCandidate,"dee38fe4ace1c6ac36e78cef1259657f12013bbeb1ac907a73fb12742df7b7b1",true));
