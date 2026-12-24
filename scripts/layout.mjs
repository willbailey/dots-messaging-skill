import { readdirSync, lstatSync } from "node:fs";
import assert from "node:assert/strict";

export function layout(name) {
  assert.equal(name, "dot-messaging");
  const files = [];
  for (const rel of readdirSync(name, { recursive: true })) {
    const path = name + "/" + rel;
    const stat = lstatSync(path);
    if (stat.isDirectory()) continue;
    assert.ok(stat.isFile() && !rel.includes("..") &&
      (rel==="scripts/profile-avatar.py" || /(?:\.(?:md|mjs|yaml|sql)|package\.json|\.gitignore)$/.test(rel)), path);
    files.push([rel, path]);
  }
  return files;
}
