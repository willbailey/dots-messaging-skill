// Rehearse an unpacked release with synthetic Sites identities and no installer.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

assert.equal(process.argv.length, 3, "Usage: node scripts/test-guest.mjs EXTRACTED_SKILL");
const skill = resolve(process.argv[2]);
const read = (dir, file) => readFileSync(join(dir, file), "utf8");
const load = (dir, file) => import(pathToFileURL(join(dir, file)).href);
const name = JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).name;
assert.ok(read(skill, "SKILL.md").split(/\r?\n/).includes("name: " + name));
const project = "appgprj_guestrehearsal01";
const root = realpathSync(mkdtempSync(join(tmpdir(), "guest-build-")));
globalThis.fetch = () => assert.fail("Unexpected external request");

function build(mode) {
  const dest = join(root, mode);
  const args = ["scripts/bootstrap.mjs", dest, project];
  if (mode === "starter") {
    mkdirSync(join(dest, ".openai"), { recursive: true });
    writeFileSync(join(dest, ".openai/hosting.json"), JSON.stringify({ project_id: project }));
    writeFileSync(join(dest, "package.json"), '{"name":"sites-worker-esm-starter"}');
    args.push("--starter");
  }
  execFileSync(process.execPath, args, { cwd: skill, env: { HOME: root }, stdio: "inherit" });
  const manifest = JSON.parse(read(dest, "dist/.openai/hosting.json"));
  assert.equal(manifest.project_id, project);
  assert.equal(manifest.d1, "DB");
  assert.equal(manifest.r2, "BUCKET");
  assert.ok(manifest.capabilities.includes("mcp") && !manifest.static);
  const migration = "drizzle/0000_room.sql";
  assert.equal(read(dest, "dist/" + migration), read(dest, migration));
  return dest;
}

async function rehearse(dest) {
  const { default: worker } = await load(dest, "dist/server/index.js");
  const { database } = await load(dest, "scripts/local-db.mjs");
  const { checkPublic } = await load(skill, "scripts/check-public.mjs");
  const origin = "https://guest.synthetic.chatgpt.site";
  const env = {
    ROOM_ORIGIN: origin, ROOM_SETUP: "private-enroll", DB: database(),
    ROOM_SEAL: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64"),
  };
  const send = (url, init) => worker.fetch(new Request(url, init), env);
  const api = (op, user = "synthetic-owner") => send(origin + "/api", {
    method: "POST", body: JSON.stringify({ op }),
    headers: { origin, "content-type": "application/json", "oai-authenticated-user-id": user },
  });

  try {
    assert.equal((await (await api("session")).json()).canEnroll, true);
    const { fingerprint } = await (await api("enroll")).json();
    assert.match(fingerprint, /^[a-f0-9]{64}$/);
    delete env.ROOM_SETUP;
    const session = await (await api("session")).json();
    assert.ok(session.enrolled && session.owner && !session.canEnroll);
    assert.equal((await api("enroll", "synthetic-visitor")).status, 403);
    const status = await (await api("room_status")).json();
    assert.equal(status.origin, origin);
    assert.equal(status.fingerprint, fingerprint);
    await checkPublic(origin, send);
    if (name === "dot-messaging") {
      const rpc=async method=>(await send(origin+"/mcp",{
        method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify({method,id:1,jsonrpc:"2.0",params:{}})
      })).json();
      const version=JSON.parse(read(dest,"package.json")).version;
      assert.equal((await rpc("initialize")).result.serverInfo.version,version);
      const catalog=(await rpc("tools/list")).result.tools;
      for (const operation of ["connect_peer","sync_peer","claim_notice","claim_offer","receive_image","set_image_receipt","set_sharing","revoke_peer","channel_message"])
        assert.ok(catalog.some(t=>t.name===operation));
      if (catalog.some(t=>t.name==="conversation_history")) {
        if(version==="0.9.1")for(const op of ["set_read_receipts","ack_message"])
          assert.ok(catalog.some(t=>t.name===op));
        if(version==="0.9.0" || version==="0.9.1"){
          for(const name of ["claim_invitation","invite_create","invite_revoke","invitation_requests",
            "accept_invite","decline_invite","request_invite","history_limit","set_history_limit"])
            assert.ok(catalog.some(t=>t.name===name),name);
          for(const op of ["activity","conversation_history","history_limit","history_purge","delete_history","invite_create"])
            assert.equal((await api(op,"synthetic-visitor")).status,403);
        }
        if(version!=="0.7.0"){
          const packets="drizzle/0002_owner_protocol.sql";
          assert.equal(read(dest,"dist/"+packets),read(dest,packets));
          env.DB.sql.exec(read(dest,packets));
          env.DB.sql.exec(read(dest,packets));
          for(const op of ["protocol_detail","protocol_page"])
            assert.equal((await api(op,"synthetic-visitor")).status,403);
        }
        const migration="drizzle/0001_owner_history.sql";
        assert.equal(read(dest,"dist/"+migration),read(dest,migration));
        for(const op of ["set_history","delete_history","retain_original","get_original","delete_original","retained_originals"])
          assert.ok(catalog.some(t=>t.name===op));
        env.DB.sql.exec(read(dest,migration));
        env.DB.sql.exec(read(dest,migration));
      }
      assert.equal(catalog.find(t=>t.name==="create_direct").inputSchema.properties.durable.type,"boolean");
      const { card, parseCard } = await load(skill, "scripts/pair.mjs");
      assert.deepEqual(parseCard(card(status)), { origin, fingerprint });
    }
  } finally {
    env.DB.sql.close();
  }
}

try {
  const fresh = build("fresh");
  const starter = build("starter");
  assert.equal(read(fresh, "dist/server/index.js"), read(starter, "dist/server/index.js"));
  await rehearse(fresh);
  console.log(name + " passed offline guest setup. No deployment, pairing or wake attempted.");
} finally {
  rmSync(root, { recursive: true, force: true });
}
