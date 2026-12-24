// Node 22+, no dependencies. Keep the short-lived ticket on private stdin.
import { createHash, randomUUID } from "node:crypto";
import { constants, fstatSync, lstatSync, unlinkSync } from "node:fs";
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
class Interrupted extends Failure {}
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
async function readChunk(file, size, index, base = 0) {
  const bytes = Buffer.alloc(lengthAt(size, index));
  for (let offset = 0; offset < bytes.length;) {
    const { bytesRead } = await file.read(bytes, offset, bytes.length - offset,
      base + index * chunkBytes + offset);
    requireValid(bytesRead > 0, "Source truncated.");
    offset += bytesRead;
  }
  return bytes;
}
async function withSource(path, ticket, fn) {
  const name = basename(path), source = await lstat(path,{bigint:true});
  requireValid(validName(name) && source.isFile(), "Choose a regular file with a safe basename.");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const initial = await file.stat({ bigint:true }), size = Number(initial.size);
    requireValid(initial.isFile() && Number.isSafeInteger(size) &&
      initial.dev===source.dev && initial.ino===source.ino);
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
    if (ticket.mime==="image/png") requireValid(ticket.mime===mime, "Image type mismatch.");
    else if (ticket.mime) requireValid(["application/pdf","text/plain","application/octet-stream"].includes(ticket.mime),
      "Unsupported type hint.");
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

// Foreground only. Use the exact local destination the owner chose at
// download and the size and digest from that authenticated offer. A peer's
// filename, a ticket, or a message must never select a local deletion.
async function deleteDownload(confirm, path, rawSize, sha256) {
  const invalid = "Cannot verify this private download for deletion.";
  requireValid(confirm === "--confirm-delete" && typeof path === "string" &&
    path.startsWith("/") && path === resolve(path) && path.slice(1).split("/").every(validName) &&
    /^(?:0|[1-9][0-9]{0,15})$/.test(rawSize) && Number.isSafeInteger(Number(rawSize)) &&
    /^[a-f0-9]{64}$/.test(sha256) && typeof process.getuid === "function" &&
    constants.O_NOFOLLOW && constants.O_NONBLOCK, invalid);
  const size = Number(rawSize), uid = BigInt(process.getuid());
  const dirs = [];
  for (let dir = dirname(path); dir !== dirname(dir); dir = dirname(dir)) dirs.unshift(dir);
  requireValid(dirs.length, invalid);
  const opts = {bigint:true};
  const same = (a,b) => a.dev === b.dev && a.ino === b.ino;
  // Owner-only final directory. Reject symlinks and replaceable ancestors.
  // A protected sticky parent such as /tmp is fine for a private subfolder.
  const checkDirs = prior => dirs.map((dir,i)=>{
    const d = lstatSync(dir,opts);
    requireValid(d.isDirectory() && (!prior || same(d,prior[i])) &&
      (i === dirs.length-1 ? d.uid === uid && !(d.mode & 0o077n) :
        (d.uid === 0n || d.uid === uid) && (!(d.mode & 0o022n) || (d.mode & 0o1000n))), invalid);
    return d;
  });
  const parents = checkDirs();
  const first = lstatSync(path,opts);
  const checkFile = stat => requireValid(stat.isFile() && stat.uid === uid && stat.nlink === 1n &&
    [0o400n,0o600n].includes(stat.mode & 0o7777n) && stat.size === BigInt(size) &&
    same(stat,first) && stat.ctimeNs === first.ctimeNs && stat.mtimeNs === first.mtimeNs,invalid);
  checkFile(first);
  const file = await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    checkFile(fstatSync(file.fd,opts));
    const hash = createHash("sha256");
    for (let i=0; i<count(size); i++) hash.update(await readChunk(file,size,i));
    requireValid(hash.digest("hex") === sha256,invalid);
    // Keep the descriptor open through unlink. No asynchronous work between
    // the final parent, descriptor and directory entry checks and removal.
    // POSIX unlink is path based. Use a trusted, exclusive local directory.
    checkDirs(parents);
    checkFile(fstatSync(file.fd,opts));
    checkFile(lstatSync(path,opts));
    unlinkSync(path);
    return {deleted:true};
  } finally { await file.close(); }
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
  const file = await open(temp, "wx+", 0o600);
  const inode = await file.stat({bigint:true});
  const owned = async () => {
    const entry = await lstat(temp,{bigint:true}).catch(error=>{
      if (error.code!=="ENOENT") throw error;
      return null;
    });
    return entry && entry.dev===inode.dev && entry.ino===inode.ino;
  };
  try {
    const result = await fn(file);
    const stat = await file.stat({bigint:true});
    await file.sync();
    requireValid(stat.nlink===1n && await owned(), "Download changed during transfer.");
    await unchanged(file, stat);
    remaining(ticket);
    await link(temp, target);
    return result;
  } finally {
    await file.close();
    if (await owned()) await unlink(temp);
  }
}

// An opt-in checkpoint contains only a binding, prefix digest, and complete
// chunks. Neither the transfer token nor the suggested filename is stored.
// Binding excludes ticket expiry and token so a renewed ticket can resume
// the same attachment to the same chosen destination.
async function privateDirectory(path, prior) {
  const dir=dirname(path), stat=await lstat(dir,{bigint:true});
  requireValid(await realpath(dir)===dir && stat.isDirectory() &&
    stat.uid===BigInt(process.getuid()) && !(stat.mode & 0o077n) &&
    (!prior || (stat.dev===prior.dev && stat.ino===prior.ino)),
    "Choose an owner-only checkpoint directory without symlinks.");
  return stat;
}
async function resumePath(path, target, ticket) {
  // Keep an incomplete checkpoint distinct from the final name on both
  // case-insensitive and Unicode-normalizing volumes.
  const key=value=>resolve(value).normalize("NFC").toLowerCase();
  requireValid(typeof path==="string" && path && validName(basename(path)) &&
    !path.split(/[\\/]/).includes("..") && !/[\\/]$/.test(path) && key(path)!==key(target) &&
    typeof process.getuid==="function" && constants.O_NOFOLLOW,
    "Choose a separate private checkpoint path on a supported filesystem.");
  path=resolve(path);
  const dir=await privateDirectory(path);
  const {origin, attachment, name, size, sha256, mime}=ticket;
  const binding=digest(JSON.stringify([origin,attachment,name,size,sha256,mime,chunkBytes,resolve(target)]));
  return {path,dir,header:Buffer.from("Dot Messaging partial v1 "+binding+"\n")};
}
async function copyPrefix(source, dest, size, offset, hash, ticket) {
  for (let index=0; index<size/chunkBytes; index++) {
    remaining(ticket);
    const bytes=await readChunk(source,size,index,offset);
    hash.update(bytes);
    await dest.writeFile(bytes);
  }
}
async function restorePrefix(part, dest, hash, ticket) {
  const old=await lstat(part.path,{bigint:true}).catch(error=>{
    if (error.code!=="ENOENT") throw error;
    return null;
  });
  if (!old) return 0;
  const invalid="Invalid checkpoint. Choose a new private path.";
  requireValid(old.isFile() && old.nlink===1n && old.uid===BigInt(process.getuid()) &&
    (old.mode & 0o077n)===0n,invalid);
  const file=await open(part.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat=await file.stat({bigint:true}), start=part.header.length+32;
    const size=Number(stat.size)-start;
    requireValid(stat.dev===old.dev && stat.ino===old.ino && stat.ctimeNs===old.ctimeNs &&
      Number.isSafeInteger(size) && size>0 && size<ticket.size && size%chunkBytes===0,invalid);
    const header=await readChunk(file,start,0);
    requireValid(header.subarray(0,part.header.length).equals(part.header),invalid);
    await copyPrefix(file,dest,size,start,hash,ticket);
    requireValid(header.subarray(part.header.length).equals(hash.copy().digest()),invalid);
    await unchanged(file,stat);
    await privateDirectory(part.path,part.dir);
    const current=await lstat(part.path,{bigint:true});
    requireValid(current.dev===stat.dev && current.ino===stat.ino && current.ctimeNs===stat.ctimeNs,invalid);
    // Consume only our own verified checkpoint. A later transient failure
    // will publish a new one. Never truncate, trust or overwrite another file.
    await unlink(part.path);
    return size/chunkBytes;
  } finally { await file.close(); }
}
async function savePrefix(part, file, size, hash, ticket) {
  await privateDirectory(part.path,part.dir);
  const expected=hash.copy().digest();
  await withDestination(part.path,ticket,async dest=>{
    const copied=createHash("sha256");
    await dest.writeFile(Buffer.concat([part.header,expected]));
    await copyPrefix(file,dest,size,0,copied,ticket);
    await privateDirectory(part.path,part.dir);
    requireValid(copied.digest().equals(expected),"Download changed during transfer.");
  });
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
      if (wait>=remaining(ticket) || wait>120000)
        throw new Interrupted("Try again later with a fresh ticket.");
      await sleep(wait);
    }
  }
  throw new Interrupted("Site unavailable. Check the transfer before retrying.");
}

export async function transferFile(mode, localSite, path, ticket, { fetch = globalThis.fetch, sleep = delay, resume } = {}) {
  try {
    requireValid(mode === "upload" || mode === "download");
    // Snapshot the capability before the first await. The caller's object can change.
    ticket = { ...ticket };
    validate(ticket, localSite);
    const upload = mode === "upload", handle = upload ? withSource : withDestination;
    requireValid(!upload || resume===undefined,"Checkpoints apply only to downloads.");
    const part=resume===undefined ? null : await resumePath(resume,path,ticket);
    return await handle(path, ticket, async (file, initial) => {
      const { name, size, sha256 } = ticket, hash = createHash("sha256");
      let index=part ? await restorePrefix(part,file,hash,ticket) : 0;
      try {
        for (; index < count(size); index++) {
          const input = upload ? await readChunk(file, size, index) : undefined;
          if (upload) await unchanged(file, initial);
          const bytes = await exchange(ticket, index, input, fetch, sleep);
          hash.update(bytes);
          if (!upload) await file.writeFile(bytes);
        }
      } catch (error) {
        if (!part || !index || !(error instanceof Interrupted)) throw error;
        await savePrefix(part,file,index*chunkBytes,hash,ticket);
        throw new Failure("Download interrupted. Resume with the same paths and a valid ticket.");
      }
      requireValid(hash.digest("hex") === sha256, "File checksum mismatch.");
      if (upload) await unchanged(file, initial);
      else {
        // Check the actual file before the atomic link, including any restored
        // prefix. A staged-file edit during a later request cannot be published.
        const stat=await file.stat({bigint:true}), disk=createHash("sha256");
        requireValid(Number(stat.size)===size,"Download size mismatch.");
        for (let i=0;i<count(size);i++) {
          remaining(ticket);
          disk.update(await readChunk(file,size,i));
        }
        await unchanged(file,stat);
        requireValid(disk.digest("hex")===sha256,"File checksum mismatch.");
      }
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
    if (mode === "delete-download") {
      requireValid(extra.length === 2,"Use delete-download --confirm-delete ABSOLUTE_PATH SIZE SHA256.");
      console.log(JSON.stringify(await deleteDownload(first,second,...extra)));
    } else {
      const resume=mode==="download" && extra.length===2 && extra[0]==="--resume" && extra[1];
      requireValid((!extra.length || resume) && first && (mode === "inspect" ? second === undefined :
        ["upload", "download"].includes(mode) && second),
        "Use inspect FILE or upload|download LOCAL_SITE PATH [--resume PRIVATE_PATH] with ticket on stdin.");
      const result = mode === "inspect" ? await inspectFile(first) :
        await transferFile(mode, first, second, await privateTicket(),resume?{resume}:{});
      console.log(JSON.stringify(result));
    }
  } catch (error) {
    console.error(error instanceof Failure ? error.message : "Invalid transfer input.");
    process.exitCode = 1;
  }
}
