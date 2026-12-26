import { layout } from "./layout.mjs";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("..",import.meta.url)));
const git = (...args) => execFileSync("git",args,{encoding:"utf8"}).trim();
assert.equal(git("status","--porcelain"), "", "Package only a clean checkout");
const { name, version } = JSON.parse(readFileSync("package.json"));
assert.match(version, /^\d+\.\d+\.\d+$/);
const out = name + "-" + version + ".zip";
const tracked = new Set(git("ls-files").split("\n"));
for (const p of tracked) {
  if (p === "downloads/" + out || p === "downloads/" + name + "-guide-" + version + ".zip" || ["0.2.1", "0.2.2", "0.2.3", "0.2.4", "0.2.5", "0.2.6", "0.3.0", "0.4.0", "0.4.1", "0.4.2", "0.5.0", "0.5.1", "0.5.2", "0.6.0", "0.7.0","0.9.0","0.9.1","0.9.2","0.9.3","0.9.4","0.9.5","0.9.6","0.9.7","0.9.8","0.9.9","0.9.10","0.9.11","0.9.12","0.9.13","0.9.14","0.9.15","0.9.16","0.9.17","0.9.18","0.9.19"].some(v => p === "downloads/" + name + "-" + v + ".zip") || ["0.2.5", "0.2.6", "0.3.0", "0.4.0", "0.4.1", "0.4.2", "0.5.0", "0.5.1", "0.5.2", "0.6.0", "0.7.0","0.9.0","0.9.1","0.9.2","0.9.3","0.9.4","0.9.5","0.9.6","0.9.7","0.9.8","0.9.9","0.9.10","0.9.11","0.9.12","0.9.13","0.9.14","0.9.15","0.9.16","0.9.17","0.9.18","0.9.19"].some(v => p === "downloads/" + name + "-guide-" + v + ".zip")) continue;
  assert.ok(!/(^|\/)(?:\.env.*|\.openai|dist|\.wrangler|node_modules|.*\.(?:db|key|pem|bundle|zip))(?:\/|$)/.test(p), p);
}
const files = new Map(layout(name));
for (const path of ["SKILL.md","references/provision.md","references/permission.md","references/setup.md","references/share.md","references/protocol.md",
  "scripts/onboarding.mjs","scripts/plugin-recovery.mjs","scripts/profile-avatar.py","scripts/sync-profile.mjs","scripts/private-profile.mjs","scripts/profile-v8.mjs","references/profile.md","assets/site/src/console.mjs","assets/site/src/receipts.mjs","assets/site/src/alerts.mjs","references/notifications.md","assets/site/src/address.mjs","assets/site/src/invites.mjs","assets/site/src/invitepage.mjs","assets/site/src/inviteart.mjs","assets/site/src/inviteui.mjs","assets/site/src/log.mjs","assets/site/src/savedfile.mjs","scripts/bootstrap.mjs","scripts/inspect-received.mjs","assets/site/src/transition.mjs","assets/site/src/peers.mjs","assets/site/src/history.mjs","references/history.md","scripts/attachment.mjs","references/attachments.md","assets/site/src/files.mjs","assets/site/src/images.mjs","assets/site/src/png.mjs","scripts/check-public.mjs","scripts/wake.mjs","assets/site/src/worker.mjs","assets/site/src/behavior.mjs","assets/site/src/notices.mjs","assets/site/src/connections.mjs","assets/site/src/channels.mjs","references/channels.md","assets/site/src/trace.mjs","assets/site/src/packet.mjs","assets/site/drizzle/0002_owner_protocol.sql","assets/site/drizzle/0001_owner_history.sql","assets/site/drizzle/0000_room.sql"]) {
  assert.ok(files.has(path), path);
}
for (const path of files.values()) assert.ok(tracked.has(path), path);
mkdirSync("release", { recursive: true });
git("archive","--format=zip","--output=release/"+out,"HEAD",name);
const source = name + "-source-" + version + ".zip";
git("archive","--format=zip","--prefix="+name+"/","--output=release/"+source,"HEAD","--","package.json","README.md","GUIDE.md","RELEASE.md","PROTOCOL.md","CHANGELOG.md","scripts","test",name,
  "downloads"); // Include the README's local installers, their manifest and upgrade fixtures.
const guide = name + "-guide-" + version + ".zip";
execFileSync("python3", ["scripts/package-guide.py"]);
const hashes = [out,source,guide].map(f => createHash("sha256").update(readFileSync("release/"+f)).digest("hex")+"  "+f).join("\n")+"\n";
writeFileSync("release/SHA256SUMS",hashes);
console.log(hashes);
