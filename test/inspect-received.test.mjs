import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, linkSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

const script="dot-messaging/scripts/inspect-received.mjs";
function directory(t) {
  const path=mkdtempSync(join(realpathSync(tmpdir()),"triage-demo-"));
  t.after(()=>rmSync(path,{recursive:true,force:true}));
  return path;
}
function fixture(dir,name,data) {
  const file=join(dir,name), bytes=Buffer.from(data);
  writeFileSync(file,bytes,{mode:0o600});
  return [file,String(bytes.length),createHash("sha256").update(bytes).digest("hex")];
}
function inspect(args,status) {
  const {status:code,stdout,stderr,error}=spawnSync(process.execPath,[script,...args],{
    encoding:"utf8",timeout:8000,maxBuffer:16384,env:{}});
  assert.ifError(error);
  assert.equal(stderr,"");
  assert.equal(code,status,stdout);
  assert.equal(stdout.trim().split("\n").length,1);
  const result=JSON.parse(stdout);
  assert.equal(result.status,["identified","blocked","manual"][status]);
  assert.equal(result.integrity,status===1 ? undefined : "matched");
  if(status!==0) assert.equal(result.untrustedText,undefined);
  assert.doesNotMatch(stdout,/triage-demo-/);
  return result;
}
function word(n) {
  const data=Buffer.alloc(4);
  data.writeUInt32BE(n);
  return data;
}
function part(name,bytes=Buffer.alloc(0)) {
  const body=Buffer.concat([Buffer.from(name),bytes]);
  return Buffer.concat([word(bytes.length),body,word(crc32(body))]);
}
function png(width=1) {
  return Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),
    part("IHDR",Buffer.concat([word(width),word(1),Buffer.of(8,2,0,0,0)])),
    part("IDAT",deflateSync(Buffer.of(0,1,2,3))),part("IEND")]);
}

test("importing the CLI does not run inspections or emit content",()=>{
  const result=spawnSync(process.execPath,["--input-type=module","--eval","import './"+script+"'"],{env:{},encoding:"utf8"});
  assert.equal(result.status,0);
  assert.equal(result.stdout+result.stderr,"");
});

test("CLI verifies the exact bytes first and returns no content, path, digest or MIME by default",t=>{
  const dir=directory(t);
  const a=fixture(dir,"fictional.png","Private demo message.\r\nCafé tomorrow?");
  assert.deepEqual(inspect(a,0),{integrity:"matched",size:Number(a[1]),status:"identified",kind:"text"});
  assert.equal(inspect([a[0],"999",a[2]],1).reason,"size_mismatch");
  assert.equal(inspect(["--show-text",a[0],a[1],"f".repeat(64)],1).reason,"digest_mismatch");
  for(const size of ["-1","1.0","123abc","9007199254740992"]) inspect([a[0],size,a[2]],1);
  inspect([a[0],a[1],"not-a-digest"],1);
  writeFileSync(a[0],Buffer.alloc(Number(a[1]),65));
  assert.equal(inspect(["--show-text",...a],1).reason,"digest_mismatch");
});

test("text display is explicit, bounded, untrusted and cannot be requested by a peer MIME",t=>{
  const dir=directory(t);
  const a=fixture(dir,"demo.bin","Café tomorrow?\r\nTwo or four?");
  const text=inspect(["--show-text",...a,"text/plain; charset=UTF-8"],0);
  assert.equal(text.untrustedText,"Café tomorrow?\nTwo or four?");
  assert.equal(text.truncated,false);
  for(const mime of ["--show-text","image/png","text/html","application/pdf","bad MIME with private text"])
    assert.equal(inspect([...a,mime],2).reason,"mime_conflict");
  const chars="𐐀".repeat(2049);
  const long=fixture(dir,"long",chars);
  const clipped=inspect(["--show-text",...long],0);
  assert.equal(clipped.untrustedText,"𐐀".repeat(2048));
  assert.equal(clipped.truncated,true);
  const tooLong=fixture(dir,"over-limit","b".repeat(65537));
  assert.equal(inspect(["--show-text",...tooLong],2).reason,"unrecognized_or_over_text_limit");
});

test("markup, script, terminal controls, malformed UTF-8 and binary stay opaque even if labeled text",t=>{
  const dir=directory(t);
  const samples=["<svg onload='alert(1)'/>","<script>example</script>","#!/bin/sh\necho ignored",
    "javascript:alert('ignored')","echo ignored","https://demo.invalid/","data:text/html,ignored",
    "File\u202edemo","demo\u200bhidden","A\x1b[0m","demo\0file",Buffer.of(0xc0,0xaf),Buffer.of(80,75,3,4)];
  for(const sample of samples) {
    const args=fixture(dir,"message.txt",sample);
    assert.equal(inspect(["--show-text",...args,"text/plain"],2).reason,"unsupported_or_unsafe");
  }
  assert.deepEqual(readdirSync(dir),["message.txt"]);
});

test("PNG uses the passive parser and rejects malformed, oversized or MIME-conflicting content",t=>{
  const dir=directory(t), image=png();
  const args=fixture(dir,"demo.pdf",image);
  assert.deepEqual(inspect(["--show-text",...args,"image/png"],0),
    {status:"identified",kind:"png",width:1,height:1,integrity:"matched",size:image.length});
  assert.equal(inspect([...args,"text/plain"],2).reason,"mime_conflict");
  for(const sample of [png(4097),image.subarray(0,-1),Buffer.concat([image,Buffer.from("tail")])])
    assert.equal(inspect(fixture(dir,"broken",sample),2).reason,"unsupported_png");
  const huge=fixture(dir,"large",Buffer.concat([image,Buffer.alloc(5*1024*1024)]));
  assert.equal(inspect(huge,2).reason,"png_over_5_mib");
  assert.equal(inspect([huge[0],huge[1],args[2]],1).reason,"digest_mismatch");
});

test("PDFs remain manual even with both boundaries and a declared type. No parsing or script output",t=>{
  const dir=directory(t);
  const pdf=fixture(dir,"renamed.txt","%PDF-1.7\n/OpenAction /JavaScript (secret)\n%%EOF\n");
  assert.deepEqual(inspect(["--show-text",...pdf,"application/pdf"],2),{
    integrity:"matched",size:Number(pdf[1]),kind:"pdf",status:"manual",reason:"pdf_header_and_eof_only"});
  assert.equal(inspect([...pdf,"text/plain"],2).reason,"mime_conflict");
  assert.equal(inspect(fixture(dir,"missing","%PDF-2.0\nno trailer\n"),2).reason,"unsupported_pdf");
  assert.equal(inspect(fixture(dir,"extra","%PDF-1.4\n%%EOF\ntrailing"),2).reason,"unsupported_pdf");
  const large=fixture(dir,"over-buffer",Buffer.concat([Buffer.from("%PDF-1.4\n"),Buffer.alloc(5242880),Buffer.from("\n%%EOF\n")]));
  assert.equal(inspect(large,2).kind,"pdf");
});

test("rejects linked, executable, shared, missing, traversing and non-file inputs without leaking paths",t=>{
  const dir=directory(t), args=fixture(dir,"data","benign sample");
  const run=path=>inspect(["--show-text",path,...args.slice(1)],1);
  const symlink=join(dir,"alias"), parent=join(dir,"parent");
  symlinkSync(args[0],symlink);
  symlinkSync(dir,parent,"dir");
  run(symlink);
  run(join(parent,"data"));
  run(dir+"/../fake/data");
  run(dir);
  run(join(dir,"missing"));
  run("https://demo.invalid/never-open");
  chmodSync(args[0],0o700);
  run(args[0]);
  chmodSync(args[0],0o644);
  run(args[0]);
  chmodSync(args[0],0o600);
  linkSync(args[0],join(dir,"hard"));
  run(args[0]);
});
