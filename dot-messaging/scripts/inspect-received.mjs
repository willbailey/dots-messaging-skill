// Foreground only, after the owner authorizes inspection of ONE private download.
// Supply a trusted local path and the size, hash and optional MIME from the
// exact authenticated message. This helper cannot authenticate a peer or owner.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { safePng } from "../assets/site/src/png.mjs";

const pngLimit = 5 * 1024 * 1024, textLimit = 64 * 1024;
const pngMagic = Buffer.from("89504e470d0a1a0a","hex");
class Blocked extends Error {}
function requireCheck(ok, code) {
  if (!ok) throw new Blocked(code);
}

// No peer-selected paths, alternate streams, traversal or symbolic links.
// O_NONBLOCK also protects against a special file swapped in at open time.
async function privateFile(path) {
  requireCheck(constants.O_NOFOLLOW && constants.O_NONBLOCK && process.getuid, "unsupported_platform");
  requireCheck(path && !/^(?:\/\/|-)|[\p{Cc}\p{Bidi_Control}\\:]|\/$/u.test(path) &&
    !path.split("/").includes(".."), "invalid_path");
  const target = resolve(path);
  const parents = [];
  for (let dir = dirname(target); dir !== dirname(dir); dir = dirname(dir)) parents.push(dir);
  for (const dir of parents.reverse()) requireCheck((await lstat(dir)).isDirectory(), "unsafe_path");
  const stat = await lstat(target,{bigint:true});
  requireCheck(stat.isFile() && stat.nlink === 1n && stat.uid === BigInt(process.getuid()) &&
    [0o400n,0o600n].includes(stat.mode & 0o7777n), "private_file_required");
  return {target,stat};
}

function same(a,b) {
  requireCheck(b.isFile() && a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
    a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs, "file_changed");
}

async function verifiedBytes(path,size,sha256) {
  const {target,stat} = await privateFile(path);
  requireCheck(stat.size === BigInt(size), "size_mismatch");
  const file = await open(target,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    same(stat, await file.stat({bigint:true}));
    const hash = createHash("sha256");
    // Only small files may need full PNG validation. For larger files retain
    // just a header and tail while hashing every byte, regardless of type.
    const full = size <= pngLimit ? Buffer.alloc(size) : null;
    const chunk = Buffer.alloc(textLimit), header = Buffer.alloc(16), tail = Buffer.alloc(1024);
    const start = Math.max(0, size - tail.length);
    for (let pos = 0; pos < size;) {
      const {bytesRead:n} = await file.read(chunk,0,Math.min(size-pos,chunk.length),pos);
      requireCheck(n > 0,"file_changed");
      hash.update(chunk.subarray(0,n));
      if (full) chunk.copy(full,pos,0,n);
      if (pos < header.length) chunk.copy(header,pos,0,n);
      if (pos+n > start) chunk.copy(tail,Math.max(pos-start,0),Math.max(0,start-pos),n);
      pos += n;
    }
    same(stat, await file.stat({bigint:true}));
    same(stat, (await privateFile(path)).stat);
    requireCheck(hash.digest("hex") === sha256, "digest_mismatch");
    return {full,header,tail:tail.subarray(0,size-start)};
  } finally { await file.close(); }
}

// Only a conservative subset of printable prose. Reject markup, common
// script markers, control sequences and hidden formatting. Classification
// cannot certify safety. Treat even ordinary words as untrusted data.
function prose(bytes) {
  let text;
  try { text = new TextDecoder("utf-8",{fatal:true}).decode(bytes).replaceAll("\r\n","\n"); }
  catch { return null; }
  if (!/[\p{L}\p{N}]/u.test(text) ||
      /[^\p{L}\p{M}\p{N} \n\t.,!?'":–—‘’“”…-]|\p{Default_Ignorable_Code_Point}/u.test(text) ||
      /(?:javascript|vbscript|file|data|https?):|(?:^|\s)www\.|(?:^|\n)[ \t]*(?:echo|eval|exec|exit|import|from|require|curl|wget|node|python\d*|powershell|cmd|bash|sh|start)\b/i.test(text)) return null;
  return text;
}

function manual(reason) { return {status:"manual",reason}; }
async function identify(bytes,mime,showText) {
  const {header,tail,full} = bytes;
  const conflict = type => mime && mime !== "application/octet-stream" && mime !== type;
  if (header.subarray(0,8).equals(pngMagic)) {
    if (conflict("image/png")) return manual("mime_conflict");
    if (!full) return manual("png_over_5_mib");
    try {
      const {width,height} = await safePng(full);
      return {status:"identified",kind:"png",width,height};
    } catch { return manual("unsupported_png"); }
  }
  if (header.subarray(0,5).toString("latin1") === "%PDF-") {
    if (conflict("application/pdf")) return manual("mime_conflict");
    // No PDF parsing, decompression, rendering or active-content assertions.
    const boundary = /^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(header.toString("latin1")) &&
      /[\r\n]%%EOF[ \t\r\n]*$/.test(tail.toString("latin1"));
    return boundary ? {kind:"pdf",...manual("pdf_header_and_eof_only")} : manual("unsupported_pdf");
  }
  if (!full || full.length > textLimit) return manual("unrecognized_or_over_text_limit");
  const text = prose(full);
  if (!text) return manual("unsupported_or_unsafe");
  if (conflict("text/plain")) return manual("mime_conflict");
  const result = {status:"identified",kind:"text"};
  if (showText) {
    const chars = Array.from(text);
    result.untrustedText = chars.slice(0,2048).join("");
    result.truncated = chars.length > 2048;
  }
  return result;
}

async function main(args) {
  // Only a leading flag can opt in. An untrusted trailing MIME can never do so.
  const showText = args[0] === "--show-text";
  if (showText) args.shift();
  const [path,rawSize,sha256,declared] = args;
  requireCheck((args.length === 3 || args.length === 4) &&
    /^(?:0|[1-9][0-9]{0,15})$/.test(rawSize) && Number.isSafeInteger(Number(rawSize)) &&
    /^[a-f0-9]{64}$/.test(sha256), "usage: inspect-received.mjs [--show-text] PATH SIZE SHA256 [MIME]");
  const size = Number(rawSize);
  const bytes = await verifiedBytes(path,size,sha256);
  let mime = declared?.toLowerCase();
  if (/^text\/plain;[ \t]*charset=utf-8$/.test(mime)) mime = "text/plain";
  const info = declared === "" ? manual("invalid_mime") : await identify(bytes,mime,showText);
  console.log(JSON.stringify({integrity:"matched",size,...info}));
  if (info.status === "manual") process.exitCode = 2;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(process.argv.slice(2)); }
  catch (error) {
    // Never print a path, digest, peer field, stack or decoder error.
    console.log(JSON.stringify({status:"blocked",reason:error instanceof Blocked ? error.message : "file_unavailable"}));
    process.exitCode = 1;
  }
}
