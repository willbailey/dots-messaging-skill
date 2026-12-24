import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { appendFile, chmod, link, unlink, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { inspectFile, transferFile } from "../dot-messaging/scripts/attachment.mjs";

const site = "https://local.synthetic.chatgpt.site";
const other = "https://other.synthetic.chatgpt.site";
const script = fileURLToPath(new URL("../dot-messaging/scripts/attachment.mjs", import.meta.url));
const chunkBytes = 196608;
const sha = data => createHash("sha256").update(data).digest("hex");
const name = "synthetic file.bin";
const metadata = bytes => ({ name, size: bytes.length, sha256: sha(bytes) });
const ticket = bytes => ({ ...metadata(bytes), origin:site, chunkBytes,
  token:randomUUID(), attachment:randomUUID(), expiresAt:Date.now() + 60000 });
const answer = (bytes, index = 0) => ({ index, sha256:sha(bytes), data:bytes.toString("base64") });
async function fixture(t, size = 1) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), "attachment-"));
  t.after(() => rm(dir, { recursive:true, force:true }));
  const source = join(dir, name), target = join(dir, "chosen by recipient.dat");
  const bytes = Buffer.alloc(size);
  for (let i = 0; i < size; i++) bytes[i] = i % 256;
  await writeFile(source, bytes);
  return { dir, source, target, bytes, auth:ticket(bytes) };
}

test("helper streams canonical binary chunks, including empty, exact, and padded tails", async t => {
  for (const size of [0, chunkBytes, 3 * chunkBytes + 1, chunkBytes + 2]) {
    const { source, target, bytes, auth, dir } = await fixture(t, size);
    assert.deepEqual(await inspectFile(source), metadata(bytes));
    const calls = [], chunks = [];
    const fetch = async (url, init) => {
      const request = JSON.parse(init.body), { index, data } = request;
      calls.push({ url, init, request });
      if (data !== undefined) {
        chunks[index] = Buffer.from(data, "base64");
        return Response.json({ index, sha256:sha(chunks[index]) });
      }
      assert.ok(!(await readdir(dir)).includes("chosen by recipient.dat"));
      return Response.json(answer(chunks[index], index));
    };
    for (const [mode, path] of [["upload",source], ["download",target]]) {
      assert.deepEqual(await transferFile(mode, site, path, auth, { fetch }), metadata(bytes));
      assert.equal(calls.length, Math.max(1, Math.ceil(size / chunkBytes)));
      for (const [index, { url, init, request }] of calls.entries()) {
        assert.equal(url, site + "/file/v1");
        assert.equal(init.method, "POST");
        assert.equal(init.redirect, "error");
        assert.equal(init.credentials, "omit");
        assert.equal(init.cache, "no-store");
        assert.deepEqual(init.headers, { "Content-Type":"application/json" });
        const expected = { attachment:auth.attachment, token:auth.token, index };
        if (mode === "upload") expected.data = bytes.subarray(index * chunkBytes, (index + 1) * chunkBytes).toString("base64");
        assert.deepEqual(request, expected);
      }
      calls.length = 0;
    }
    assert.deepEqual(await readFile(target), bytes);
    if (process.platform !== "win32") assert.equal((await lstat(target)).mode & 0o077, 0);
    assert.equal((await readdir(dir)).length, 2);
  }
});

test("invalid ticket, origin, or source cannot make a first network request", async t => {
  const { auth, source, target, dir } = await fixture(t, 5);
  let calls = 0;
  const fetch = () => { calls++; return new Response(null, { status:403 }); };
  const rejected = (mode, local, file, changes) =>
    assert.rejects(transferFile(mode, local, file, { ...auth, ...changes }, { fetch }));
  for (const changes of [
    { origin:other }, { attachment:"bad" }, { token:"bad" }, { expiresAt:Date.now() },
    { size:-1 }, { size:1.2 }, { size:Number.MAX_SAFE_INTEGER + 1 }, { chunkBytes:1024 },
    { sha256:auth.sha256.toUpperCase() }, { name:"../file" }, { name:"..\\file" },
    { name:"\u202eunsafe" }, { name:"\u200eunsafe" }, { name:"." }, { name:"file:stream" }, { name:" file" },
    { name:"x".repeat(181) }
  ]) await rejected("download", site, target, changes);
  for (const origin of ["http://local.synthetic.chatgpt.site", site + "/", site + ":443",
    site + ".invalid", site + "?next=bad", "https://user@local.synthetic.chatgpt.site",
    "https://127.0.0.1", "https://synthetic.chatgpt.site"]) {
    await rejected("download", origin, target, { origin });
  }
  for (const changes of [{ name:"other" }, { size:0 }, { sha256:"0".repeat(64) }])
    await rejected("upload", site, source, changes);
  await rejected("download", site, source, {});
  await rejected("download", site, dir + "/nested/../escape.bin", {});
  await rejected("upload", site, dir, {});
  if (process.platform !== "win32") {
    await mkdir(join(dir, "real"));
    await symlink(join(dir, "real"), join(dir, "alias"));
    await symlink(source, target);
    await rejected("download", site, join(dir, "alias", "output"), {});
    await rejected("download", site, target, {});
    await assert.rejects(inspectFile(target));
  }
  assert.equal(calls, 0);
});

test("a retry uses the same ticket and index, even if the caller mutates the ticket", async t => {
  const { auth, source, bytes } = await fixture(t, 12);
  const calls = [], id = auth.attachment;
  const fetch = async (url, init) => {
    calls.push([url, init.body]);
    auth.origin = other;
    auth.attachment = randomUUID();
    if (calls.length === 1) throw new TypeError("offline");
    if (calls.length === 2) return new Response(null, { status:503 });
    return Response.json({ index:0, sha256:sha(bytes) });
  };
  const waits = [];
  await transferFile("upload", site, source, auth, { fetch, sleep:ms => waits.push(ms) });
  assert.deepEqual(waits, [250,500]);
  assert.equal(calls.length, 3);
  assert.equal(JSON.parse(calls[0][1]).attachment, id);
  assert.deepEqual(calls, [calls[0], calls[0], calls[0]]);
});

test("rate limiting waits for the next minute and never retries past expiry or the attempt budget", async t => {
  const { auth, target, bytes } = await fixture(t);
  let now = 12345;
  t.mock.method(Date, "now", () => now);
  let calls = 0;
  const waits = [], sleep = ms => { waits.push(ms); now += ms; };
  const fetch = () => { calls++; return new Response(null, { status:429 }); };
  await assert.rejects(transferFile("download", site, target, { ...auth, expiresAt:61000 }, { fetch, sleep }));
  assert.equal(calls, 1);
  assert.deepEqual(waits, []);
  await assert.rejects(transferFile("download", site, target, auth, { fetch, sleep }));
  assert.equal(calls, 4);
  assert.deepEqual(waits, [48655,60000]);
  const again = () => ++calls === 5 ? new Response(null, { status:429 }) : Response.json(answer(bytes));
  await transferFile("download", site, target, auth, { fetch:again, sleep });
  assert.deepEqual(waits, [48655,60000,60000]);
  assert.deepEqual(await readFile(target), bytes);
});

test("bad responses, redirects, or a mismatched whole file leave no partial download", async t => {
  const { auth, bytes, target, dir } = await fixture(t);
  const valid = answer(bytes);
  const failures = [
    Response.redirect(other, 307), new Response(null, { status:403 }),
    new Response("x".repeat(280000)), new Response("not json"),
    ...[{ index:1 }, { attachment:randomUUID() }, { sha256:"0".repeat(64) },
        { data:"AB==" }, { data:"AA" }, { data:"AAA=" }, answer(Buffer.from([1]))]
      .map(change => Response.json({ ...valid, ...change }))
  ];
  for (const response of failures) {
    let calls = 0;
    const fetch = () => { calls++; return response; };
    await assert.rejects(transferFile("download", site, target, auth, { fetch }));
    assert.equal(calls, 1);
    assert.deepEqual(await readdir(dir), [name]);
  }
});

test("refuse a wrong upload acknowledgment or an unapproved source mutation", async t => {
  const { auth, source, bytes } = await fixture(t, chunkBytes + 2);
  const badAck = () => Response.json({ index:0, sha256:"f".repeat(64) });
  await assert.rejects(transferFile("upload", site, source, auth, { fetch:badAck }), /checksum/);
  let calls = 0;
  const fetch = async () => {
    calls++;
    await appendFile(source, "changed");
    return Response.json({ index:0, sha256:sha(bytes.subarray(0, chunkBytes)) });
  };
  await assert.rejects(transferFile("upload", site, source, auth, { fetch }), /changed/);
  assert.equal(calls, 1);
});

test("expiry in flight and a competing writer both prevent publication", async t => {
  const { auth, bytes, target, dir } = await fixture(t);
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now);
  const expire = async () => {
    clock.mock.mockImplementation(() => auth.expiresAt);
    return Response.json(answer(bytes));
  };
  await assert.rejects(transferFile("download", site, target, auth, { fetch:expire }), /expired/);
  assert.deepEqual(await readdir(dir), [name]);
  clock.mock.restore();
  const compete = async () => {
    await writeFile(target, "already here", { flag:"wx" });
    return Response.json(answer(bytes));
  };
  await assert.rejects(transferFile("download", site, target, auth, { fetch:compete }));
  assert.equal(await readFile(target, "utf8"), "already here");
  assert.equal((await readdir(dir)).length, 2);
});

test("actual CLI reads a private pipe, emits only metadata, and sanitizes failures", async t => {
  const { auth, source, target, bytes } = await fixture(t, 32);
  // Replace fetch before loading the CLI. Neither credentials nor data are embedded in the preload.
  const preload = `
    import { readFileSync } from "node:fs";
    import { join, dirname } from "node:path";
    import { createHash } from "node:crypto";
    globalThis.fetch = (url, { body }) => {
      const data = readFileSync(join(dirname(process.argv.at(-1)), "synthetic file.bin"));
      const { index } = JSON.parse(body);
      return Response.json({ index, data:data.toString("base64"),
        sha256:createHash("sha256").update(data).digest("hex") });
    };`;
  const run = (args, input) => spawnSync(process.execPath,
    ["--import", "data:text/javascript," + encodeURIComponent(preload), script, ...args],
    { encoding:"utf8", input, timeout:5000 });
  for (const args of [["inspect",source], ["upload",site,source], ["download",site,target]]) {
    const result = run(args, args[0] === "inspect" ? "" : JSON.stringify(auth));
    assert.equal(result.status, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), metadata(bytes));
  }
  assert.deepEqual(await readFile(target), bytes);
  for (const input of [auth.token, JSON.stringify(auth).slice(0, -1), "x".repeat(8300),
                       JSON.stringify({ ...auth, origin:other })]) {
    const result = run(["upload",site,source], input);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.length < 100 && !result.stderr.includes(auth.token) &&
      !result.stderr.includes(bytes.toString("base64")));
  }
});

test("a real terminal disables echo before readiness and restores it after the ticket line",
  { skip:process.platform === "win32" }, t => {
  // A deliberately malformed synthetic ticket cannot initiate a request.
  // Python's standard library supplies the pseudoterminal, absent from Node core.
  const probe = `
import os, subprocess, sys, termios
master, slave = os.openpty()
child = subprocess.Popen(sys.argv[1:], stdin=slave, stdout=slave, stderr=slave)
ready = os.read(master, 1024)
assert ready.strip() == b"Ready for private transfer ticket."
assert not termios.tcgetattr(slave)[3] & termios.ECHO
os.write(master, sys.stdin.buffer.read() + bytes([10]))
assert child.wait(timeout=4) == 1
assert termios.tcgetattr(slave)[3] & termios.ECHO
assert os.read(master, 1024).strip() == b"Invalid attachment or transfer ticket."
`;
  const result = spawnSync("python3", ["-c", probe, process.execPath, script, "upload", site, name],
    { input:JSON.stringify({ token:randomUUID() }), encoding:"utf8", timeout:6000 });
  if (result.error?.code === "ENOENT") return t.skip("Python unavailable for terminal fixture");
  assert.equal(result.status, 0, result.stderr);
});

test("sender inspection requires a PNG extension and signature before declaring a MIME type",async t=>{
  const {dir,source,bytes}=await fixture(t,16);
  const path=join(dir,"sample.PNG");
  await writeFile(path,bytes);
  assert.equal((await inspectFile(path)).mime,undefined);
  const sample=Buffer.from("89504e470d0a1a0a0000000d49484452","hex");
  await writeFile(source,sample);
  assert.equal((await inspectFile(source)).mime,undefined);
  await writeFile(path,sample);
  const result=spawnSync(process.execPath,[script,"inspect",path],{encoding:"utf8"});
  assert.equal(result.status,0);
  assert.deepEqual(JSON.parse(result.stdout),{name:"sample.PNG",mime:"image/png",size:sample.length,sha256:sha(sample)});
  // The helper declares a candidate. The receiving Site must parse the entire file.
  await writeFile(path,bytes);
  await assert.rejects(transferFile("upload",site,path,{...ticket(bytes),name:"sample.PNG",mime:"image/png"},
    {fetch:()=>assert.fail("Must not upload a MIME mismatch")}),/type mismatch/);
});

const privatePart = {skip:process.platform==="win32"};
const piece = (bytes,index)=>bytes.subarray(index*chunkBytes,(index+1)*chunkBytes);
function fixtureDownload(bytes, stop, calls=[]) {
  return async (url,{body})=>{
    const {index}=JSON.parse(body);
    calls.push(index);
    assert.equal(url,site+"/file/v1");
    if (index===stop) return new Response(null,{status:503});
    return Response.json(answer(piece(bytes,index),index));
  };
}
async function checkpoint(t, stop=1, size=chunkBytes*3+11) {
  const data=await fixture(t,size);
  const {dir,bytes,target,auth}=data;
  const resume=join(dir,".download.partial");
  const options={resume,sleep:()=>{},fetch:fixtureDownload(bytes,stop)};
  await assert.rejects(transferFile("download",site,target,auth,options),/Resume with the same paths/);
  await assert.rejects(lstat(target),{code:"ENOENT"});
  assert.equal((await lstat(resume)).mode & 0o077,0);
  return {...data,resume};
}

test("a >5 MiB download resumes by exact index with a renewed ticket, no stored token and no premature target",privatePart,async t=>{
  const {dir,bytes,target,auth,resume}=await checkpoint(t,18,5*1024*1024+77);
  const part=await readFile(resume);
  for (const privateValue of [auth.token,auth.origin,auth.attachment,auth.name,target])
    assert.ok(!part.includes(privateValue));
  assert.ok(part.subarray(-18*chunkBytes).equals(bytes.subarray(0,18*chunkBytes)));
  const calls=[], fresh={...auth,token:randomUUID(),expiresAt:Date.now()+60000};
  await assert.rejects(transferFile("download",site,target,fresh,
    {resume,fetch:fixtureDownload(bytes,25,calls),sleep:()=>{}}),/interrupted/);
  assert.deepEqual(calls,[18,19,20,21,22,23,24,25,25,25]);
  await assert.rejects(lstat(target),{code:"ENOENT"});
  calls.length=0;
  const result=await transferFile("download",site,target,fresh,
    {resume,fetch:fixtureDownload(bytes,null,calls)});
  assert.deepEqual(calls,[25,26]);
  assert.deepEqual(result,metadata(bytes));
  assert.deepEqual(await readFile(target),bytes);
  assert.equal((await readdir(dir)).length,2);
});

test("corrupted, incomplete or mismatched input checkpoints make no requests and cannot overwrite local files",privatePart,async t=>{
  const {dir,target,resume,auth}=await checkpoint(t);
  const original=await readFile(resume);
  let network=0;
  const options={resume,fetch:()=>{network++; throw Error("unexpected")},sleep:()=>{}};
  for (const change of [{attachment:randomUUID()},{size:auth.size+1},{sha256:"1".repeat(64)},
                         {origin:other},{name:"a different file.bin"}])
    await assert.rejects(transferFile("download",change.origin||site,target,{...auth,...change},options));
  await assert.rejects(transferFile("download",site,join(dir,"different"),auth,options));
  assert.deepEqual(await readFile(resume),original);
  const corrupt=Buffer.from(original);
  corrupt[corrupt.length-1]^=1;
  for (const bad of [corrupt,original.subarray(1),Buffer.from("unrelated file")]) {
    await writeFile(resume,bad);
    await assert.rejects(transferFile("download",site,target,auth,options),/checkpoint/);
    assert.deepEqual(await readFile(resume),bad);
    await assert.rejects(lstat(target),{code:"ENOENT"});
  }
  assert.equal(network,0);
});

test("checkpoints reject symlinks, hard links, traversal, shared permissions and path aliasing",privatePart,async t=>{
  const {dir,target,resume,auth,source}=await checkpoint(t);
  const alias=join(dir,"alias"), hard=join(dir,"hard"), shared=join(dir,"shared");
  await symlink(resume,alias);
  await link(resume,hard);
  await mkdir(shared,{mode:0o755});
  await chmod(shared,0o755);
  await symlink(dir,join(dir,"redirect"));
  let calls=0;
  const reject=path=>assert.rejects(transferFile("download",site,target,auth,
    {resume:path,fetch:()=>{calls++; throw Error("unexpected")},sleep:()=>{}}));
  for (const path of [resume,alias,hard,target,join(dir,"CHOSEN BY RECIPIENT.DAT"),dir+"/foo/../escape",join(shared,"part"),
                      join(dir,"redirect","part")]) await reject(path);
  await unlink(hard);
  await chmod(resume,0o644);
  await reject(resume);
  await assert.rejects(transferFile("upload",site,source,auth,{resume}));
  assert.equal(calls,0);
  assert.ok((await lstat(alias)).isSymbolicLink());
  await assert.rejects(lstat(target),{code:"ENOENT"});
});

test("no checkpoint for opt-out, initial failure, revoked access, bad data, expiry or local stage edits",privatePart,async t=>{
  for (const mode of ["off","first","denied","tampered","expired","edited"]) {
    const interrupted=!["off","first"].includes(mode);
    const {dir,target,auth,bytes,resume}=interrupted ? await checkpoint(t) : await fixture(t,chunkBytes+1);
    const now=Date.now(), clock=t.mock.method(Date,"now",()=>now);
    const fetch=async(url,{body})=>{
      const {index}=JSON.parse(body);
      if (mode==="first" || (mode==="off" && index===1)) throw Error("network");
      if (mode==="denied") return new Response(null,{status:403});
      if (mode==="tampered") return Response.json(answer(Buffer.alloc(chunkBytes,9),index));
      if (mode==="expired") clock.mock.mockImplementation(()=>auth.expiresAt);
      if (mode==="edited" && index===1) {
        const stage=(await readdir(dir)).find(x=>x.endsWith(".part"));
        await writeFile(join(dir,stage),Buffer.alloc(chunkBytes,7));
      }
      return Response.json(answer(piece(bytes,index),index));
    };
    await assert.rejects(transferFile("download",site,target,auth,{fetch,sleep:()=>{},
      resume:mode==="first"?join(dir,"checkpoint"):resume}));
    clock.mock.restore();
    assert.deepEqual(await readdir(dir),[name]);
  }
});

test("actual CLI resumes a private checkpoint and discloses only verified metadata",privatePart,async t=>{
  const {bytes,target,resume,auth}=await checkpoint(t);
  const preload=`
    import {readFileSync} from "node:fs";
    import {join, dirname} from "node:path";
    import {createHash} from "node:crypto";
    let expected=1;
    globalThis.fetch=(url,{body})=>{
      const {index}=JSON.parse(body);
      if (index!==expected++) return new Response(null,{status:403});
      const data=readFileSync(join(dirname(process.argv.at(-1)),"synthetic file.bin"))
        .subarray(index*196608,(index+1)*196608);
      return Response.json({index,data:data.toString("base64"),
        sha256:createHash("sha256").update(data).digest("hex")});
    };`;
  const result=spawnSync(process.execPath,["--import","data:text/javascript,"+encodeURIComponent(preload),
    script,"download",site,target,"--resume",resume],{input:JSON.stringify(auth),encoding:"utf8",timeout:5000});
  assert.equal(result.status,0);
  assert.equal(result.stderr,"");
  assert.deepEqual(JSON.parse(result.stdout),metadata(bytes));
  assert.deepEqual(await readFile(target),bytes);
  await assert.rejects(lstat(resume),{code:"ENOENT"});
});

test("an interrupted upload replays identical numbered chunks and resumes after a lost response",async t=>{
  const {auth,source,bytes}=await fixture(t,5*1024*1024+71);
  const received=[], replay=[];
  let fail=true;
  const fetch=async(url,{body})=>{
    const {index,data}=JSON.parse(body);
    const chunk=Buffer.from(data,"base64");
    if (index===received.length) received.push(chunk);
    else {assert.deepEqual(received[index],chunk); replay.push(index);}
    if (index===7 && fail) throw Error("lost");
    return Response.json({index,sha256:sha(chunk)});
  };
  await assert.rejects(transferFile("upload",site,source,auth,{fetch,sleep:()=>{}}));
  assert.equal(received.length,8);
  fail=false;
  await transferFile("upload",site,source,auth,{fetch});
  assert.deepEqual(replay,[7,7,0,1,2,3,4,5,6,7]);
  assert.deepEqual(Buffer.concat(received),bytes);
});

test("a checkpoint directory opened up while waiting for the Site cannot retain partial bytes",privatePart,async t=>{
  const {dir,auth,bytes,target}=await fixture(t,chunkBytes+7);
  const folder=join(dir,"local");
  await mkdir(folder,{mode:0o700});
  const fetch=async (url,{body})=>{
    if (JSON.parse(body).index===0) return Response.json(answer(piece(bytes,0)));
    await chmod(folder,0o755);
    return new Response(null,{status:503});
  };
  await assert.rejects(transferFile("download",site,target,auth,
    {resume:join(folder,"partial"),fetch,sleep:()=>{}}),/owner-only/);
  assert.deepEqual(await readdir(folder),[]);
  await assert.rejects(lstat(target),{code:"ENOENT"});
});

test("a forged prefix digest cannot replace the whole-file checksum on the fresh ticket",privatePart,async t=>{
  const {dir,target,auth,bytes,resume}=await checkpoint(t);
  const data=await readFile(resume);
  data[data.length-1]^=1;
  const changed=data.subarray(-chunkBytes);
  createHash("sha256").update(changed).digest().copy(data,data.length-chunkBytes-32);
  await writeFile(resume,data);
  await assert.rejects(transferFile("download",site,target,auth,
    {resume,fetch:fixtureDownload(bytes,null)}),/checksum/);
  assert.deepEqual(await readdir(dir),[name]);
});

// Run the foreground CLI against only our freshly created synthetic fixture.
function deleteCLI(args,preload="") {
  const isolated = 'globalThis.fetch=()=>process.exit(79);' + preload;
  const run = spawnSync(process.execPath,["--import","data:text/javascript,"+encodeURIComponent(isolated),
    script,"delete-download",...args],{input:"",encoding:"utf8",timeout:5000,env:{}});
  assert.ifError(run.error);
  return run;
}
const deletionArgs = (target,auth)=>["--confirm-delete",target,String(auth.size),auth.sha256];
function deniedDeletion(args,preload) {
  const result=deleteCLI(args,preload);
  assert.equal(result.status,1,result.stderr);
  assert.equal(result.stdout,"");
  assert.ok(result.stderr.length<120 && !result.stderr.includes("attachment-") &&
    !result.stderr.includes("chosen by recipient.dat") && !/[a-f0-9]{64}/.test(result.stderr));
}

test("explicit local deletion removes only the retained recipient copy without a ticket or network",privatePart,async t=>{
  for(const size of [0,chunkBytes*2+13]){
    const {bytes,target,source,auth,dir}=await fixture(t,size);
    await transferFile("download",site,target,auth,{fetch:fixtureDownload(bytes,null)});
    assert.deepEqual(await readFile(target),bytes);
    if(size===0) await chmod(target,0o400);
    const args=deletionArgs(target,auth);
    const result=deleteCLI(args);
    assert.equal(result.status,0,result.stderr);
    assert.equal(result.stderr,"");
    assert.deepEqual(JSON.parse(result.stdout),{deleted:true});
    await assert.rejects(lstat(target),{code:"ENOENT"});
    assert.deepEqual(await readdir(dir),[name]);
    assert.deepEqual(await readFile(source),bytes);
    deniedDeletion(args);
  }
});

test("missing confirmation, wrong metadata or changed bytes cannot delete a download",privatePart,async t=>{
  const {target,auth,bytes}=await fixture(t,chunkBytes+11);
  await transferFile("download",site,target,auth,{fetch:fixtureDownload(bytes,null)});
  const args=deletionArgs(target,auth),[flag,,size,hash]=args;
  for(const bad of [args.slice(1),args.slice(0,3),[...args,"extra"],["--yes",target,size,hash],
    [flag,target,"0"+size,hash],[flag,target,"9007199254740992",hash],[flag,target,"-1",hash],
    [flag,target,"42",hash],[flag,target,size,hash.toUpperCase()],[flag,target,size,"0".repeat(64)]]){
    deniedDeletion(bad);
    assert.deepEqual(await readFile(target),bytes);
  }
  const changed=Buffer.from(bytes);
  changed[changed.length-1]^=1;
  await writeFile(target,changed);
  deniedDeletion(args);
  assert.deepEqual(await readFile(target),changed);
});

test("download deletion refuses relative or traversing paths, links, directories, public and executable files",privatePart,async t=>{
  const {target,auth,dir,bytes}=await fixture(t,20);
  await transferFile("download",site,target,auth,{fetch:fixtureDownload(bytes,null)});
  const alias=join(dir,"alias"), redirect=join(dir,"redirect"), shared=join(dir,"shared");
  await symlink(target,alias);
  await symlink(dir,redirect,"dir");
  await mkdir(shared,{mode:0o700});
  const sharedFile=join(shared,"same");
  await writeFile(sharedFile,bytes,{mode:0o600});
  await chmod(shared,0o755);
  for(const path of [alias,dir,sharedFile,join(redirect,"chosen by recipient.dat"),
    dir+"/shared/../chosen by recipient.dat",dir+"/./chosen by recipient.dat",
    "chosen by recipient.dat","https://demo.invalid/file",target+"/"]){
    deniedDeletion(deletionArgs(path,auth));
  }
  assert.ok((await lstat(alias)).isSymbolicLink());
  assert.deepEqual(await readFile(sharedFile),bytes);
  const hard=join(dir,"hard");
  await link(target,hard);
  deniedDeletion(deletionArgs(hard,auth));
  deniedDeletion(deletionArgs(target,auth));
  await unlink(hard);
  for(const mode of [0o644,0o700,0o660]){
    await chmod(target,mode);
    deniedDeletion(deletionArgs(target,auth));
  }
  assert.deepEqual(await readFile(target),bytes);
});

test("a file swapped for an identical copy during hashing survives the final identity check",privatePart,async t=>{
  const {target,auth,bytes,dir}=await fixture(t,chunkBytes+3);
  await transferFile("download",site,target,auth,{fetch:fixtureDownload(bytes,null)});
  const saved=join(dir,"original");
  // In the isolated child, simulate a competing writer in our synthetic directory.
  const preload=`
    import fs from "node:fs/promises";
    import {syncBuiltinESMExports} from "node:module";
    const originalOpen=fs.open;
    fs.open=async(...args)=>{
      const file=await originalOpen(...args);
      if(args[0]===${JSON.stringify(target)}){
        const read=file.read.bind(file);
        file.read=async(...part)=>{
          file.read=read;
          const result=await read(...part);
          await fs.rename(args[0],${JSON.stringify(saved)});
          await fs.copyFile(${JSON.stringify(saved)},args[0]);
          return result;
        };
      }
      return file;
    };
    syncBuiltinESMExports();`;
  deniedDeletion(deletionArgs(target,auth),preload);
  assert.deepEqual(await readFile(saved),bytes);
  assert.deepEqual(await readFile(target),bytes);
  assert.notEqual((await lstat(saved)).ino,(await lstat(target)).ino);
});
