import test from "node:test";
import assert from "node:assert/strict";
import {crc32,deflateSync,inflateSync} from "node:zlib";
import {inlinePng,pngParse,safePng} from "../dot-messaging/assets/site/src/png.mjs";

const magic=Buffer.from("89504e470d0a1a0a","hex");
const join=(...parts)=>Buffer.concat(parts);
const word=n=>{const out=Buffer.alloc(4);out.writeUInt32BE(n);return out;};
function chunk(name,payload=Buffer.alloc(0)) {
  const body=join(Buffer.from(name),payload);
  return join(word(payload.length),body,word(crc32(body)));
}
const header=(w=1,h=1,color=2)=>chunk("IHDR",join(word(w),word(h),Buffer.of(8,color,0,0,0)));
const end=chunk("IEND");
const data=chunk("IDAT",deflateSync(Buffer.of(0,16,32,48)));
const png=(...parts)=>join(magic,header(),...parts,end);
const marker=Buffer.from("synthetic\0https://example.invalid/do-not-open");
const text=chunk("tEXt",marker);

test("the local viewer rebuilds a 3.44 MB generated image with metadata as a 768px RGB raster",async()=>{
  const width=1536,height=740,stride=width*3+1;
  const raw=Buffer.alloc(height*stride);
  for(let y=0;y<height;y++) for(let x=0;x<width;x++){
    const offset=y*stride+x*3+1;
    raw[offset]=x;raw[offset+1]=y;raw[offset+2]=91;
  }
  const encoded=deflateSync(raw,{level:0});
  const start=join(magic,header(width,height),chunk("eXIf",marker),chunk("iCCP",marker),text);
  const last=join(chunk("IDAT",encoded.subarray(0,123)),chunk("IDAT",encoded.subarray(123)),
    chunk("iTXt",marker),chunk("zTXt",marker),text,end);
  const payload=Buffer.alloc(3444402-start.length-last.length-12,42);
  const file=join(start,chunk("caBX",payload),last);
  assert.equal(file.length,3444402);
  await assert.rejects(safePng(file),/unsupported_png/);
  assert.throws(()=>pngParse(file),/unsupported_png/);
  const result=await inlinePng(file);
  assert.deepEqual([result.width,result.height],[width,height]);
  const {width:w,height:h,channels,data}=pngParse(result.preview);
  assert.deepEqual([w,h,channels],[768,370,3]);
  assert.equal(result.preview.length,57+data.length); // exactly IHDR, IDAT, IEND
  assert.equal(Buffer.from(result.preview).includes(marker),false);
  const rgb=inflateSync(data);
  assert.equal(rgb.length,(w*3+1)*h);
  assert.deepEqual(rgb.subarray(0,4),Buffer.of(0,1,1,91));
  const clean=join(magic,header(width,height),chunk("IDAT",encoded),end);
  const thumb=pngParse((await safePng(clean)).preview);
  assert.equal(thumb.width,120);
});

test("inline PNGs keep their size below the bound and never reveal fully transparent pixels",async()=>{
  const bytes=join(magic,header(2,1,6),text,
    chunk("IDAT",deflateSync(Buffer.of(0,201,3,15,0,4,5,6,255))),end);
  const {preview}=await inlinePng(bytes);
  const {width,height,channels,data:encoded}=pngParse(preview);
  assert.deepEqual([width,height,channels],[2,1,3]);
  assert.deepEqual(inflateSync(encoded),Buffer.of(0,255,255,255,4,5,6));
  for (const tag of ["caBX","eXIf","iCCP","iTXt","tEXt","zTXt"]) {
    const metadata=chunk(tag,marker);
    const raster=await inlinePng(png(metadata,data));
    assert.deepEqual(inflateSync(pngParse(raster.preview).data),Buffer.of(0,16,32,48));
    await assert.rejects(safePng(png(metadata,data)),/unsupported_png/);
    metadata[8]^=1;
    await assert.rejects(inlinePng(png(metadata,data)),/unsupported_png/);
  }
});

test("inline viewer fails closed on animation, IDAT gaps, unsupported chunks and malformed payloads",async()=>{
  for (const tag of ["acTL","fcTL","fdAT","tRNS","PLTE","IHDR","ABCD","zzZZ"]) {
    await assert.rejects(inlinePng(png(chunk(tag,marker),data)),/unsupported_png/);
    await assert.rejects(inlinePng(png(data,chunk(tag,marker))),/unsupported_png/);
  }
  const compressed=deflateSync(Buffer.of(0,1,2,3));
  for(const file of [
    png(chunk("IDAT",compressed.subarray(0,1)),text,chunk("IDAT",compressed.subarray(1))),
    png(text,chunk("IDAT",join(compressed,Buffer.of(0)))),
    png(text,chunk("IDAT",deflateSync(Buffer.of(5,1,2,3)))),
    join(png(text,data),marker),png(text,data).subarray(0,-1),marker,
    png(...Array(4096).fill(text),data),png(chunk("caBX",Buffer.alloc(5*1024*1024)),data),
    join(magic,header(4096,1025),text,data,end),join(magic,header(4097,1),text,data,end),
    png(text,chunk("IDAT",deflateSync(Buffer.alloc(8*1024*1024))))
  ]) await assert.rejects(inlinePng(file));
});
