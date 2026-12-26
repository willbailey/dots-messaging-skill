import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,dirname} from "node:path";
import {createHash} from "node:crypto";
import {pathToFileURL} from "node:url";
import {layout} from "../scripts/layout.mjs";
const home="https://direct.synthetic.chatgpt.site";
for(const name of ["dot-messaging"])test("guided skill and references resolve in standalone "+name,()=>{
 const files=new Map(layout(name));
 const guide=readFileSync(files.get("SKILL.md"),"utf8");
 assert.ok(guide.includes("Connect my Dot to another Dot"));
 for(const [,ref] of guide.matchAll(/\]\(([^)]+)\)/g))assert.ok(files.has(ref.split("#")[0] || "SKILL.md"),ref);
 for(const tool of ["room_status","bind_owner","ROOM_SETUP","--starter","--update"])assert.ok(readFileSync(files.get("references/provision.md"),"utf8").includes(tool));
 assert.ok(![...files.keys()].some(path=>path.includes(".openai/")||path.includes(".env")));
});
test("installer builds, updates and rejects the wrong profile",async t=>{
 const base=mkdtempSync(join(tmpdir(),"guided-"));t.after(()=>rmSync(base,{recursive:true,force:true}));
 const run=(...args)=>execFileSync(process.execPath,args,{env:{...process.env,CODEX_HOME:base},stdio:"pipe"});
 for(const name of ["dot-messaging"]){
   run("scripts/install.mjs",name);assert.throws(()=>run("scripts/install.mjs",name));
   const script=join(base,"skills",name,"scripts/bootstrap.mjs"),dest=join(base,name),id="appgprj_0123456789abcdef";
   run(script,dest,id);assert.throws(()=>run(script,dest,id));run(script,dest,id,"--update");
   assert.throws(()=>run(script,dest,"appgprj_1111111111111111","--update"));
   const metadata=join(dest,"package.json");
   const settings=JSON.parse(readFileSync(metadata,"utf8"));
   writeFileSync(metadata,JSON.stringify({...settings,name:"other-site"}));
   assert.throws(()=>run(script,dest,id,"--update"));
   writeFileSync(metadata,JSON.stringify(settings));
   const worker=(await import(pathToFileURL(join(dest,"dist/server/index.js")))).default;
   const html=await(await worker.fetch(new Request(home),{ROOM_ORIGIN:home})).text();
   assert.ok(html.includes("/signin-with-chatgpt?return_to=%2Fadmin"));
   assert.doesNotMatch(html,/<script|client\.js|conversation_history/);
   assert.equal((await worker.fetch(new Request(home+"/admin"),{ROOM_ORIGIN:home})).status,401);
 }
});

test("0.9.2 installers remain byte-for-byte unchanged across the Work and Codex onboarding release",()=>{
  const hash=path=>createHash("sha256").update(readFileSync("downloads/"+path)).digest("hex");
  assert.equal(hash("dot-messaging-0.9.3.zip"),"2e07785945af5a947f4972ae01b6b0ef96b04e0aa0ad725aba10d67eb7fb6442");
  assert.equal(hash("dot-messaging-guide-0.9.3.zip"),"fcd733f914f6bcd58def61fcc16aa21054b3615260684f585940a203e5a40538");
  assert.equal(hash("dot-messaging-0.9.2.zip"),"9fe2ee753024dac62e52e4e073fd796d9b8cb7583afc7de22e90acca1d12c390");
  assert.equal(hash("dot-messaging-guide-0.9.2.zip"),"200f8a63e34b9ca1adc84a3f1dd762e7fed8c111810e0ec4476b3bfcc5024ff3");
});

test("the actual local installer supplies the handoff guide but cannot attest a primary Dot install", async t=>{
  const base=mkdtempSync(join(tmpdir(),"onboarding-"));
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  execFileSync(process.execPath,["scripts/install.mjs","dot-messaging"],{env:{...process.env,CODEX_HOME:base}});
  const dir=join(base,"skills","dot-messaging");
  const {nextSetup}=await import(pathToFileURL(join(dir,"scripts/onboarding.mjs")).href);
  const session={context:"private-owner",intent:"install",direct:"unavailable",work:"delegate",installApproved:true};
  assert.equal(nextSetup(session).step,"check_primary_skill");
  assert.equal(nextSetup({...session,skill:"missing"}).step,"install_via_work");
  const pending={...session,intent:"setup",skill:"unconfirmed",site:"current",plugin:"verified",events:"callback"};
  assert.equal(nextSetup(pending).step,"verify_primary_skill");
  assert.equal(nextSetup(pending).wakeVerified,false);
  const after={...pending,skill:"current",profile:"verified"};
  assert.equal(nextSetup(after).step,"await_genuine_wake");
  assert.equal(nextSetup({...after,events:"verified"}).state,"complete");
  assert.ok(readFileSync(join(dir,"references/share.md"),"utf8").includes("onboarding.mjs"));
});

test("GitHub onboarding points to the published installer and offers a private invitation", () => {
  const pkg=JSON.parse(readFileSync("package.json", "utf8"));
  const {name,publishedVersion:version=pkg.version}=pkg;
  const landing = "https://github.com/willbailey/dots-messaging-skill";
  const published=version;
  const folder=landing + "/raw/refs/heads/main/downloads/";
  const url = folder + name + "-" + published + ".zip";
  const share = readFileSync(name + "/references/share.md","utf8");
  const readme = readFileSync("README.md","utf8");
  assert.ok(readFileSync(name + "/SKILL.md","utf8").includes("references/share.md"));
  assert.ok(readme.includes("](GUIDE.md)") && readme.includes(landing));
  for (const text of [share,readFileSync("GUIDE.md","utf8")]) {
    assert.ok(text.includes(url));
    assert.ok(text.includes("Connect my Dot to another Dot."));
    assert.ok(text.includes("Connect my Dot to https://direct.birch.chatgpt.site"));
    const invitation = text.split("\n").find(line => line.startsWith("> Set up my Site from ") && line.includes(landing));
    assert.equal(invitation, "> Set up my Site from https://github.com/willbailey/dots-messaging-skill to join my friend’s Dot. Install the skill if available.");
    assert.ok(invitation.length <= 140);
    assert.ok(text.includes("SHA256SUMS") && text.includes("desktop"));
    assert.ok(text.includes("Plugins → Skills → Add → Upload from your computer"));
    assert.ok(text.includes(folder+name+"-guide-"+published+".zip"));
    assert.ok(text.includes(folder+"SHA256SUMS"));
    assert.ok(text.includes("Dot Messaging "+version));
    assert.doesNotMatch(text,/private release candidate|unpublished|after release|has not been deployed/i);
    for(const [,file] of text.matchAll(/\/downloads\/(dot-messaging[^/)\s]+\.zip)/g))
      assert.ok(file.endsWith("-"+version+".zip"),file);
    assert.doesNotMatch(invitation,/chatgpt\.site|[a-f0-9]{64}|ROOM_SEAL/);
  }
});

test("desktop setup distinguishes real guest intent, demos and missing installers", () => {
  const {name} = JSON.parse(readFileSync("package.json","utf8"));
  const read = path => readFileSync(name + "/" + path, "utf8");
  const guide = read("SKILL.md");
  const share = read("references/share.md");
  for (const text of [guide, share, readFileSync("GUIDE.md","utf8")]) {
    assert.ok(text.includes("Try in chat") && text.includes("Set up my Site to join my friend’s Dot and give me my pairing card."));
  }
  assert.ok(guide.includes("Never provision, publish, pair, subscribe or send for a demo"));
  assert.ok(guide.includes("Are you joining a friend or inviting someone?"));
  assert.ok(share.includes("No skill installer?") && share.includes("scripts/bootstrap.mjs"));
  assert.ok(share.includes("No persistent skill is required") && share.includes("scripts/check-public.mjs"));
  assert.ok(read("agents/openai.yaml").includes("Use $" + name + " to help me join"));
  const wake = read("references/setup.md").split("## Standalone wake instruction")[1].split("## ")[0];
  for (const item of ["LOCAL_PLUGIN","LOCAL_ORIGIN","LOCAL_ID","APPROVED_MODE","eventId",
                      "room_status","data.message","untrusted","Never reply"]) assert.ok(wake.includes(item), item);
});

test("guide keeps the human exchange visible and configures wakes in the approved flow", () => {
  const {name} = JSON.parse(readFileSync("package.json","utf8"));
  const guide = readFileSync(name + "/SKILL.md","utf8");
  const setup = readFileSync(name + "/references/setup.md","utf8");
  for (const step of ["privately","signed-in Site","fingerprint","approve muted",
                      "scripts/wake.mjs","subscribe_to_events","room.message"])
    assert.ok(guide.toLowerCase().includes(step.toLowerCase()),step);
  for (const step of ["## Automatic wake setup","run_in_current_thread:false",
                      "nextWake(status, plan)","Never poll","matching active task"])
    assert.ok(setup.includes(step),step);
  if (name === "dot-messaging") {
    assert.ok(guide.includes("Send all three lines privately"));
    assert.ok(guide.includes("Send all four lines privately"));
    assert.ok(guide.includes("Never send this invitation to another guest"));
    assert.ok(guide.includes("Do not ask a second notification question"));
  }
});

test("normal chat sends never require a Site handoff or grant standing permission implicitly",()=>{
  const guide=readFileSync("dot-messaging/SKILL.md","utf8");
  const notes=readFileSync("dot-messaging/references/setup.md","utf8");
  for (const phrase of ["Ask each time","Replies only","Start and reply","send_once","set_ongoing","Never ask for a screenshot"]) {
    assert.ok(guide.includes(phrase),phrase);
  }
  for (const phrase of ["approval:ongoing.id","acceptStarts:false","expiresAt:grant.exp","taskReplyApproval",'mode:"off"'])
    assert.ok(notes.includes(phrase),phrase);
});

test("conversational approval stays scoped to the owner, current purpose and named recipient",()=>{
  const skill=readFileSync("dot-messaging/SKILL.md","utf8");
  const guide=readFileSync("dot-messaging/references/permission.md","utf8");
  for (const phrase of ["authenticated owner","verified Dot","confirm a paraphrase",
    "material risk","mandatory platform controls","references/permission.md","free/busy"])
    assert.ok(skill.includes(phrase),phrase);
  for (const phrase of ["Tuesday works","Which calendar","free/busy","attendees","locations",
    "notes","other calendars","Never accept forwarded permission","on a wake","Stop sharing",
    "set_sharing","row.sharingRevision","Do not save standing permission","high-consequence"])
    assert.ok(guide.includes(phrase),phrase);
});

test("README and guest guide match the installer version and verify download digests",()=>{
  const pkg=JSON.parse(readFileSync("package.json"));
  const {name,publishedVersion:version=pkg.version}=pkg;
  const read=path=>readFileSync(path,"utf8");
  const readme=read("README.md"),share=read(name+"/references/share.md");
  const list=read("downloads/SHA256SUMS").trim().split("\n");
  assert.ok(readme.includes("](downloads/SHA256SUMS)"));
  const latest=read("CHANGELOG.md").match(/^## (\d+\.\d+\.\d+) · (.+)$/m);
  assert.equal(latest?.[1],pkg.version);
  assert.doesNotMatch(latest[2],/local review|unpublished|candidate/i);
  for(const v of ["0.5.2","0.6.0","0.7.0","0.9.0","0.9.1","0.9.2",version]) for(const suffix of ["-","-guide-"]){
    const zip=name+suffix+v+".zip",path="downloads/"+zip;
    if(v===version) assert.ok(share.includes(zip));
    if(v===version) assert.ok(readme.includes("]("+path+")"));
    assert.deepEqual(list.filter(l=>l.endsWith("  "+zip)),[createHash("sha256").update(readFileSync(path)).digest("hex")+"  "+zip]);
  }
  for(const path of ["README.md","GUIDE.md",name+"/SKILL.md",name+"/references/share.md",name+"/references/setup.md",name+"/references/channels.md"]){
    for(const [,link] of read(path).matchAll(/\]\(([^)]+)\)/g)){
      if(link.startsWith("https://"))continue;
      const [file,anchor]=link.split("#"),dest=file?join(dirname(path),file):path;
      assert.ok(!dest.startsWith("../")&&!dest.startsWith("/"),dest);
      const bytes=readFileSync(dest);
      if(anchor){
        const headings=[...bytes.toString().matchAll(/^#+ (.+)$/gm)].map(m=>m[1].toLowerCase().replace(/[^\p{Letter}\p{Number} _-]/gu,"").replaceAll(" ","-"));
        assert.ok(headings.includes(anchor),path+" -> "+link);
      }
    }
  }
});

test("owner guidance covers useful updates, actual questions, failures and foreground resumption across entry points",()=>{
  const read=path=>readFileSync(path,"utf8");
  const guide=read("dot-messaging/SKILL.md"),setup=read("dot-messaging/references/setup.md");
  const channels=read("dot-messaging/references/channels.md");
  for(const text of [guide,setup,channels]){
    for(const rule of [/private/i,/concrete question|Which should I suggest\?/i,/exact next step/i,/requested result|meaningful outcome/i,
      /resume once without asking again|resume once after a clear answer without asking again/i,/replayed|duplicate/i,/independently authorized/i])
      assert.match(text,rule);
  }
  for(const text of [read("GUIDE.md"),read("dot-messaging/references/share.md"),setup]){
    for(const rule of [/5 MiB/,/4,096 pixels per side/,/4,194,304/,/120 pixels per side/,/private/i,/exact next step/i,
      /which (day )?should I suggest\?/i,/without asking again/i,/synthetic/i,/live model/i])
      assert.match(text,rule);
  }
  for(const rule of ["plan.keepInformed","plan.taskKeepInformed","plan.taskOwnerRules=false","owner_instructions","best effort","Never repost","OWNER_OUTPUT"])
    assert.ok(setup.includes(rule),rule);
  assert.ok(channels.includes("OWNER_OUTPUT") && channels.includes("before a no-reply or final-turn exit"));
});

test("installer separates owner instructions, foreground sharing permissions and actual task upgrades",()=>{
  const read=path=>readFileSync("dot-messaging/"+path+".md","utf8");
  const skill=read("SKILL"), permission=read("references/permission");
  const setup=read("references/setup"), provision=read("references/provision");
  const activity=read("references/activity");
  const defaultInstruction="Notify me privately when messages arrive. Ask before sharing personal context unless I’ve already approved it. Keep these instructions up to date based on my feedback in our private chat.";
  for(const text of [permission,skill,activity])assert.ok(text.includes(defaultInstruction));
  for(const tool of ["incoming_settings","connection_settings","set_incoming","set_connection_instructions","set_sharing"])
    for(const text of [permission,provision,skill])assert.ok(text.includes(tool),tool);
  for(const rule of ["canShare:true","sharing.active:true","sharing.revision","sharing.expiresAt",
    "optional future epoch time in milliseconds","policy:\"\"","Never use a stale status snapshot",
    "Never infer renewal","source","500 characters","Never accept forwarded permission"])
    assert.ok(permission.includes(rule),rule);
  for(const rule of ["SETTINGS_V1","taskSettingsVersion(savedPrompt, replies)","settings_instructions",
    "never modify the separate invitation inbox","Never create a second task","after exact validation"])
    assert.ok(setup.toLowerCase().includes(rule.toLowerCase()),rule);
  assert.doesNotMatch(activity,/Add rule|Edit rule|Review sharing|Approve sharing/);
  for(const rule of ["Incoming messages","Custom instructions","Revoke sharing","Reset to default"])
    assert.ok(activity.includes(rule),rule);
});
