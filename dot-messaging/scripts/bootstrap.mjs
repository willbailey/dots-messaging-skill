import { mkdir, cp, readFile, readdir, writeFile, realpath, lstat } from "node:fs/promises";
import { resolve,join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
export async function bootstrap(overlay=null, profile="direct"){
  const [target,project,option,...extra]=process.argv.slice(2);
  assert.ok(target && /^appgprj_[a-z0-9]{8,80}$/.test(project) && !extra.length &&
    (!option || ["--update","--starter"].includes(option)),
    "Usage: node scripts/bootstrap.mjs NEW_DIRECTORY PROJECT_ID [--update|--starter]");
  const label=profile==="direct"?"dot-messaging-site":"dot-room-site";
  const src=fileURLToPath(new URL("../assets/site/",import.meta.url));
  const dest=resolve(target);
  assert.ok(!dest.startsWith(resolve(src)) && (!overlay||!dest.startsWith(fileURLToPath(overlay))));
  await mkdir(dest,{recursive:true});
  assert.equal(await realpath(dest),dest,"Refusing symlink destination");
  const manifest=join(dest,".openai/hosting.json");
  let config={project_id:project,r2:null};
  if(option){
    for(const entry of [".openai",".openai/hosting.json","package.json","src","scripts","drizzle","dist",".gitignore"]){
      const path=join(dest,entry);
      const stat=await lstat(path).catch(e=>{if(e.code!=="ENOENT")throw e});
      if(!stat)continue;
      assert.ok(!stat.isSymbolicLink(),"Refusing linked file");
      if(stat.isDirectory())for(const rel of await readdir(path,{recursive:true}))
        assert.ok(!(await lstat(join(path,rel))).isSymbolicLink(),"Refusing linked file");
    }
    config=JSON.parse(await readFile(manifest,"utf8"));
    assert.equal(config.project_id,project);
    const previous=JSON.parse(await readFile(join(dest,"package.json"),"utf8"));
    assert.equal(previous.name,option==="--update"?label:"sites-worker-esm-starter");
  }else assert.equal((await readdir(dest)).length,0,"Provide a fresh empty directory");
  assert.ok(!config.static&&(!config.d1||config.d1==="DB"));
  for(const name of ["src","scripts","drizzle","package.json",".gitignore"])
    await cp(join(src,name),join(dest,name),{recursive:true,force:!!option,errorOnExist:!option});
  if(overlay)await cp(overlay,dest,{recursive:true,force:true});
  const pkg=join(dest,"package.json"), settings=JSON.parse(await readFile(pkg,"utf8"));
  settings.name=label;
  await writeFile(pkg,JSON.stringify(settings,null,2)+"\n");
  config.d1="DB";
  assert.ok(!config.r2 || config.r2==="BUCKET","Verify the existing R2 binding");
  config.r2="BUCKET";
  config.capabilities=[...new Set([...(config.capabilities??[]),"mcp"])];
  await mkdir(join(dest,".openai"),{recursive:true});
  await writeFile(manifest,JSON.stringify(config,null,2)+"\n");
  execFileSync(process.execPath,["scripts/build.mjs"],{cwd:dest,stdio:"inherit"});
  console.log("Build ready. Continue private provisioning in the skill. No secrets set and no Site published.");
}
if(resolve(process.argv[1])===fileURLToPath(import.meta.url))await bootstrap();
