import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash, randomBytes} from "node:crypto";
import {application} from "../dot-messaging/assets/site/src/worker.mjs";
import {discovery} from "../dot-messaging/assets/site/src/discovery.mjs";
import {database} from "../dot-messaging/assets/site/scripts/local-db.mjs";
import {storage} from "../dot-messaging/assets/site/src/store.mjs";

const home = "https://service.synthetic.chatgpt.site";
const other = "https://other.synthetic.chatgpt.site";
const path = "/.well-known/dot-messaging.json";
const repository = "https://github.com/willbailey/dots-messaging-skill";
const revision = "main";
const prefix = repository + "/raw/" + revision + "/downloads/";
const {publishedVersion:version} = JSON.parse(readFileSync("package.json", "utf8"));
const files = ["dot-messaging-"+version+".zip", "dot-messaging-guide-"+version+".zip"];
const sums = readFileSync("downloads/SHA256SUMS", "utf8").trim().split("\n");

function download(file) {
  const sha256 = createHash("sha256").update(readFileSync("downloads/" + file)).digest("hex");
  assert.ok(sums.includes(sha256 + "  " + file));
  return {url:prefix + file, sha256:null};
}
test("anonymous discovery uses official versioned URLs, matches the published ZIPs and never uses an account or database", async () => {
  const expected = {
    protocol:"Dot Messaging v1", version, repository, revision,
    setup:repository+"/blob/"+revision+"/dot-messaging/references/share.md",
    addressRequests:{version:1,path:"/address",ownerApprovalRequired:true},
    skill:download(files[0]), guide:download(files[1]),
    checksums:prefix + "SHA256SUMS", consentRequired:true,
  };
  assert.deepEqual(discovery, expected);
  const worker = application();
  // Deliberately omit credentials and storage; the route must be static.
  for (const headers of [{}, {"oai-authenticated-user-id":"demo-owner", Origin:home},
    {"X-Forwarded-Host":"malicious.invalid", "X-Original-URL":other, Cookie:"fake=private"}]) {
    const res = await worker.fetch(new Request(home + path, {headers}), {ROOM_ORIGIN:home});
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /^application\/json/);
    for (const name of ["location","set-cookie","access-control-allow-origin"])
      assert.equal(res.headers.get(name), null);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(await res.json(), expected);
  }
});

test("discovery never accepts a card, callback target, alternative origin or write", async () => {
  const worker = application();
  for (const [url,options,status] of [
    [home + path + "?url=" + other, {}, 400],
    [home + path + "?nonce=demo", {}, 400],
    [home + path + "/", {}, 404],
    [home + path, {method:"POST",body:JSON.stringify({op:"request_direct",site:other})}, 404],
    [home + path, {method:"HEAD"}, 404],
    [home + path, {headers:{origin:other}}, 403],
    [other + path, {}, 403],
    [home + ".invalid" + path, {}, 403],
    [home + ":8443" + path, {}, 403],
    [home.replace("https:", "http:") + path, {}, 403],
  ]) {
    const res = await worker.fetch(new Request(url, options), {ROOM_ORIGIN:home});
    assert.equal(res.status, status);
    assert.equal(res.headers.get("location"), null);
    assert.deepEqual(Object.keys(await res.json()), ["error"]);
  }
  const group = application({directOnly:false});
  assert.equal((await group.fetch(new Request(home+path), {ROOM_ORIGIN:home})).status,404);
});

test("reading installer help grants no access, contacts no peers and cannot change enrollment", async t => {
  const env = {ROOM_ORIGIN:home, ROOM_SETUP:"private-enroll", DB:database(),
    ROOM_SEAL:randomBytes(32).toString("base64")};
  t.after(() => env.DB.sql.close());
  let outbound = 0;
  const worker = application({send:async()=>{outbound++;throw Error("no network");}});
  const db = storage(env,true);
  const post = (body,user,route="/api") => worker.fetch(new Request(home+route, {
    method:"POST", headers:{origin:home, "content-type":"application/json",
      ...(user ? {"oai-authenticated-user-id":user} : {})}, body:JSON.stringify(body)
  }),env);
  const read = () => worker.fetch(new Request(home+path), env);
  assert.deepEqual(await (await read()).json(),discovery);
  assert.equal((await db.read()).s,null);
  assert.equal((await post({op:"enroll"},"synthetic-owner")).status,200);
  delete env.ROOM_SETUP;
  const before=await db.read();
  assert.deepEqual(await (await read()).json(),discovery);
  for (const op of ["activity","session","room_status","messages","request_direct","post_message","connect_peer"])
    assert.equal((await post({op})).status,401);
  for (const op of ["activity","room_status","messages","request_direct","post_message","connect_peer"])
    assert.equal((await post({op},"unrelated-visitor")).status,403);
  assert.equal((await post({kind:"join",data:discovery},null,"/room/v1")).status,403);
  const after=await db.read();
  assert.equal(after.revision,before.revision);
  assert.deepEqual(after.s.rooms,[]);
  assert.deepEqual(after.s.links,[]);
  assert.deepEqual(after.s.subs,[]);
  assert.equal(outbound,0);
});
