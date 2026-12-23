import {copyFile,mkdir,access,constants} from "node:fs/promises";
import {homedir} from "node:os";
import {resolve,join,dirname} from "node:path";
import {fileURLToPath} from "node:url";
import assert from "node:assert/strict";
import {layout} from "./layout.mjs";
const name=process.argv[2]??"dot-messaging";
const base=resolve(process.env.CODEX_HOME||join(homedir(),".codex"),"skills");
process.chdir(fileURLToPath(new URL("..",import.meta.url)));
const files=layout(name),target=join(base,name);
assert.ok(!target.startsWith(process.cwd()+"/dot-"));
await mkdir(base,{recursive:true});
await mkdir(target,{recursive:false});
for(const [rel,source] of files){
  const dest=join(target,rel);
  await mkdir(dirname(dest),{recursive:true});
  await copyFile(source,dest,constants.COPYFILE_EXCL);
}
await access(join(target,"assets/site/src/worker.mjs"));
console.log("Installed local skill at",target);
