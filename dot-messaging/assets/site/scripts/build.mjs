import { readFile, writeFile, mkdir, cp } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
process.chdir(fileURLToPath(new URL("..", import.meta.url)));
const manifest = JSON.parse(await readFile(".openai/hosting.json", "utf8"));
assert.ok(
  manifest.project_id &&
    manifest.d1 === "DB" &&
    manifest.capabilities.includes("mcp") &&
    !manifest.static,
);
let bundle = "";
// Constrained to named top-level imports between the following modules.
// No third-party dependencies. CI also exercises the exact combined Worker.
for (const file of [
  "security",
  "history",
  "packet",
  "trace",
  "console",
  "store",
  "support",
  "rooms",
  "files",
  "png",
  "images",
  "notices",
  "connections",
  "channels",
  "transition",
  "peers",
  "receipts",
  "alerts",
  "relay",
  "events",
  "activity",
  "behavior",
  "discovery",
  "log",
  "savedfile",
  "address",
  "invites",
  "invitepage",
  "inviteart",
  "inviteui",
  "dashboard",
  "ui",
  "worker",
]) {
  const module = await readFile("src/" + file + ".mjs", "utf8");
  bundle +=
    module
      .replace(
        /^import\s*\{[^}]*\}\s*from\s*['"]\.\/[a-z]+\.mjs['"];?\s*/gm,
        "",
      )
      .replace(/^export (?!default )/gm, "") + "\n";
}
const worker = await import(
  "data:text/javascript;base64," + Buffer.from(bundle).toString("base64")
);
assert.equal(typeof worker.default.fetch, "function");
await mkdir("dist/server", { recursive: true });
await mkdir("dist/.openai", { recursive: true });
await writeFile("dist/server/index.js", bundle);
await cp("drizzle", "dist/drizzle", { recursive: true });
await cp(".openai/hosting.json", "dist/.openai/hosting.json");
console.log("Worker and D1 migration ready.");
