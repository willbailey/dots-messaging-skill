import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {nextSetup} from "../dot-messaging/scripts/onboarding.mjs";

const owner={context:"private-owner",intent:"setup"};
const fresh={...owner,skill:"missing",site:"missing",plugin:"missing"};
const siteOnly={...fresh,direct:"unavailable",work:"unavailable"};
const active={...owner,skill:"current",site:"current",plugin:"verified",profile:"verified",events:"verified"};
const allYes={profileApproved:true,installApproved:true,siteApproved:true,eventsApproved:true};
function step(input,state,action) {
  const advice=nextSetup(Object.freeze(input));
  assert.equal(advice.state,state);
  assert.equal(advice.step,action);
  return advice;
}

test("rejects untrusted context, arbitrary fields and non-boolean approval without echoing input",()=>{
  for (const value of [null,42,"data",[],{},
    {...fresh,context:"event"},{...fresh,context:"codex"},{...fresh,intent:"demo"},
    {...fresh,skill:"codex-local"},{...fresh,events:"sent"},
    {...fresh,installApproved:"yes"},{...fresh,eventsApproved:1},{...fresh,siteApproved:null},
    {...fresh,site:undefined},{...fresh,plugin:[]},{...fresh,secret:"private mock"},{...fresh,profileApproved:"yes"},{...fresh,profile:"private mock"},
    {...fresh,direct:"private mock"},{...fresh,[Symbol("x")]:1},
    Object.assign(Object.create(allYes),fresh),
    Object.defineProperty({...fresh},"installApproved",{get(){throw Error("getter ran");}})]) {
    assert.deepEqual(nextSetup(value),{state:"invalid",step:"check_input",
      skillVerified:false,siteVerified:false,pluginVerified:false,profileVerified:false,wakeVerified:false});
  }
});

test("discovery is read-only and never treats a local checkout or a remote event as confirmation",()=>{
  const result=step({...fresh,...allYes,intent:"check",events:"verified",codex:"delegate"},
    "check","report_observations");
  assert.equal(result.skillVerified,false);
  assert.equal(result.profileVerified,false);
  assert.equal(result.wakeVerified,false);
  step({...owner,...allYes},"check","check_codex");
  step({...owner,codex:"delegate",...allYes},"ready","discover_site_via_codex");
  step({...owner,codex:"delegate"},"check","find_existing_site");
  step({...owner,codex:"pending",...allYes},"verify","resume_codex");
  step({...fresh,...allYes,skill:"unconfirmed",direct:"available"},"verify","verify_primary_skill");
});

test("one clear direct install instruction ends at skill verification without a Site or task",()=>{
  const input={...fresh,intent:"install",direct:"available",work:"delegate",sites:"available"};
  step({...input,direct:"unknown"},"check","check_direct_installer");
  step({...input,direct:"unavailable",work:"unknown"},"check","check_work");
  step({...input,siteApproved:true,eventsApproved:true},"approval","install_skill");
  step({...input,installApproved:true},"ready","install_direct");
  step({...input,skill:"current",...allYes},"complete","skill_installed");
  step({...siteOnly,intent:"install",codex:"delegate",...allYes},"unavailable","personal_installer");
});

test("prefer a supported same-account Work handoff for skill installation and verify it on the primary Dot",()=>{
  const input={...siteOnly,intent:"install",work:"delegate",codex:"delegate",sites:"available"};
  step(input,"approval","install_skill");
  step({...input,installApproved:true},"ready","install_via_work");
  step({...input,installApproved:true,work:"manual"},"handoff","install_in_work");
  step({...input,installApproved:true,skill:"unconfirmed"},"verify","verify_primary_skill");
  step({...input,installApproved:true,skill:"current"},"complete","skill_installed");
  step({...active,skill:"missing",direct:"unavailable",work:"delegate",...allYes},"ready","install_via_work");
});

test("default avatar readiness unblocks fresh provisioning even before a personal installer is available",()=>{
  for (const input of [fresh,siteOnly]) for(const profile of ["default_avatar_ready","name_and_avatar_ready"]){
    const ready={...input,...allYes,codex:"delegate",profile};
    const result=step(ready,"ready","provision_site_via_codex");
    assert.equal(result.profileVerified,false);
    assert.equal(result.skillVerified,false);
    step({...ready,profileApproved:false},"approval","display_profile");
    step({...ready,site:"current",plugin:"verified"},"check","check_profile_status");
  }
});

test("an authorized Codex thread handles setup first even if the direct tools work",()=>{
  const input={...fresh,...allYes,sites:"available",direct:"available",work:"delegate",codex:"delegate"};
  step({...input,siteApproved:false},"approval","provision_site");
  step({...input,profileApproved:false},"approval","display_profile");
  step(input,"check","check_primary_profile");
  step({...input,profile:"unavailable"},"unavailable","private_profile_sync");
  const prepared={...input,profile:"ready"};
  const advice=step(prepared,"ready","provision_site_via_codex");
  assert.equal(advice.skillVerified,false);
  assert.equal(advice.siteVerified,false);
  assert.equal(advice.profileVerified,false);
  step({...prepared,codex:"pending"},"verify","resume_codex");
  step({...prepared,site:"unbound"},"verify","verify_existing_owner");
  const bound={...prepared,site:"current",plugin:"verified"};
  step(bound,"check","check_profile_status");
  step({...bound,profile:"missing"},"ready","sync_primary_profile");
  step({...bound,profile:"unconfirmed"},"verify","reconcile_profile");
  step({...bound,profile:"verified"},"ready","install_direct");
  step({...bound,profile:"verified",skill:"current"},"check","check_event_route");
});

test("only confirmed lack of automatic Codex delegation permits a direct Site fallback",()=>{
  const input={...siteOnly,...allYes,sites:"unavailable",codex:"delegate",profile:"ready"};
  step({...input,codex:"unknown",sites:"available"},"check","check_codex");
  step({...input,codex:"unavailable",sites:"unknown"},"check","check_sites");
  step({...input,codex:"unavailable"},"unavailable","site_provisioning");
  step({...input,codex:"manual"},"handoff","provision_site_in_codex");
  step({...input,codex:"unavailable",sites:"available"},"ready","provision_site");
  step({...input,codex:"manual",sites:"available"},"ready","provision_site");
  step({...input,site:"current",plugin:"verified",profile:"verified",events:"verified"},"partial","site_only");
});

test("resume an existing Site without rebinding its owner, provisioning a second one or upgrading scope",()=>{
  const input={...owner,intent:"site-only",codex:"unavailable",...allYes};
  step(input,"check","find_existing_site");
  step({...input,site:"missing",sites:"available"},"check","check_personal_plugin");
  step({...input,site:"unbound"},"verify","verify_existing_owner");
  step({...input,site:"current",plugin:"missing"},"verify","connect_existing_plugin");
  step({...input,site:"current",plugin:"unavailable"},"unavailable","personal_plugin");
  for (const patch of [{site:"mismatch"},{plugin:"mismatch"},{site:"missing",plugin:"verified"},
    {site:"missing",profile:"verified"},{site:"missing",events:"registered"},{site:"missing",events:"verified"}])
    step({...input,...patch},"blocked","reconcile_owner_site");
});

test("installed but absent tools resume one exact private Site before any install or profile action",()=>{
  for(const site of ["unbound","current","older"]){
    const setup={...owner,site,plugin:"installed",...allYes,skill:"unconfirmed",codex:"delegate"};
    const result=step(setup,"verify","recover_plugin");
    assert.ok(!result.pluginVerified && !result.profileVerified && !result.wakeVerified);
    step({...setup,siteApproved:false},"approval","resume_site_setup");
    step({...setup,plugin:"stale"},"verify","fresh_owner_context");
    step({...setup,plugin:"stale",codex:"unknown"},"check","check_codex");
    step({...setup,plugin:"stale",codex:"pending"},"verify","resume_codex");
    step({...setup,plugin:"stale",codex:"unavailable"},"handoff","resume_private");
    step({...setup,plugin:"fresh-miss"},"unavailable","primary_plugin_tools");
    step({...setup,plugin:"connect-required"},"handoff","native_connect");
    step({...setup,plugin:"verified"},"verify","verify_primary_skill");
  }
});
test("a stale catalog never converts an install-only request or bypasses blocks",()=>{
  for(const plugin of ["installed","stale","fresh-miss","connect-required"]){
    const p={...owner,...allYes,plugin,site:"unbound",codex:"delegate",skill:"current"};
    step({...p,intent:"check"},"check","report_observations");
    step({...p,intent:"install"},"complete","skill_installed");
    step({...p,site:"unknown"},"check","find_existing_site");
    for(const site of ["missing","mismatch"])step({...p,site},"blocked","reconcile_owner_site");
    for(const key of ["sites","codex","skill"])step({...p,[key]:"blocked"},"blocked",key);
    step({...p,context:"event"},"invalid","check_input");
  }
});
test("the primary instructions tell a stalled install to resume before sending the owner elsewhere",()=>{
  const guide=file=>readFileSync(new URL("../dot-messaging/"+file,import.meta.url),"utf8");
  for(const doc of ["SKILL.md","references/provision.md"]){
    const text=guide(doc);
    assert.match(text,/already installed, tools missing/i);
    assert.match(text,/fresh (?:authorized )?same-account context/);
    assert.match(text,/Resume Dot Messaging setup/);
    assert.match(text,/room_status\(\{setupCheck:true\}\)/);
  }
  const provision=guide("references/provision.md");
  assert.match(provision,/Never suggest an installed or pending plugin/);
  assert.match(provision,/Never infer an empty installation from an owner error/);
  assert.match(provision,/No history fork/);
});

test("blocked scans, restrictions and failed tools cannot trigger a different install route",()=>{
  const input={...siteOnly,...allYes,sites:"unavailable",codex:"delegate",profile:"ready"};
  for (const reason of ["failed","blocked"]) {
    for (const key of ["skill","direct","work","site","sites","codex","plugin","profile"])
      step({...input,[key]:reason},reason,key);
    for (const key of ["skill","direct","work"])
      step({...input,intent:"site-only",[key]:reason},reason,key);
    step({...active,events:reason,...allYes},reason,"events");
    step({...active,profile:reason,...allYes},reason,"profile");
  }
});

test("a blocked or failed alternate path cannot be retried through direct tools or an in-place upgrade",()=>{
  for(const reason of ["blocked","failed"]){
    const base={...fresh,...allYes,direct:"available",sites:"available"};
    step({...base,work:reason},reason,"work");
    step({...base,intent:"install",work:reason},reason,"work");
    step({...base,intent:"upgrade",skill:"older",site:"older",work:reason},reason,"work");
    step({...base,skill:"current",codex:reason},reason,"codex");
    step({...base,skill:"current",site:"older",intent:"upgrade",codex:reason},reason,"codex");
    for(const key of ["direct","work"])
      step({...base,intent:"upgrade",site:"older",[key]:reason},reason,key);
  }
});

test("updates retain the same installation and never create a new Site, missing skill or missing route",()=>{
  const upgrade={...active,intent:"upgrade",site:"older",sites:"available",codex:"delegate",direct:"available",work:"delegate"};
  step({...upgrade,skill:"older"},"approval","update_site_in_place");
  step({...upgrade,skill:"older",...allYes},"ready","update_site_in_place_via_codex");
  step({...upgrade,skill:"missing",siteApproved:true,codex:"unavailable"},"ready","update_site_in_place");
  step({...upgrade,siteApproved:true,sites:"unavailable"},"ready","update_site_in_place_via_codex");
  step({...upgrade,site:"current",skill:"older"},"approval","update_skill");
  step({...upgrade,site:"current",skill:"older",...allYes},"ready","update_direct");
  step({...upgrade,site:"current",skill:"older",direct:"unavailable",...allYes},"ready","update_via_work");
  step({...fresh,intent:"upgrade",...allYes},"blocked","locate_existing_site");
  step({...active,intent:"upgrade",events:"missing",...allYes},"partial","no_saved_route");
  step({...active,intent:"upgrade",events:"muted",...allYes},"partial","preserve_mute");
  step({...active,intent:"upgrade",...allYes},"complete","verified");
});

test("automatic display sync is primary-only and cannot be inferred from a Site, wake or general approval",()=>{
  for(const intent of ["setup","upgrade","site-only"]) {
    const base={...active,intent,siteApproved:true,installApproved:true,eventsApproved:true};
    for(const profile of ["ready","unknown"])
      step({...base,profile},"check","check_profile_status");
    for(const profile of ["missing","stale"]) {
      step({...base,profile},"approval","display_profile");
      step({...base,profile,profileApproved:true},"ready","sync_primary_profile");
    }
    for(const profile of ["manual","paused"])
      step({...base,profile,profileApproved:true},"partial","preserve_profile");
    step({...base,profile:"unconfirmed",profileApproved:true},"verify","reconcile_profile");
    const noBridge=step({...base,profile:"unavailable"},"unavailable","private_profile_sync");
    assert.equal(noBridge.profileVerified,false);
    assert.equal(noBridge.wakeVerified,true);
    assert.equal(step(base,"complete","verified").profileVerified,true);
  }
});

test("task setup requires separate scope, honors mute and never treats callback acceptance as a wake",()=>{
  step({...active,events:"unknown"},"check","check_event_route");
  step({...active,events:"unavailable"},"unavailable","event_route");
  step({...active,events:"muted",...allYes},"partial","preserve_mute");
  step({...active,events:"missing",installApproved:true,siteApproved:true},"approval","scoped_events");
  step({...active,events:"missing",eventsApproved:true},"ready","review_wake_plan");
  for(const events of ["registered","callback"]) {
    const noWake=step({...active,events,...allYes},"verify","await_genuine_wake");
    assert.equal(noWake.wakeVerified,false);
  }
  assert.equal(step(active,"complete","verified").wakeVerified,true);
  const only={...active,intent:"site-only",skill:"missing"};
  assert.deepEqual(nextSetup({...only,events:"registered"}),{state:"verify",step:"await_genuine_wake",
    skillVerified:false,siteVerified:true,pluginVerified:true,profileVerified:true,wakeVerified:false});
  const answer=step(only,"partial","site_only");
  assert.equal(answer.skillVerified,false);
  assert.equal(answer.wakeVerified,true);
});

test("the shipped setup example and private handoff guidance agree with the planner",()=>{
  const guide=file=>readFileSync(new URL("../dot-messaging/"+file,import.meta.url),"utf8");
  const skill=guide("SKILL.md"),share=guide("references/share.md");
  const setup=guide("references/setup.md"),site=guide("references/provision.md");
  const example=share.split("## Local planner")[1].split("```json")[1].split("```")[0];
  const plan=JSON.parse(example);
  step(plan,"verify","await_genuine_wake");
  step({...plan,profile:"ready"},"check","check_profile_status");
  for (const text of [skill,share,site]) {
    assert.match(text,/automatically start or resume [^.]*Codex thread/i);
    assert.match(text,/security (refusal|restriction)/i);
    assert.match(text,/\/admin\b/);
  }
  for (const text of [skill,setup,site]) {
    assert.match(text,/primary Dot/i);
    assert.match(text,/sync_dot_profile/);
    assert.match(text,/include_image:true/);
    assert.doesNotMatch(text,/copy (?:the |this )?sync prompt|name-only fallback/i);
  }
});

test("stdin CLI matches the module, rejects malformed, duplicate or oversized data and emits no secrets",()=>{
  const script=fileURLToPath(new URL("../dot-messaging/scripts/onboarding.mjs",import.meta.url));
  function cli(input,...args) {
    const result=spawnSync(process.execPath,[script,...args],{input,encoding:"utf8",timeout:5000});
    assert.equal(result.stderr,"");
    assert.doesNotMatch(result.stdout,/private mock/);
    return [result.status,JSON.parse(result.stdout)];
  }
  assert.deepEqual(cli(JSON.stringify(active)),[0,nextSetup(active)]);
  const rejected=[2,nextSetup(null)];
  for(const input of ["","null","[1]","{private mock",JSON.stringify({...active,secret:"private mock"}),
    '{"context":"private-owner","intent":"install","installApproved":false,"installApproved":true}',
    JSON.stringify(active)+" ".repeat(4096),Buffer.from([255])])
    assert.deepEqual(cli(input),rejected);
  assert.deepEqual(cli(JSON.stringify(active),"private mock"),rejected);
});
