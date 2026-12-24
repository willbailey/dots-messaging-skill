// Run from this repository after fetching the published revision. This script
// only edits the static metadata in a separate, bootstrapped Site checkout.
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {resolve} from "node:path";
import {readFileSync,realpathSync,writeFileSync} from "node:fs";
import assert from "node:assert/strict";
import {discovery} from "../dot-messaging/assets/site/src/discovery.mjs";
const [checkout,commit,...extra]=process.argv.slice(2);
assert.ok(checkout && /^[0-9a-f]{40}$/.test(commit) && !extra.length,
  "Usage: node scripts/pin-discovery.mjs SITE_CHECKOUT PUBLISHED_COMMIT");
const git=(...args)=>execFileSync("git",args,{maxBuffer:8*1024*1024});
assert.match(git("remote","get-url","origin").toString().trim(),
  /^https:\/\/github\.com\/willbailey\/dots-messaging-skill(?:\.git)?$/);
git("merge-base","--is-ancestor",commit,"origin/main");
const show=path=>git("show",commit+":"+path);
const target=resolve(checkout,"src/discovery.mjs");
assert.equal(realpathSync(target),target);
assert.ok(!target.startsWith(resolve("dot-messaging")+"/"));
assert.equal(JSON.parse(readFileSync(resolve(checkout,"package.json"))).name,"dot-messaging-site");
let code=show("dot-messaging/assets/site/src/discovery.mjs").toString();
assert.equal(readFileSync(target,"utf8"),code);
assert.equal(JSON.parse(show("package.json")).version,discovery.version);
const sums=show("downloads/SHA256SUMS").toString().trim().split("\n");
code=code.replace('const discoveryRevision = "main";','const discoveryRevision = "'+commit+'";');
assert.ok(code.includes(commit));
for(const item of [discovery.skill,discovery.guide]){
  const file=item.url.split("/").pop();
  assert.ok(file.endsWith("-"+discovery.version+".zip"));
  const hash=createHash("sha256").update(show("downloads/"+file)).digest("hex");
  assert.deepEqual(sums.filter(s=>s.endsWith("  "+file)),[hash+"  "+file]);
  code=code.replace("sha256: null","sha256: "+JSON.stringify(hash));
  assert.ok(code.includes(hash));
}
writeFileSync(target,code);
console.log("Pinned both installers to",commit);
