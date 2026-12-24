// Node 22+, no dependencies. Keep the short-lived ticket on private stdin.
import { createHash, randomUUID } from "node:crypto";
import { link, lstat, open, realpath, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { identifier, origin, parseBody } from "../assets/site/src/security.mjs";

const chunkBytes = 196608;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const count = size => Math.max(1, Math.ceil(size / chunkBytes));
const lengthAt = (size, index) => Math.min(chunkBytes, size - index * chunkBytes);
const transient = new Set([408, 429, 500, 502, 503, 504]);

// Never propagate network bodies, request contents, parser errors or paths to the CLI.
class Failure extends Error {}
function requireValid(ok, message = "Invalid attachment or transfer ticket.") {
  if (!ok) throw new Failure(message);
}
function validName(name) {
  return typeof name === "string" && name.length > 0 && name.length <= 180 &&
    name.trim() === name && name !== "." && name !== ".." &&
    !/[\p{Cc}\p{Bidi_Control}\\/:]/u.test(name);
}
function remaining(ticket) {
  const ms = ticket.expiresAt - Date.now();
  requireValid(ms > 0, "Transfer ticket expired.");
  return ms;
}
function validate(ticket, site) {
  requireValid(origin(site) === ticket.origin && ticket.chunkBytes === chunkBytes &&
    identifier(ticket.attachment) && identifier(ticket.token) && validName(ticket.name) &&
    Number.isSafeInteger(ticket.size) && ticket.size >= 0 &&
    Number.isSafeInteger(ticket.expiresAt) && typeof ticket.sha256 === "string" &&
    /^[a-f0-9]{64}$/.test(ticket.sha256));
  remaining(ticket);
}

async function unchanged(file, initial) {
  const now = await file.stat({ bigint: true });
  requireValid(now.size === initial.size && now.mtimeNs === initial.mtimeNs &&
    now.ctimeNs === initial.ctimeNs, "Source changed during transfer.");
}
async function readChunk(file, size, index) {
  const bytes = Buffer.alloc(lengthAt(size, index));
  for (let offset = 0; offset < bytes.length;) {
    const { bytesRead } = await file.read(bytes, offset, bytes.length - offset,
      index * chunkBytes + offset);
    requireValid(bytesRead > 0, "Source truncated.");
    offset += bytesRead;
  }
  return bytes;
}
async function withSource(path, ticket, fn) {
  const name = basename(path);
  requireValid(validName(name) && (await lstat(path)).isFile(), "Choose a regular file with a safe basename.");
  const file = await open(path, "r");
  try {
    const initial = await file.stat({ bigint:true }), size = Number(initial.size);
    requireValid(initial.isFile() && Number.isSafeInteger(size));
    if (ticket) requireValid(name === ticket.name && size === ticket.size, "Source does not match ticket.");
    // Check the entire file before disclosing even its first chunk. Keep the same
    // descriptor for the actual transfer and verify it again while uploading.
    const hash = createHash("sha256");
    let mime;
    for (let index = 0; index < count(size); index++) {
      if (ticket) remaining(ticket);
      const chunk=await readChunk(file, size, index);
      if (index===0 && /\.png$/i.test(name) &&
          chunk.subarray(0,8).equals(Buffer.from("89504e470d0a1a0a","hex"))) mime="image/png";
      hash.update(chunk);
    }
    await unchanged(file, initial);
    const sha256 = hash.digest("hex");
    if (!ticket) return {name,size,sha256,...(mime?{mime}:{})};
    if (ticket.mime) requireValid(ticket.mime===mime, "Image type mismatch.");
    requireValid(ticket.sha256 === sha256, "Source does not match ticket.");
    return await fn(file, initial);
  } finally {
    await file.close();
  }
}
export async function inspectFile(path) {
  try { return await withSource(path); }
  catch (error) { throw error instanceof Failure ? error : new Failure("Cannot inspect source file."); }
}

// Only the explicit local argument selects a destination. Do not resolve or
// open the peer's suggested name. A same-directory link publishes atomically
// and fails if another process claimed the destination during verification.
async function withDestination(path, ticket, fn) {
  requireValid(path && !path.split(/[\\/]/).includes("..") && !/[\\/]$/.test(path) &&
    validName(basename(path)), "Choose a fresh destination without traversal.");
  const target = resolve(path), dir = dirname(target);
  requireValid(await realpath(dir) === dir, "Choose a trusted directory without symlinks.");
  const exists = await lstat(target).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  requireValid(!exists, "Destination already exists.");
  const temp = join(dir, "." + randomUUID() + ".part");
  const file = await open(temp, "wx", 0o600);
  try {
    let result;
    try {
      result = await fn(file);
      await file.sync();
    } finally { await file.close(); }
    remaining(ticket);
    await link(temp, target);
    return result;
  } finally { await unlink(temp); }
}

async function exchange(ticket, index, bytes, send, sleep) {
  const url = ticket.origin + "/file/v1";
  const body = JSON.stringify({ attachment: ticket.attachment, token: ticket.token,
    index, data: bytes?.toString("base64") });
  for (let attempt = 0; attempt < 3; attempt++) {
    const signal = AbortSignal.timeout(Math.min(30000, remaining(ticket)));
    let response;
    try {
      response = await send(url, {
        method: "POST", body, signal, redirect: "error", credentials: "omit", cache: "no-store",
        headers: { "Content-Type": "application/json" }
      });
    } catch { /* Retry this exact request on an ambiguous transport failure. */ }
    if (response) {
      requireValid(!response.redirected && (!response.url || response.url === url), "Unexpected Site response.");
      if (response.ok) {
        const result = await parseBody(response, 4 * Math.ceil(chunkBytes / 3) + 2048);
        remaining(ticket);
        requireValid(result.index === index &&
          (!Object.hasOwn(result, "attachment") || result.attachment === ticket.attachment),
          "Wrong attachment or chunk.");
        if (!bytes) {
          const expected = lengthAt(ticket.size, index);
          requireValid(typeof result.data === "string" && result.data.length === 4 * Math.ceil(expected / 3));
          bytes = Buffer.from(result.data, "base64");
          requireValid(bytes.length === expected && bytes.toString("base64") === result.data,
            "Invalid attachment data.");
        }
        requireValid(result.sha256 === digest(bytes), "Chunk checksum mismatch.");
        return bytes;
      }
      await response.body?.cancel();
      requireValid(transient.has(response.status), "Site declined transfer.");
    }
    if (attempt < 2) {
      const retry = Number(response?.headers.get("retry-after"));
      // The Site's fixed rate window resets at the next minute boundary.
      const minWait = response?.status === 429 ? 61000 - Date.now() % 60000 : 250 * 2 ** attempt;
      const wait = Math.max(minWait, Number.isFinite(retry) ? retry * 1000 : 0);
      requireValid(wait < remaining(ticket) && wait <= 120000, "Try again later with a fresh ticket.");
      await sleep(wait);
    }
  }
  throw new Failure("Site unavailable. Check the transfer before retrying.");
}

export async function transferFile(mode, localSite, path, ticket, { fetch = globalThis.fetch, sleep = delay } = {}) {
  try {
    requireValid(mode === "upload" || mode === "download");
    // Snapshot the capability before the first await. The caller's object can change.
    ticket = { ...ticket };
    validate(ticket, localSite);
    const upload = mode === "upload", handle = upload ? withSource : withDestination;
    return await handle(path, ticket, async (file, initial) => {
      const { name, size, sha256 } = ticket, hash = createHash("sha256");
      for (let index = 0; index < count(size); index++) {
        const input = upload ? await readChunk(file, size, index) : undefined;
        if (upload) await unchanged(file, initial);
        const bytes = await exchange(ticket, index, input, fetch, sleep);
        hash.update(bytes);
        if (!upload) await file.writeFile(bytes);
      }
      if (upload) await unchanged(file, initial);
      else requireValid((await file.stat()).size === size, "Download size mismatch.");
      requireValid(hash.digest("hex") === sha256, "File checksum mismatch.");
      remaining(ticket);
      return { name, size, sha256 };
    });
  } catch (error) {
    throw error instanceof Failure ? error : new Failure("Transfer failed. Check ticket, Site and local path.");
  }
}

async function privateTicket() {
  const input = process.stdin, tty = input.isTTY, prior = input.isRaw;
  const line = Buffer.alloc(8192);
  let length = 0;
  try {
    if (tty) {
      input.setRawMode(true);
      requireValid(input.isRaw, "Use a private pipe for the transfer ticket.");
      process.stderr.write("Ready for private transfer ticket.\n");
    }
    // TTYs get one non-echoed line. Ordinary pipes contain one object up to EOF.
    for await (const block of input.iterator({ destroyOnReturn: false })) {
      requireValid(length + block.length <= line.length);
      block.copy(line, length);
      length += block.length;
      if (tty) {
        requireValid(!block.includes(3) && !block.includes(4), "Transfer cancelled.");
        if (block.includes(10) || block.includes(13)) break;
      }
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line.subarray(0, length)));
  } finally {
    line.fill(0);
    if (tty) {
      input.pause();
      input.setRawMode(!!prior);
    }
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [mode, first, second, ...extra] = process.argv.slice(2);
    requireValid(!extra.length && first && (mode === "inspect" ? second === undefined :
      ["upload", "download"].includes(mode) && second),
      "Use inspect FILE or upload|download LOCAL_SITE PATH with a private ticket on stdin.");
    const result = mode === "inspect" ? await inspectFile(first) :
      await transferFile(mode, first, second, await privateTicket());
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error instanceof Failure ? error.message : "Invalid transfer input.");
    process.exitCode = 1;
  }
}
