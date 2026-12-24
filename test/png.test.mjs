import test from "node:test";
import assert from "node:assert/strict";
import { crc32, deflateSync, deflateRawSync, gzipSync, inflateSync } from "node:zlib";
import { safePng } from "../dot-messaging/assets/site/src/png.mjs";

const magic=Buffer.from("89504e470d0a1a0a","hex");
const rgb=Buffer.from([0,10,20,30]);
const compressed=deflateSync(rgb);
const join=(...parts)=>Buffer.concat(parts);
function word(value) {
  const out=Buffer.alloc(4);
  out.writeUInt32BE(value);
  return out;
}
function chunk(tag, data=Buffer.alloc(0)) {
  const body=join(Buffer.from(tag),data);
  return join(word(data.length),body,word(crc32(body)));
}
function header(w=1,h=1,flags=[8,2,0,0,0]) {
  return chunk("IHDR",join(word(w),word(h),Buffer.from(flags)));
}
const idat=chunk("IDAT",compressed), end=chunk("IEND");
const png=(data=compressed)=>join(magic,header(),chunk("IDAT",data),end);
const valid=png();

function unpack(preview) {
  assert.ok(preview instanceof Uint8Array);
  assert.ok(preview.length<44000);
  const bytes=Buffer.from(preview);
  assert.deepEqual(bytes.subarray(0,8),magic);
  let pos=8;
  function read(tag) {
    const size=bytes.readUInt32BE(pos), start=pos+8, last=start+size;
    assert.equal(bytes.toString("ascii",pos+4,start),tag);
    assert.equal(bytes.readUInt32BE(last),crc32(bytes.subarray(pos+4,last)));
    pos=last+4;
    return bytes.subarray(start,last);
  }
  const ihdr=read("IHDR"), w=ihdr.readUInt32BE(0), h=ihdr.readUInt32BE(4);
  assert.deepEqual(ihdr.subarray(8),Buffer.from([8,2,0,0,0]));
  assert.ok(w>0 && h>0 && w<=128 && h<=128);
  const raw=inflateSync(read("IDAT"));
  assert.equal(raw.length,h*(3*w+1));
  assert.equal(read("IEND").length,0);
  assert.equal(pos,bytes.length);
  return {w,h,raw};
}

test("safe PNG accepts split IDAT and fixed color metadata, emits only RGB pixels",async()=>{
  const bytes=join(magic,header(),chunk("sRGB",Buffer.of(1)),chunk("gAMA",word(45455)),
    chunk("cHRM",join(...[31270,32900,64000,33000,30000,60000,15000,6000].map(word))),
    chunk("pHYs",join(word(3780),word(3780),Buffer.of(1))),
    chunk("IDAT",compressed.subarray(0,1)),chunk("IDAT",compressed.subarray(1)),end);
  const subarray=join(Buffer.alloc(17),bytes,Buffer.alloc(3)).subarray(17,-3);
  const {width,height,preview}=await safePng(subarray);
  assert.deepEqual([width,height],[1,1]);
  assert.deepEqual(unpack(preview),{w:1,h:1,raw:rgb});
  assert.deepEqual(subarray,bytes);
});

test("RGB and RGBA unfilter all five scanline types, flatten hidden pixels",async()=>{
  for (const channels of [3,4]) {
    const w=8, h=10, encoded=[], expected=[];
    for (let y=0; y<h; y++) {
      const filter=y%5;
      encoded.push(filter);
      expected.push(0);
      const value=(x,y,c)=>x<0||y<0 ? 0 :
        c===3 ? [255,0,60,180][x%4] : (x*151 + y*81 + c*111)%256;
      for (let x=0; x<w; x++) {
        for (let c=0; c<channels; c++) {
          const v=value(x,y,c), a=value(x-1,y,c), b=value(x,y-1,c), d=value(x-1,y-1,c);
          const near=[a,b,d].sort((m,n)=>Math.abs(a+b-d-m)-Math.abs(a+b-d-n))[0];
          encoded.push(v-[0,a,b,Math.floor((a+b)/2),near][filter]);
          const opacity=channels===4 ? value(x,y,3)/255 : 1;
          if (c<3) expected.push(Math.round(v*opacity+255*(1-opacity)));
        }
      }
    }
    const file=join(magic,header(w,h,[8,channels===3?2:6,0,0,0]),
      chunk("IDAT",deflateSync(Buffer.from(encoded))),end);
    const {preview}=await safePng(file);
    assert.deepEqual(unpack(preview),{w,h,raw:Buffer.from(expected)});
  }
});

test("near-4 MiB synthetic image preserves aspect and has a bounded thumbnail",async()=>{
  const w=1536,h=855,row=1+3*w;
  const raw=Buffer.alloc(row*h);
  for (let y=0; y<h; y++) {
    for (let x=0; x<w; x++) {
      const i=y*row+1+x*3;
      raw[i]=x;
      raw[i+1]=y;
      raw[i+2]=101;
    }
  }
  const file=join(magic,header(w,h),chunk("IDAT",deflateSync(raw,{level:0})),end);
  assert.ok(file.length>3900000 && file.length<4000000);
  const {preview,width,height}=await safePng(file);
  assert.deepEqual([width,height],[w,h]);
  const thumb=unpack(preview);
  assert.ok(Math.abs(thumb.h/ thumb.w - h/w)<0.01);
  const first=1+3*Math.floor(.5*w/thumb.w)+row*Math.floor(.5*h/thumb.h);
  assert.deepEqual(thumb.raw.subarray(1,4),raw.subarray(first,first+3));
});

test("max dimensions and pixel budget are accepted, out-of-bounds geometry fails",async()=>{
  for (const [w,h] of [[4096,1024],[1,4096]]) {
    const raw=Buffer.alloc((w*4+1)*h);
    const file=join(magic,header(w,h,[8,6,0,0,0]),chunk("IDAT",deflateSync(raw)),end);
    const {preview,width,height}=await safePng(file);
    assert.deepEqual([width,height],[w,h]);
    unpack(preview);
  }
  for (const [w,h] of [[0,1],[1,0],[4097,1],[1,4097],[4096,1025],[0xffffffff,1]]) {
    await assert.rejects(safePng(join(magic,header(w,h),idat,end)),/unsupported_png/);
  }
  await assert.rejects(safePng(join(valid,Buffer.alloc(5*1024*1024))),/unsupported_png/);
});

test("malformed headers, magic, checksums, chunks, truncation and polyglots fail",async()=>{
  const badCRC=Buffer.from(valid);
  badCRC[badCRC.length-13]^=1;
  const many=Array(4096).fill(chunk("IDAT"));
  for (const bytes of [
    null, {}, "image/png", new Uint8Array(0), Buffer.from("<svg/>"), valid.subarray(1), badCRC,
    valid.subarray(0,-1), valid.subarray(0,-12), join(valid,Buffer.from("PK\x03\x04")),
    join(magic,word(0xffffffff),header(),idat,end),join(magic,idat,header(),end),
    join(magic,header(),end),join(magic,header(),chunk("IDAT"),end),
    join(magic,header(),header(),idat,end), join(magic,header(),idat,chunk("IEND",Buffer.of(1))),
    join(magic,header(),...many,idat,end),join(magic,chunk("IHDR",Buffer.alloc(12)),idat,end),
    join(magic,header(),idat,chunk("sRGB",Buffer.of(0)),idat,end),
  ]) await assert.rejects(safePng(bytes));
  for (const flags of [[16,2,0,0,0],[8,3,0,0,0],[8,0,0,0,0],[8,2,1,0,0],[8,2,0,1,0],[8,2,0,0,1]])
    await assert.rejects(safePng(join(magic,header(1,1,flags),idat,end)));
});

test("no animation, text, profiles, malformed or repeated metadata",async()=>{
  for (const tag of ["tEXt","zTXt","iTXt","eXIf","iCCP","acTL","fcTL","fdAT","PLTE","tRNS","zzZZ"]) {
    await assert.rejects(safePng(join(magic,header(),chunk(tag,Buffer.from("untrusted")),idat,end)));
  }
  const srgb=chunk("sRGB",Buffer.of(0));
  for (const item of [join(srgb,srgb),chunk("sRGB",Buffer.of(4)),chunk("gAMA",word(0)),
    chunk("pHYs",join(word(99999999),word(100),Buffer.of(1))),chunk("cHRM",Buffer.alloc(32))])
    await assert.rejects(safePng(join(magic,header(),item,idat,end)));
});

test("rejects checksum tampering, zlib junk, invalid filters and overexpansion",async()=>{
  const corrupt=Buffer.from(compressed);
  corrupt[corrupt.length-1]^=1;
  for (const payload of [
    corrupt, compressed.subarray(0,-1), deflateRawSync(rgb), gzipSync(rgb),
    deflateSync(rgb,{dictionary:Buffer.from("x")}),
    join(compressed,Buffer.of(0)), join(compressed,compressed.subarray(-4)),
    join(compressed,compressed), deflateSync(Buffer.of(5,1,2,3)),
    deflateSync(Buffer.alloc(3)),deflateSync(Buffer.alloc(5)),
    deflateSync(Buffer.alloc(32*1024*1024)),
  ]) await assert.rejects(safePng(png(payload)));
});

test("trailing zlib data fails even when native inflate ignores trailing bytes",async t=>{
  t.mock.method(globalThis,"DecompressionStream",function() {
    const parts=[];
    return new TransformStream({
      transform(data) { parts.push(data); },
      flush(controller) { controller.enqueue(inflateSync(join(...parts))); },
    });
  });
  assert.deepEqual(unpack((await safePng(valid)).preview).raw,rgb);
  await assert.rejects(safePng(png(join(compressed,compressed.subarray(-4)))));
});
