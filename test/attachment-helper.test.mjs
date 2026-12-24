import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { appendFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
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
