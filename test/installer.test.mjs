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
    assert.equal(invitation, "> Install https://github.com/willbailey/dots-messaging-skill and help me join my friend’s Dot.");
    assert.ok(invitation.length <= 115);
    assert.ok(text.includes("SHA256SUMS"));
    assert.ok(text.includes("Plugins → Skills → Add → Upload from your computer"));
    assert.doesNotMatch(invitation,/chatgpt\.site|[a-f0-9]{64}|ROOM_SEAL/);
  }
});
