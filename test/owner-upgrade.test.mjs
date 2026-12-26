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
const targetVersion=JSON.parse(readFileSync(new URL("../package.json",import.meta.url))).version;
// One synthetic 1 x 1 RGB pixel shared by the two isolated profile fixtures.
const avatar="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgZGIGAAAOAAfXb+R4AAAAAElFTkSuQmCC";

async function exercise(t,archive,checksum,protocol,scenario=null) {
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
      headers:{"Content-Type":"application/json",Origin:origin,...(owner?{"oai-authenticated-user-id":owner}:{})},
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
        connection,grant,sharing,sharingEdit,sharingRevision,instructionEdit,imageReceipt,readReceipts,dialog})=>
        ({id,direct,host,pub,peer,fingerprint,mode,until,members,connection,grant,sharing,sharingEdit,
          sharingRevision,instructionEdit,imageReceipt,readReceipts,epoch:dialog?.peer?.epoch}));
      assert.equal(subs.length,1);
      assert.deepEqual(grants.map(g=>g.mode),["mentions","off"]);
      return digest({owner,origin:s.origin,key,allowed,subs,grants,incoming:s.incoming});
    }
    // Rehearse the actual 0.9.1 owner editor and one live link on an isolated Site.
    async function prepareManualProfile(){
      const name="Garden Dot";
      assert.equal((await request("/profile",{op:"dot_profile",name,avatar})).status,200);
      const {url,revision}=await tool("invite_create",{replace:false,singleUse:true});
      const [token,pin]=new URL(url).hash.slice(1).split(".");
      assert.equal(pin,fingerprint);
      const resolve=async()=>{
        const response=await request("/invite",{op:"resolve",token,fingerprint},null);
        assert.equal(response.status,200);
        return response.json();
      };
      const before=await resolve();
      assert.ok(before.avatar && before.name===name);
      const state=async(includeLink=true)=>{
        const {s}=await storage(env,true).read();
        return digest({invite:includeLink?s.invite:undefined,route:s.inviteRoute,inbox:s.inbox,
          history:sql.prepare("SELECT * FROM owner_history ORDER BY seq").all(),
          packets:sql.prepare("SELECT * FROM owner_protocol ORDER BY seq").all()});
      };
      const unchanged=await state();
      const retained=await state(false);
      const traffic=[wakes.length,frames.length];
      return async()=>{
        const status=await tool("profile_status");
        assert.deepEqual(status,{origin,fingerprint,revision:"legacy",inviteRevision:revision,
          active:true,configured:true,hasAvatar:true,mode:"manual"});
        assert.deepEqual(await resolve(),before);
        if(scenario==="legacy-invite"){
          const legacy=(await storage(env,true).read()).s.invite;
          assert.ok(legacy.digest===hash(token) && !legacy.seed && !legacy.handle);
          assert.equal(new URL(url).pathname,"/invite");
          const shell=await serve(new Request(origin+"/invite"));
          assert.equal(shell.status,200);
          const generic=await shell.text();
          assert.ok(!generic.includes("og:") && ![name,token,fingerprint,before.avatar].some(s=>generic.includes(s)));
          // A hash-only link still resolves. Reopening it cannot rotate or consume it.
          for(let i=0;i<2;i++){
            assert.deepEqual(await tool("invite_link",{revision}),{revision,unavailable:true});
            assert.deepEqual(await resolve(),before);
          }
          await assert.rejects(tool("invite_create",{singleUse:true,replace:false}),/invite_changed/);
          assert.equal(await state(),unchanged);
          const reset=await tool("invite_create",{singleUse:true,replace:true,revision});
          assert.notEqual(reset.revision,revision);
          assert.equal((await request("/invite",{op:"resolve",token,fingerprint},null)).status,404);
          await assert.rejects(tool("invite_link",{revision}),/invite_changed/);
          const current=new URL(reset.url);
          assert.equal(current.origin,origin);
          assert.ok(/^\/invite\/[A-Za-z0-9_-]{43}$/.test(current.pathname) && !current.search);
          const handle=current.pathname.slice("/invite/".length);
          const [fresh,pin]=current.hash.slice(1).split(".");
          assert.ok(fresh!==token && fresh!==handle && pin===fingerprint);
          const get=await serve(new Request(origin+current.pathname));
          assert.equal(get.status,200);
          const html=await get.text();
          assert.ok(html.includes("og:image") && html.includes(name));
          assert.ok(![token,fresh,pin].some(s=>html.includes(s)));
          const newArgs={revision:reset.revision};
          const after=await state();
          assert.equal((await request("/api",{op:"invite_link",...newArgs},"outsider")).status,403);
          assert.equal((await request("/api",{op:"invite_link",...newArgs},null)).status,401);
          assert.equal(digest(await tool("invite_link",newArgs)),digest(reset));
          const resolved=await request("/invite",{op:"resolve",handle,token:fresh,fingerprint},null);
          assert.equal(resolved.status,200);
          assert.deepEqual(await resolved.json(),before);
          assert.equal(await state(),after);
          assert.equal(await state(false),retained);
          assert.deepEqual(await tool("profile_status"),{...status,inviteRevision:reset.revision});
          assert.deepEqual([wakes.length,frames.length],traffic);
          return;
        }
        const args={origin,fingerprint,revision:status.revision,inviteRevision:revision,
          name:"New Garden Dot",appearance:"keep"};
        await assert.rejects(tool("sync_dot_profile",{...args,intent:"setup"}),/refresh_required/);
        assert.deepEqual(await tool("profile_status"),status);
        assert.deepEqual(await resolve(),before);
        assert.equal(await state(),unchanged);
        const saved=await tool("sync_dot_profile",{...args,intent:"refresh"});
        assert.ok(saved.saved && saved.changed && saved.hasAvatar && saved.revision!=="legacy");
        assert.deepEqual(await tool("profile_status"),{...status,revision:saved.revision,mode:"primary"});
        const identity=(await (await request("/api",{op:"activity"})).json()).identity;
        assert.equal(identity.name,args.name);
        assert.equal(identity.avatar,before.avatar);
        assert.deepEqual(identity.invite,{active:true,singleUse:true,revision,pending:false});
        assert.deepEqual(await resolve(),{...before,name:args.name});
        assert.equal(await state(),unchanged);
        assert.deepEqual([wakes.length,frames.length],traffic);
      };
    }
    async function preparePrimaryProfile(){
      const before=await tool("profile_status");
      assert.equal(before.mode,"unset");
      assert.equal(before.active,false);
      const name="Synthetic Garden Dot";
      await tool("sync_dot_profile",{origin,fingerprint,name,appearance:"png",avatar,intent:"setup",
        revision:before.revision,inviteRevision:before.inviteRevision});
      const invite=await tool("invite_create",{replace:false,singleUse:false});
      const path=new URL(invite.url).pathname;
      const status=await tool("profile_status");
      assert.ok(status.active && status.mode==="primary" && status.hasAvatar);
      const readIdentity=async()=> (await (await request("/api",{op:"activity"})).json()).identity;
      const identity=await readIdentity();
      assert.ok(identity.name===name && identity.avatar && !identity.invite.singleUse);
      const card=async()=>{
        const response=await serve(new Request(origin+path+"/card.png"));
        assert.equal(response.status,200);
        assert.equal(response.headers.get("content-type"),"image/png");
        return hash(Buffer.from(await response.arrayBuffer()));
      };
      const imageDigest=await card();
      // No additional self lookup, syncing, link creation or write is needed on upgrade.
      return async()=>{
        assert.deepEqual(await tool("profile_status"),status);
        const {address,...previousFields}=await readIdentity();
        assert.deepEqual(address,{enabled:false,revision:"none"});
        const {address:previousAddress,...oldFields}=identity;
        if(previousAddress)assert.deepEqual(address,previousAddress);
        assert.equal(digest(previousFields),digest(oldFields));
        assert.equal(digest(await tool("invite_link",{revision:invite.revision})),digest(invite));
        assert.equal(await card(),imageDigest);
        assert.equal((await request("/api",{op:"invite_link",revision:invite.revision},"outsider")).status,403);
      };
    }
    // Older installers could finish with just a name. An existing approved
    // invitation must stay usable and revocable without allowing a new one.
    async function prepareNameOnlyProfile(){
      const name="Synthetic Garden Dot";
      const sync={origin,fingerprint,name,appearance:"keep",intent:"setup"};
      await tool("sync_dot_profile",{...sync,revision:"none",inviteRevision:"none"});
      const create={replace:false,singleUse:false};
      const original=await tool("invite_create",create);
      const {revision}=original;
      const link=new URL(original.url);
      const [token]=link.hash.slice(1).split(".");
      const resolve=()=>request("/invite",{op:"resolve",token,fingerprint,handle:link.pathname.split("/")[2]},null);
      const before=await tool("profile_status");
      assert.ok(before.active && before.mode==="primary" && !before.hasAvatar);
      assert.equal(before.inviteRevision,revision);
      return async()=>{
        const traffic=[wakes.length,frames.length];
        assert.deepEqual(await tool("profile_status"),before);
        await assert.rejects(tool("invite_create",{...create,replace:true,revision}),/profile_incomplete/);
        assert.equal(digest(await tool("invite_link",{revision})),digest(original));
        assert.deepEqual(await (await resolve()).json(),{name,avatar:null});
        assert.equal((await request("/api",{op:"invite_revoke",revision},"outsider")).status,403);
        assert.deepEqual(await tool("invite_revoke",{revision}),{revoked:true});
        assert.equal((await resolve()).status,404);
        const inactive=await tool("profile_status");
        assert.deepEqual(inactive,{...before,active:false,inviteRevision:"none"});
        await assert.rejects(tool("invite_create",create),/profile_incomplete/);
        const refresh={...sync,intent:"refresh",revision:inactive.revision,inviteRevision:"none"};
        await assert.rejects(tool("sync_dot_profile",refresh),/profile_incomplete/);
        assert.deepEqual(await tool("profile_status"),inactive);
        const synced=await tool("sync_dot_profile",{...refresh,appearance:"png",avatar});
        assert.ok(synced.changed && synced.hasAvatar);
        assert.equal((await tool("profile_status")).active,false,"Profile sync cannot activate an invitation");
        const fresh=await tool("invite_create",create);
        assert.notEqual(fresh.revision,revision);
        assert.equal((await serve(new Request(origin+new URL(fresh.url).pathname+"/card.png"))).status,200);
        assert.equal((await resolve()).status,404);
        assert.deepEqual([wakes.length,frames.length],traffic);
      };
    }
    return {origin,tool,authority,prepareManualProfile,preparePrimaryProfile,prepareNameOnlyProfile,target:{site:origin,fingerprint},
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
        if(scenario==="primary" || scenario==="name-only")
          assert.equal((await rpc("initialize",{})).serverInfo.version,archive.match(/-(\d+\.\d+\.\d+)\.zip$/)[1]);
        assert.equal(sql.prepare("SELECT count(*) AS n FROM owner_history WHERE sealed IS NOT NULL").get().n>0,true);
        if(protocol)assert.ok(sql.prepare("SELECT 1 FROM owner_protocol LIMIT 1").get());
        execFileSync(process.execPath,[installer,site,project,"--update"]);
        assert.deepEqual(JSON.parse(config()),JSON.parse(settings));
        for(const file of ["0001_owner_history.sql","0002_owner_protocol.sql"])
          sql.exec(readFileSync(join(site,"dist/drizzle",file),"utf8"));
        worker=(await import(entry+"?updated")).default;
        assert.equal((await rpc("initialize",{})).serverInfo.version,targetVersion);
        assert.equal(ciphertext(),before);
        assert.equal((await tool("room_status")).fingerprint,fingerprint);
        for(const [user,status] of [[label,200],[null,401],["outsider",403]]){
          const headers=user?{"oai-authenticated-user-id":user}:{};
          assert.equal((await serve(new Request(origin+"/admin",{headers}))).status,status);
        }
        assert.equal(ciphertext(),before);
      }
    };
  }

  const a=await install("alder"),b=await install("birch");
  assert.notEqual(a.target.fingerprint,b.target.fingerprint);
  for(const [local,other] of [[a,b],[b,a]])await local.tool("allow_site",{site:other.origin,allow:true});
  const primary=scenario==="primary";
  const behavior=scenario==="behavior" || primary;
  let claimedNotice;
  async function open(title,muted){
    const scope="negotiate";
    const {room}=await a.tool("create_direct",{title,...b.target,durable:true,scope,muted,steering:"Synthetic A"});
    const {peer,link}=await b.tool("request_direct",{room,...a.target});
    if(behavior && !muted)await a.subscribe(room);
    const {channel}=await b.tool("connect_peer",{room:link,peer,...a.target,title,scope,muted,steering:"Synthetic B"});
    if(behavior && !muted){
      assert.equal(wakes.length,1);
      claimedNotice=wakes.shift();
      assert.equal(claimedNotice.room,room);
      assert.deepEqual(await a.tool("claim_notice",claimedNotice),{claimed:true});
    }
    assert.equal((await a.tool("sync_peer",{room,preferPeer:true})).transport,"p2p");
    return {room,link,channel,peer};
  }
  const {room,link,channel,peer}=await open(topic,false);
  const quiet=await open("Other synthetic topic",true);
  if(!behavior)await a.subscribe(room);
  await b.subscribe(link);
  const rule=await a.tool("set_sharing",{room,channel,peer,fingerprint:b.target.fingerprint,revision:"none",policy:"Synthetic local rule"});
  await b.tool("set_image_receipt",{room:link,peer,fingerprint:a.target.fingerprint,title:topic,revision:"none",allow:true});
  let expectedSettings;
  if(primary){
    const initial=await a.tool("connection_settings",{room});
    const expiresAt=Date.now()+86400000;
    await a.tool("set_incoming",{revision:initial.incoming.revision,instructions:"Prioritize garden decisions."});
    await a.tool("set_connection_instructions",{room,peer,fingerprint:b.target.fingerprint,
      revision:initial.revision,instructions:"Keep garden replies short."});
    await a.tool("set_sharing",{room,peer,channel,fingerprint:b.target.fingerprint,
      revision:rule.revision,policy:"Synthetic local rule",expiresAt});
    expectedSettings=await a.tool("connection_settings",{room});
    assert.ok(expectedSettings.sharing.active && expectedSettings.sharing.expiresAt===expiresAt);
    assert.equal(expectedSettings.instructions,"Keep garden replies short.");
    assert.equal(expectedSettings.incoming.instructions,"Prioritize garden decisions.");
    assert.deepEqual(await b.tool("set_read_receipts",{room:link,peer,...a.target,title:topic,allow:true}),{allow:true});
  }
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
    if(primary){
      const args={room:here,message:id};
      if(dest===b)assert.deepEqual(await b.tool("ack_message",args),{acknowledged:true});
      else await assert.rejects(a.tool("ack_message",args),/not_eligible/);
      assert.equal(wakes.length,expected,"A receipt cannot create a wake");
    }
    return id;
  }
  const initial=send(a,1,undefined,"Synthetic message before upgrade");
  const first=await exchange(a,initial);
  const verifyProfile=primary ? await a.preparePrimaryProfile() :
    scenario==="name-only" ? await a.prepareNameOnlyProfile() :
    ["manual-refresh","legacy-invite"].includes(scenario) ? await a.prepareManualProfile() : null;
  await a.upgrade();
  if(verifyProfile)await verifyProfile();
  if(behavior){
    assert.deepEqual(await a.tool("claim_notice",claimedNotice),{claimed:false});
    const {sharing}=await a.tool("connection_settings",{room});
    assert.equal(sharing.policy,"Synthetic local rule");
    if(primary)assert.deepEqual(sharing,expectedSettings.sharing);
    else {
      assert.equal(sharing.revision,rule.revision);
      assert.equal(sharing.source,"legacy");
      assert.equal(sharing.expiresAt,null);
    }
    assert.equal(sharing.active,true);
    assert.equal((await a.tool("connection_settings",{room:quiet.room})).sharing.active,false);
    await assert.rejects(a.tool("set_sharing",{room,channel,peer,fingerprint:b.target.fingerprint,revision:"none",policy:""}));
  }
  assert.deepEqual(await consent(),approved);
  assert.equal((await a.tool("channel_message",initial)).id,first);
  assert.equal(wakes.length,1);
  const second=await exchange(b,send(b,2,first,"Mixed version reply"));
  await b.upgrade();
  if(primary){
    assert.deepEqual(await b.tool("ack_message",{room:link,message:first}),{acknowledged:true,duplicate:true});
    assert.equal((await b.tool("profile_status")).mode,"unset");
    assert.equal((await b.tool("profile_status")).active,false);
    assert.equal(frames.filter(k=>k==="agent.read").length,1);
    await verifyProfile();
  }
  assert.deepEqual(await consent(),approved);
  const third=await exchange(a,send(a,3,second,"Both upgraded"));
  const fourth=await exchange(b,send(b,4,third,"Confirmed after upgrade"));
  assert.equal(wakes.length,4);
  assert.ok(frames.includes("peer.deliver"));
  assert.deepEqual(await consent(),approved);
  assert.equal(frames.filter(k=>k==="agent.read").length,primary?2:0);
  const traffic=frames.length;
  for(const [side,id] of [[a,room],[b,link]]){
    const ids=[fourth,third,second,first];
    const history=await side.tool("conversation_history",{room:id});
    assert.deepEqual(history.items.map(i=>i.message),ids);
    const view=await (await side.api({op:"activity"})).json();
    const entry=view.channels.find(c=>c.topic===topic);
    assert.equal(entry.history.capacity,null);
    const {selector}=entry.history;
    if(behavior){
      const incoming=await side.tool("incoming_settings");
      const edited=primary && side===a;
      assert.equal(incoming.source,edited?"owner_chat":"default");
      assert.ok(incoming.defaultInstructions);
      assert.equal(incoming.instructions,edited?expectedSettings.incoming.instructions:incoming.defaultInstructions);
      const settings=await side.tool("connection_settings",{room:id});
      if(edited)assert.deepEqual(settings,{
        ...expectedSettings,
        effectiveInstructions:expectedSettings.instructions,
        defaultInstructions:expectedSettings.incoming.instructions,
        incoming:{...expectedSettings.incoming,defaultInstructions:"Notify me privately when messages arrive. Ask before sharing personal context unless I’ve already approved it. Keep these instructions up to date based on my feedback in our private chat."}
      });
      if(primary)assert.deepEqual(history.items.filter(i=>i.agentReadAt).map(i=>i.message),[third,first]);
      assert.deepEqual(settings.incoming,incoming);
      assert.deepEqual(await (await side.api({op:"connection_settings",selector})).json(),settings);
      assert.equal(settings.scope,"negotiate");
      assert.equal(settings.channel,channel);
      assert.equal(settings.sharing.active,side===a);
      const state=await side.tool("room_status");
      const grant=side===a?state.rooms[0].members[0]:state.links[0].grant;
      assert.equal(grant.steering,edited?expectedSettings.instructions:side===a?"Synthetic A":"Synthetic B");
      assert.equal(settings.instructions,grant.steering);
      assert.equal(settings.source,edited?"owner_chat":"legacy");
      assert.ok(!JSON.stringify(settings).includes(side===a?"Synthetic B":"Synthetic A"));
    }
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

test("0.9.1 ZIP preserves a manual profile and active link until an authorized primary Dot refresh",
  t=>exercise(t,"downloads/dot-messaging-0.9.1.zip","ce3c1014a960e0e3ee5514829b28fd2bd8f992621b229efebbc45e9ba00f579e",true,"manual-refresh"));

test("0.9.1 digest-only invitation survives upgrade until an explicit owner reset creates a recoverable preview link",
  t=>exercise(t,"downloads/dot-messaging-0.9.1.zip","ce3c1014a960e0e3ee5514829b28fd2bd8f992621b229efebbc45e9ba00f579e",true,"legacy-invite"));

test("0.9.1 owner defaults preserve claimed notifications, scoped steering and the active local rule without broadening consent",
  t=>exercise(t,"downloads/dot-messaging-0.9.1.zip","ce3c1014a960e0e3ee5514829b28fd2bd8f992621b229efebbc45e9ba00f579e",true,"behavior"));

test("0.9.2 ZIP keeps the primary profile, reusable invite, expiring rule, owner guidance, subscriptions and signed receipt state",
  t=>exercise(t,"downloads/dot-messaging-0.9.2.zip","9fe2ee753024dac62e52e4e073fd796d9b8cb7583afc7de22e90acca1d12c390",true,"primary"));

const priorZip="downloads/dot-messaging-0.9.3.zip";
const priorChecksum="2e07785945af5a947f4972ae01b6b0ef96b04e0aa0ad725aba10d67eb7fb6442";
test("0.9.3 ZIP keeps the primary avatar, reusable invite, grants, subscriptions and signed receipts across the admin split",
  t=>exercise(t,priorZip,priorChecksum,true,"primary"));
test("0.9.3 name-only invitation survives until owner revocation and requires a primary avatar before new issuance",
  t=>exercise(t,priorZip,priorChecksum,true,"name-only"));

test("0.9.4 ZIP preserves the owner display, current invitation and connections across the public logo update",
  t=>exercise(t,"downloads/dot-messaging-0.9.4.zip","8af00dcc3a0dce4056ab5b5905e868405dd4575064130b20b6514c2dd8b2241e",true,"primary"));

// A private candidate is intentionally absent from public source distributions.
const priorCandidate="release/dot-messaging-0.8.0.zip";
if(existsSync(priorCandidate))test("prior 0.8.0 candidate also preserves encrypted packets and their saved-message links",
  t=>exercise(t,priorCandidate,"dee38fe4ace1c6ac36e78cef1259657f12013bbeb1ac907a73fb12742df7b7b1",true));

test("0.9.5 preserves instructions, sharing, active image decisions and history when upgrading Permissions",
  t=>exercise(t,"downloads/dot-messaging-0.9.5.zip","6b577ad6f249efde87af5e3ae573357e35ae21b13be18220c00a3fce25de1253",true,"primary"));

test("0.9.6 ZIP preserves the primary profile, invitations, grants, subscriptions and history across the connection list update",
  t=>exercise(t,"downloads/dot-messaging-0.9.6.zip","2bf63f96c6306593e4f0f29b29294ba1ed1bd16cd79d0c72b71c92a646058435",true,"primary"));

test("0.9.7 ZIP preserves the primary profile, invitations, grants, subscriptions and history across the Events update",
  t=>exercise(t,"downloads/dot-messaging-0.9.7.zip","9221c4307d3e297d9967c456a86665ac0a0753370ae2352e333ba4d9b52a5820",true,"primary"));

test("0.9.13 ZIP preserves existing profile, invitation, signed receipts, grants, subscriptions and history across the handoff update",
  t=>exercise(t,"downloads/dot-messaging-0.9.13.zip","95033b399d59460c82b2848f5f95579b11734be2fec0b9e3f01c9324fe70eb9a",true,"primary"));

test("0.9.14 ZIP preserves subscription, invitation, profile, grants and history before enabling address requests",
  t=>exercise(t,"downloads/dot-messaging-0.9.14.zip","f84e30bd85e951e0cfd8c64394ba8e19934323ae2a81a3dde110eed613ddcd64",true,"primary"));

test("0.9.15 ZIP preserves profile, invitation, subscriptions, settings and private history with no default identity sharing",
  t=>exercise(t,"downloads/dot-messaging-0.9.15.zip","c458c080d0be827f6c8445a1c3355753d2d2bd7d057cbced88d5c667dc12ddc6",true,"primary"));

test("0.9.16 ZIP preserves profile, invitation, subscriptions, settings and private history when adding navigation restoration",
  t=>exercise(t,"downloads/dot-messaging-0.9.16.zip","cf104519a1513423600b0cc425468a05defa4c6764aac028ed278c712d1c8ad8",true,"primary"));

test("0.9.17 ZIP preserves custom avatar, subscriptions, owner permissions and existing invitations",
  t=>exercise(t,"downloads/dot-messaging-0.9.17.zip","4ab7ef5643a6334f8e0303583069ff2e35d08fd8c368516e05a95b3431179529",true,"primary"));

test("0.9.18 ZIP preserves the existing portrait, permissions, subscriptions and invitations across interactive avatar support",
  t=>exercise(t,"downloads/dot-messaging-0.9.18.zip","b096b0816f1276077bcf830f03c5bf4a51135b80daa836192582c1e1e8ca0366",true,"primary"));

test("0.9.19 ZIP preserves owner binding, profile, grants, invitations, subscriptions and history across plugin recovery",
  t=>exercise(t,"downloads/dot-messaging-0.9.19.zip","02c86b992d07d5ebd5bc65532d56f4ffcebd6b301e324d1afc37347de006c900",true,"primary"));
