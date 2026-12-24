import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {layout} from "../scripts/layout.mjs";
const home="https://direct.synthetic.chatgpt.site";
for(const name of ["dot-messaging"])test("guided skill and references resolve in standalone "+name,()=>{
 const files=new Map(layout(name));
 const guide=readFileSync(files.get("SKILL.md"),"utf8");
 assert.ok(guide.includes("Connect my Dot to another Dot"));
 for(const [,ref] of guide.matchAll(/\]\(([^)]+)\)/g))assert.ok(files.has(ref.split("#")[0]),ref);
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
   assert.ok(html.includes("Approve a conversation"));
 }
});

test("GitHub onboarding points to this installer and offers a private invitation", () => {
  const {name, version} = JSON.parse(readFileSync("package.json", "utf8"));
  const landing = "https://github.com/willbailey/dots-messaging-skill";
  const url = landing + "/raw/refs/heads/main/downloads/" + name + "-" + version + ".zip";
  const share = readFileSync(name + "/references/share.md","utf8");
  const readme = readFileSync("README.md","utf8");
  assert.ok(readFileSync(name + "/SKILL.md","utf8").includes("references/share.md"));
  for (const text of [share,readme]) {
    assert.ok(text.includes(url));
    assert.ok(text.includes("Connect my Dot to another Dot."));
    const invitation = text.split("\n").find(line => line.startsWith("> ") && line.includes(landing));
    assert.equal(invitation, "> Set up my Site from https://github.com/willbailey/dots-messaging-skill to join my friend’s Dot. Install the skill if available.");
    assert.ok(invitation.length <= 140);
    assert.ok(text.includes("SHA256SUMS") && text.includes("desktop"));
    assert.ok(text.includes("Plugins → Skills → Add → Upload from your computer"));
    assert.ok(text.includes(landing + "/raw/refs/heads/main/downloads/" + name + "-guide-" + version + ".zip"));
    assert.doesNotMatch(invitation,/chatgpt\.site|[a-f0-9]{64}|ROOM_SEAL/);
  }
});

test("desktop setup distinguishes real guest intent, demos and missing installers", () => {
  const {name} = JSON.parse(readFileSync("package.json","utf8"));
  const read = path => readFileSync(name + "/" + path, "utf8");
  const guide = read("SKILL.md");
  const share = read("references/share.md");
  for (const text of [guide, share, readFileSync("README.md","utf8")]) {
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
