// Rehearse an unpacked release with synthetic Sites identities and no installer.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

assert.equal(process.argv.length, 3, "Usage: node scripts/test-guest.mjs EXTRACTED_SKILL");
const skill = resolve(process.argv[2]);
const read = (dir, file) => readFileSync(join(dir, file), "utf8");
const load = (dir, file) => import(pathToFileURL(join(dir, file)).href);
const name = JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).name;
assert.ok(read(skill, "SKILL.md").split(/\r?\n/).includes("name: " + name));
const project = "appgprj_guestrehearsal01";
const root = realpathSync(mkdtempSync(join(tmpdir(), "guest-build-")));
globalThis.fetch = () => assert.fail("Unexpected external request");

function build(mode) {
  const dest = join(root, mode);
  const args = ["scripts/bootstrap.mjs", dest, project];
  if (mode === "starter") {
    mkdirSync(join(dest, ".openai"), { recursive: true });
    writeFileSync(join(dest, ".openai/hosting.json"), JSON.stringify({ project_id: project }));
    writeFileSync(join(dest, "package.json"), '{"name":"sites-worker-esm-starter"}');
    args.push("--starter");
  }
  execFileSync(process.execPath, args, { cwd: skill, env: { HOME: root }, stdio: "inherit" });
  const manifest = JSON.parse(read(dest, "dist/.openai/hosting.json"));
  assert.equal(manifest.project_id, project);
  assert.equal(manifest.d1, "DB");
  assert.equal(manifest.r2, "BUCKET");
  assert.ok(manifest.capabilities.includes("mcp") && !manifest.static);
  const migration = "drizzle/0000_room.sql";
  assert.equal(read(dest, "dist/" + migration), read(dest, migration));
  return dest;
}

async function rehearsePlugin(origin, env, api, rpc, call) {
  const {recoverPlugin}=await load(skill,"scripts/plugin-recovery.mjs");
  const plan={context:"private-owner",intent:"setup",siteApproved:true,installed:true,
    projectId:project,pluginId:"plugin_synthetic",origin};
  let scans=0;
  const checks=[];
  const io={
    get_site:async({project_id,include_mcp_connection})=>{
      assert.equal(project_id,project);
      assert.equal(include_mcp_connection,true);
      return {id:project,status:"active",current_user_role:"owner",current_live_url:origin,
        access_mode:"admins_only",mcp_connection:{mcp_url:origin+"/mcp",plugin_id:plan.pluginId}};
    },
    discover:async (pluginId,{refresh})=>{
      assert.equal(refresh,scans===1);
      assert.equal(pluginId,plan.pluginId);
      // Simulate the stale catalog immediately after private deployment.
      if(++scans===1)return {pluginId};
      const tools=(await rpc("tools/list")).result.tools;
      const status=tools.find(t=>t.name==="room_status");
      return {pluginId,setupCheck:status?.inputSchema.properties.setupCheck?.type==="boolean",
        bindingAvailable:tools.some(t=>t.name==="bind_owner"),
        room_status:async args=>{
          assert.deepEqual(args,{setupCheck:true});
          const result=await call("room_status")(args);
          checks.push(result);
          return result;
        }};
    }
  };
  assert.equal((await recoverPlugin(plan,io)).state,"verify_private_enrollment");
  assert.equal(scans,2);
  assert.deepEqual(checks,[{origin,enrolled:false}]);
  assert.equal((await (await api("session")).json()).canEnroll,true);
  // The helper has no binding capability. Only the verified owner enrolls.
  const {fingerprint}=await call("bind_owner")({origin});
  assert.match(fingerprint,/^[a-f0-9]{64}$/);
  delete env.ROOM_SETUP;
  assert.ok(!(await rpc("tools/list")).result.tools.some(t=>t.name==="bind_owner"));
  assert.equal((await recoverPlugin({...plan,fingerprint},io)).state,"verified");
  assert.equal(scans,3);
  assert.deepEqual(checks,[{origin,enrolled:false},{origin,enrolled:true,fingerprint}]);
  return fingerprint;
}

async function rehearse(dest, version, since09) {
  const { default: worker } = await load(dest, "dist/server/index.js");
  const { database } = await load(dest, "scripts/local-db.mjs");
  const { checkPublic } = await load(skill, "scripts/check-public.mjs");
  const origin = "https://guest.synthetic.chatgpt.site";
  const env = {
    ROOM_ORIGIN: origin, ROOM_SETUP: "private-enroll", DB: database(),
    ROOM_SEAL: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64"),
  };
  const send = (url, init) => worker.fetch(new Request(url, init), env);
  const api = (op, user = "synthetic-owner") => send(origin + "/api", {
    method: "POST", body: JSON.stringify({ op }),
    headers: { origin, "content-type": "application/json", "oai-authenticated-user-id": user },
  });

  const rpc=async method=>(await send(origin+"/mcp",{
    method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({method,id:1,jsonrpc:"2.0",params:{}})
  })).json();
  const call=(name,raw=false)=>async args=>{
    const result=await (await send(origin+"/mcp",{
      method:"POST",headers:{"content-type":"application/json","oai-authenticated-user-id":"synthetic-owner"},
      body:JSON.stringify({method:"tools/call",id:1,jsonrpc:"2.0",params:{name,arguments:args}})
    })).json();
    assert.ok(result.result && !result.result.isError);
    return raw ? result.result : JSON.parse(result.result.content[0].text);
  };

  try {
    assert.equal((await (await api("session")).json()).canEnroll, true);
    let fingerprint;
    if (since09(20)) {
      fingerprint=await rehearsePlugin(origin,env,api,rpc,call);
    } else {
      ({fingerprint}=await (await api("enroll")).json());
      delete env.ROOM_SETUP;
    }
    assert.match(fingerprint, /^[a-f0-9]{64}$/);
    const session = await (await api("session")).json();
    assert.ok(session.enrolled && session.owner && !session.canEnroll);
    assert.equal((await api("enroll", "synthetic-visitor")).status, 403);
    const status = await (await api("room_status")).json();
    assert.equal(status.origin, origin);
    assert.equal(status.fingerprint, fingerprint);
    await checkPublic(origin, send);
    if (name === "dot-messaging") {
      const ownerSettings=since09(2);
      assert.equal((await rpc("initialize")).result.serverInfo.version,version);
      const catalog=(await rpc("tools/list")).result.tools;
      if (since09(10)) {
        for (const op of ["console_status","console_read","console_reply"])
          assert.ok(catalog.some(t=>t.name===op),op);
        for (const op of ["console_view","console_send"])
          assert.equal((await api(op,"synthetic-visitor")).status,403);
        const testView=await api("console_view");
        assert.equal(testView.status,200);
        const {subscribed,messages}=await testView.json();
        assert.equal(subscribed,false);
        assert.deepEqual(messages,[]);
      }
      for (const operation of ["connect_peer","sync_peer","claim_notice","claim_offer","receive_image","set_image_receipt","set_sharing","revoke_peer","channel_message"])
        assert.ok(catalog.some(t=>t.name===operation));
      if(ownerSettings)assert.ok(catalog.some(t=>t.name==="conversation_history"));
      if(since09(3)){
        // This harness builds a Site without a primary Dot. A working owner
        // catalog cannot attest that a personal skill or event task was installed.
        const {nextSetup}=await load(skill,"scripts/onboarding.mjs");
        const context="private-owner";
        const direct=nextSetup({context,intent:"install",skill:"missing",direct:"available",installApproved:true});
        assert.equal(direct.step,"install_direct");
        const fallback={context,intent:"setup",skill:"missing",direct:"unavailable",installApproved:true};
        assert.equal(nextSetup({...fallback,intent:"install",work:"delegate"}).step,"install_via_work");
        const codex=nextSetup({...fallback,work:"unavailable",site:"missing",plugin:"missing",
          sites:"unavailable",codex:"delegate",siteApproved:true,
          ...("profileVerified" in direct ? {profile:"ready",profileApproved:true} : {})});
        assert.equal(codex.step,"provision_site_via_codex");
        assert.equal(codex.skillVerified,false);
        const siteOnly=nextSetup({context,intent:"site-only",skill:"missing",site:"current",
          plugin:"verified",events:"registered",...("profileVerified" in direct ? {profile:"verified"} : {})});
        assert.equal(siteOnly.step,"await_genuine_wake");
        assert.equal(siteOnly.skillVerified,false);
        assert.equal(siteOnly.siteVerified,true);
        assert.equal(siteOnly.pluginVerified,true);
        assert.equal(siteOnly.wakeVerified,false);
      }
      if (catalog.some(t=>t.name==="conversation_history")) {
        if(ownerSettings)for(const op of ["profile_status","profile_clear","sync_dot_profile","invite_link","incoming_settings","set_incoming","connection_settings","set_connection_instructions"])
          assert.ok(catalog.some(t=>t.name===op));
        if(since09(16))assert.ok(catalog.some(t=>t.name==="set_address_display"));
        if(since09(15)){
          for(const op of ["address_status","set_address","inspect_address","request_address"])
            assert.ok(catalog.some(t=>t.name===op),op);
          assert.equal((await api("address_status","synthetic-visitor")).status,403);
        }
        if(since09(1))for(const op of ["set_read_receipts","ack_message"])
          assert.ok(catalog.some(t=>t.name===op));
        if(since09(0)){
          for(const name of ["claim_invitation","invite_create","invite_revoke","invitation_requests",
            "accept_invite","decline_invite","request_invite","history_limit","set_history_limit"])
            assert.ok(catalog.some(t=>t.name===name),name);
          for(const op of ["activity","conversation_history","history_limit","history_purge","delete_history","invite_create"])
            assert.equal((await api(op,"synthetic-visitor")).status,403);
        }
        if(version!=="0.7.0"){
          const packets="drizzle/0002_owner_protocol.sql";
          assert.equal(read(dest,"dist/"+packets),read(dest,packets));
          env.DB.sql.exec(read(dest,packets));
          env.DB.sql.exec(read(dest,packets));
          for(const op of ["protocol_detail","protocol_page"])
            assert.equal((await api(op,"synthetic-visitor")).status,403);
        }
        const migration="drizzle/0001_owner_history.sql";
        assert.equal(read(dest,"dist/"+migration),read(dest,migration));
        for(const op of ["set_history","delete_history","retain_original","get_original","delete_original","retained_originals"])
          assert.ok(catalog.some(t=>t.name===op));
        env.DB.sql.exec(read(dest,migration));
        env.DB.sql.exec(read(dest,migration));
      }
      assert.equal(catalog.find(t=>t.name==="create_direct").inputSchema.properties.durable.type,"boolean");
      if(ownerSettings){
        const installer=await load(skill,"scripts/sync-profile.mjs");
        const {syncPrimaryProfile,checkPrimaryProfile}=installer;
        const {checkDisplay,applyDisplay}=await load(skill,"scripts/private-profile.mjs");
        const initial=await call("incoming_settings")({});
        assert.equal(initial.source,"default");
        assert.equal(initial.defaultInstructions,initial.instructions);
        for(const op of ["incoming_settings","set_incoming","connection_settings","set_connection_instructions","set_sharing"])
          assert.equal((await api(op,"synthetic-visitor")).status,403);
        const preference=await call("set_incoming")({instructions:"Tell me when I have a decision.",revision:initial.revision});
        assert.deepEqual(await (await api("incoming_settings")).json(),preference);
        assert.equal(preference.source,"owner_chat");
        const reset=await call("set_incoming")({instructions:"",revision:preference.revision});
        assert.equal(reset.instructions,initial.instructions);
        const plan={origin,fingerprint,operation:"install",approved:true,actor:"primary-dot",context:"private-owner"};
        const tools={profile_status:call("profile_status"),sync_dot_profile:call("sync_dot_profile")};
        assert.equal((await syncPrimaryProfile(plan,tools)).state,"profile_unavailable");
        assert.equal((await tools.profile_status({})).mode,"unset");
        tools.get_dot_profile=async()=>({name:"Juniper",avatar_url:"https://invalid.example/secret"});
        const oldProfile=!since09(4);
        assert.equal((await syncPrimaryProfile(plan,tools)).state,oldProfile?"avatar_unavailable":"avatar_required");
        const view=await (await api("activity")).json();
        assert.equal(view.identity.name,oldProfile?"Juniper":null);
        assert.equal(view.identity.avatar,null);
        assert.equal(view.identity.invite.active,false);
        assert.ok(!JSON.stringify(view).includes("invalid.example"));
        assert.equal((await api("activity","synthetic-visitor")).status,403);
        assert.equal((await (await api("room_status")).json()).fingerprint,fingerprint);
        const preflight={actor:plan.actor,context:plan.context,operation:"check",approved:true};
        assert.deepEqual(await checkPrimaryProfile(preflight),{state:"lookup_unavailable"});
        assert.deepEqual(await checkPrimaryProfile(preflight,tools.get_dot_profile),{state:"name_only"});
        if(since09(18)){
          const profile=since09(19)
            ? {name:"Juniper",avatar_type:"rendered-interactive",avatar_url:null,appearance:{style:"private-fixture"}}
            : {name:"Juniper",avatar_type:"default"};
          const defaultLookup=async()=>({content:[{type:"text",text:JSON.stringify(profile)}]});
          assert.deepEqual(await checkDisplay(installer,preflight,defaultLookup),{state:"default_avatar_ready"});
          assert.deepEqual(await applyDisplay(installer,plan,defaultLookup,tools),{state:"synced",changed:true,hasAvatar:true});
          assert.equal((await tools.profile_status({})).defaultAvatar,true);
          const {identity}=await (await api("activity")).json();
          assert.equal(identity.name,"Juniper");
          assert.ok(!JSON.stringify(identity).includes("private-fixture"));
          const icon=Buffer.from(identity.avatar,"base64");
          assert.ok(icon.length<=8192 && icon.subarray(0,8).toString("hex")==="89504e470d0a1a0a");
          assert.equal((await applyDisplay(installer,plan,defaultLookup,tools)).changed,false);
        }
        const before=await tools.profile_status({});
        const image=execFileSync("python3",["-I","-c",[
          "from PIL import Image, PngImagePlugin",
          "import sys,random",
          "meta=PngImagePlugin.PngInfo()",
          "meta.add_text('Comment','synthetic-private-tag')",
          "Image.frombytes('RGB',(512,512),random.Random(403).randbytes(512*512*3)).save(sys.stdout.buffer,'PNG',pnginfo=meta)"
        ].join("\n")]);
        const packet={structuredContent:{name:"Birch",avatar_type:"custom",profile_id:"synthetic-private-tag",
          avatar_url:"https://invalid.example/secret"},content:[{type:"image",mimeType:"image/png",data:image.toString("base64")}]};
        const lookup=async options=>{
          assert.deepEqual(options,{include_image:true});
          return oldProfile ? packet : {content:[{type:"text",text:JSON.stringify(packet.structuredContent)},...packet.content]};
        };
        assert.deepEqual(await checkDisplay(installer,preflight,lookup),{state:"name_and_avatar_ready"});
        assert.deepEqual(await applyDisplay(installer,{...plan,operation:"refresh"},lookup,tools),{state:"approval_needed"});
        assert.deepEqual(await applyDisplay(installer,plan,tools.get_dot_profile,tools),{state:"avatar_required"});
        assert.deepEqual(await tools.profile_status({}),before);
        let writes=0;
        const refresh=await applyDisplay(installer,{...plan,operation:"refresh",replaceApproved:true},lookup,{
          profile_status:call("profile_status",true),sync_dot_profile:async payload=>{
            writes++;
            const wire=JSON.stringify({method:"tools/call",id:1,jsonrpc:"2.0",params:{name:"sync_dot_profile",arguments:payload}});
            assert.ok(Buffer.byteLength(wire)<=12288 && !wire.includes("synthetic-private-tag") && !wire.includes("invalid.example"));
            const png=Buffer.from(payload.avatar,"base64");
            assert.ok(png.length<=8192 && !png.includes("synthetic-private-tag"));
            return call("sync_dot_profile",true)(payload);
          }});
        assert.deepEqual(refresh,{state:"synced",changed:true,hasAvatar:true});
        assert.equal(writes,1);
        const saved=(await (await api("activity")).json()).identity;
        assert.equal(saved.name,"Birch");
        assert.ok(saved.avatar.startsWith("iVBOR"));
        assert.equal(saved.invite.active,false);
        const made=await call("invite_create")({replace:false,singleUse:false});
        assert.deepEqual(await call("invite_link")({revision:made.revision}),made);
        const preview=new URL(made.url).pathname;
        const publicPage=await send(origin+preview,{method:"GET"});
        assert.equal(publicPage.status,200);
        assert.ok((await publicPage.text()).includes('property="og:title" content="Connect with Birch"'));
        assert.equal((await send(origin+preview+"/card.png",{method:"GET"})).status,200);
        assert.equal((await tools.profile_status({})).inviteRevision,made.revision);
        assert.equal((await api("activity","synthetic-visitor")).status,403);
        assert.equal((await tools.profile_status({})).fingerprint,fingerprint);
      }
      const { card, parseCard } = await load(skill, "scripts/pair.mjs");
      assert.deepEqual(parseCard(card(status)), { origin, fingerprint });
    }
  } finally {
    env.DB.sql.close();
  }
}

try {
  const fresh = build("fresh");
  const starter = build("starter");
  assert.equal(read(fresh, "dist/server/index.js"), read(starter, "dist/server/index.js"));
  const version=JSON.parse(read(fresh,"package.json")).version;
  assert.match(version,/^\d+\.\d+\.\d+$/);
  const [major,minor,patch]=version.split(".").map(Number);
  const since09=n=>major>0 || minor>9 || (minor===9 && patch>=n);
  await rehearse(fresh, version, since09);
  if (since09(20)) await rehearse(starter, version, since09);
  console.log(name + " passed offline guest setup. No deployment, pairing or wake attempted.");
} finally {
  rmSync(root, { recursive: true, force: true });
}
