import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { crc32, deflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { safePng } from "../dot-messaging/assets/site/src/png.mjs";

import {checkPrimaryProfile} from "../dot-messaging/scripts/sync-profile.mjs";

const script = fileURLToPath(new URL("../dot-messaging/scripts/profile-avatar.py", import.meta.url));
const marker = "Synthetic-private-note";
function python(args, input) {
  const result = spawnSync("python3", args, {input, timeout: 12000, maxBuffer: 4*1024*1024+100});
  assert.ifError(result.error);
  return result;
}
const available = python(["-c","from PIL import Image"]).status === 0;
const withPillow = {skip:available ? false : "Pillow is absent"};
const convert = (input,...args)=>python([script,...args],input);
function rejected(input,...args) {
  const result = convert(input,...args);
  assert.equal(result.status,1);
  assert.equal(result.stdout.length,0);
  assert.equal(result.stderr.toString(),"avatar_invalid\n");
}

function fixture(kind) {
  const generated = python(["-c",`
from PIL import Image, PngImagePlugin
import io, sys, random
kind = sys.argv[1]
out = io.BytesIO()
image = Image.new("RGBA", (200,80), (23,40,169,140))
exif = Image.Exif()
exif[270] = "${marker}"
exif[274] = 6
if kind == "jpeg":
    image.convert("RGB").save(out, "JPEG", exif=exif)
elif kind in ("plain-vp8", "plain-vp8l"):
    image.convert("RGB").save(out,"WEBP",lossless=kind.endswith("l"))
elif kind in ("webp-lossy", "webp-lossless"):
    image.save(out,"WEBP",lossless=kind.endswith("lossless"),exif=exif)
elif kind in ("apng","animated-webp"):
    second = Image.new("RGBA", image.size, (99,30,66,128))
    image.save(out, "PNG" if kind == "apng" else "WEBP", save_all=True,
               append_images=[second], duration=200)
elif kind == "noisy":
    size = (384,384)
    Image.frombytes("RGBA",size,random.Random(2345).randbytes(384*384*4)).save(out,"PNG")
elif kind == "gif":
    image.save(out,"GIF")
elif kind == "too-wide":
    Image.new("RGB",(4097,2)).save(out,"PNG")
elif kind == "too-many":
    Image.new("RGB",(2049,2048)).save(out,"PNG")
else:
    metadata=PngImagePlugin.PngInfo()
    metadata.add_text("description","${marker}")
    image.save(out,"PNG",pnginfo=metadata,dpi=(72,72),icc_profile=b"${marker}")
sys.stdout.buffer.write(out.getvalue())
`,kind]);
  assert.equal(generated.status,0);
  return generated.stdout;
}

const plan={context:"private-owner",actor:"primary-dot",operation:"check",approved:true};
test("profile dry-run accepts only a private, approved self-lookup and returns no personal data",async()=>{
  let calls=0;
  const lookup=async()=>{calls++;throw Error(marker);};
  for(const override of [{context:"room.message"},{context:"group"},{actor:"codex"},{operation:"install"}]){
    assert.deepEqual(await checkPrimaryProfile({...plan,...override},lookup),{state:"wrong_context"});
  }
  assert.deepEqual(await checkPrimaryProfile({...plan,approved:false},lookup),{state:"approval_needed"});
  assert.deepEqual(await checkPrimaryProfile(plan),{state:"lookup_unavailable"});
  assert.equal(calls,0);
  assert.deepEqual(await checkPrimaryProfile(plan,lookup),{state:"profile_unavailable"});
  assert.equal(calls,1);
  for(const reply of [{isError:true,name:marker},{content:[{type:"text",text:"My name is "+marker}]},
    {structuredContent:{name:""}},{error:marker,name:marker}]){
    assert.deepEqual(await checkPrimaryProfile(plan,async()=>reply),{state:"profile_unavailable"});
  }
});
test("profile dry-run recognizes a trusted default appearance without requiring image conversion",async()=>{
  const typed=fields=>({content:[{type:"text",text:JSON.stringify(fields)}]});
  const plain={name:marker};
  const explicit={...plain,avatar_type:"DeFaUlT",avatar_url:"https://example.invalid/"+marker};
  for(const fields of [plain,explicit]){
    for(const reply of [fields,{structuredContent:fields},typed(fields)]){
      assert.deepEqual(await checkPrimaryProfile(plan,async()=>reply),{state:"default_avatar_ready"});
    }
  }
  for(const reply of [{...plain,avatar_type:"custom"},typed({...plain,avatar_type:"custom"}),
    {structuredContent:{...plain,avatar_url:explicit.avatar_url}},
    {...plain,avatar_type:"unrecognized"},{...explicit,image:Buffer.from("broken")},
    {...explicit,image:explicit.avatar_url},{...plain,avatarRemoved:true}]){
    const result=await checkPrimaryProfile(plan,async()=>reply);
    assert.ok(["name_only","profile_unavailable"].includes(result.state));
    assert.deepEqual(Object.keys(result),["state"]);
  }
});
test("rendered-interactive self lookup without a PNG reports only default readiness",async()=>{
  const fields={name:"Birch",avatar_type:"rendered-interactive",avatar_url:null,appearance:{style:marker}};
  for(const reply of [fields,{structuredContent:fields},{content:[{type:"text",text:JSON.stringify(fields)}]}]){
    assert.deepEqual(await checkPrimaryProfile(plan,async()=>reply),{state:"default_avatar_ready"});
  }
  for(const change of [{avatar_type:"rendered"},{avatar_type:"custom"},{avatar_type:"RENDERED-INTERACTIVE"},
    {avatar_url:""},{image:Buffer.from("invalid")},{thumbnail:marker},{avatarRemoved:true}]){
    const result=await checkPrimaryProfile(plan,async()=>({...fields,...change}));
    assert.ok(["name_only","profile_unavailable"].includes(result.state));
    assert.deepEqual(Object.keys(result),["state"]);
  }
});
test("profile dry-run distinguishes one private image from URL-only, missing custom and ambiguous results",withPillow,async()=>{
  const fields={name:marker,avatar_type:"custom",avatar_url:"https://invalid.example/"+marker,profile_id:marker};
  const block={type:"image",mimeType:"image/png",data:fixture("noisy").toString("base64")};
  const check=value=>checkPrimaryProfile(plan,async()=>value);
  for(const data of [{...fields,image:fixture("jpeg")},{...fields,image:block},
    {structuredContent:fields,content:[{type:"text",text:marker},block]}]){
    assert.deepEqual(await check(data),{state:"name_and_avatar_ready"});
  }
  for(const data of [fields,{...fields,image:fields.avatar_url},
    {structuredContent:fields,content:[{type:"image"}]},
    {structuredContent:fields,content:[block,block]},
    {structuredContent:{...fields,image:block},content:[block]},
    {structuredContent:fields,content:[{type:"resource_link",uri:fields.avatar_url}]},
    {...fields,image:{...block,data:"not an image"}}]){
    assert.deepEqual(await check(data),{state:"name_only"});
  }
});

async function inspect(input) {
  const result=convert(input);
  assert.equal(result.status,0);
  assert.equal(result.stderr.length,0);
  const text=result.stdout.toString("ascii"), png=Buffer.from(text,"base64");
  assert.ok(text.length<=10924 && text===png.toString("base64"));
  assert.ok(png.length<=8192);
  assert.ok(!png.includes(marker));
  const {width,height}=await safePng(png);
  assert.ok(width<=96 && height<=96);
  assert.equal(png[25],6); // 8-bit RGBA
  const tags=[];
  for(let pos=8;pos<png.length;pos+=12+png.readUInt32BE(pos))
    tags.push(png.toString("ascii",pos+4,pos+8));
  assert.deepEqual(tags,["IHDR","IDAT","IEND"]);
  return {width,height,png};
}

test("missing decoder reports a fixed unavailable result without exposing input",()=>{
  const result=python(["-I","-S",script],Buffer.from(marker));
  assert.equal(result.status,2);
  assert.equal(result.stderr.toString(),"avatar_unavailable\n");
  assert.equal(result.stdout.length,0);
});

test("profile PNG strips all metadata and preserves transparency with no hidden RGB",withPillow,async()=>{
  const src=fixture("normal");
  assert.ok(src.includes(marker));
  const {width,height,png}=await inspect(src);
  assert.deepEqual([width,height],[96,38]);
  const probe = python(["-c",`
import sys, io
from PIL import Image
pixel=Image.open(io.BytesIO(sys.stdin.buffer.read())).getpixel((0,0))
print(pixel[3])
`],png);
  assert.equal(probe.stdout.toString().trim(),"140");
  const hidden = python(["-c",`
from PIL import Image
import io,sys
out=io.BytesIO()
Image.new("RGBA",(2,2),(34,56,78,0)).save(out,"PNG")
sys.stdout.buffer.write(out.getvalue())
`]).stdout;
  const sanitized=(await inspect(hidden)).png;
  const clean = python(["-c",`
import sys,io
from PIL import Image
assert not any(Image.open(io.BytesIO(sys.stdin.buffer.read())).tobytes())
`],sanitized);
  assert.equal(clean.status,0);
});

test("profile thumbnails honor EXIF orientation then strip EXIF from static JPEG and WebP",withPillow,async()=>{
  for (const kind of ["jpeg","webp-lossy","webp-lossless"]) {
    const src=fixture(kind);
    assert.ok(src.includes(marker));
    const {width,height}=await inspect(src);
    assert.deepEqual([width,height],[38,96]);
  }
});

test("simple WebP canvases are checked before decoding, with and without lossless encoding",withPillow,async()=>{
  for(const kind of ["plain-vp8","plain-vp8l"]) {
    const raw=fixture(kind);
    assert.equal(raw.toString("ascii",12,16),kind.endsWith("l")?"VP8L":"VP8 ");
    const {width,height}=await inspect(raw);
    assert.deepEqual([width,height],[96,38]);
    if(kind.endsWith("l")) raw.writeUInt32LE(0x0fffffff,21);
    else raw.writeUInt16LE(0x3fff,26);
    rejected(raw);
  }
});

test("noisy avatar is deterministic and fits existing MCP limits even for RGBA noise",withPillow,async()=>{
  const src=fixture("noisy");
  const first=await inspect(src), second=await inspect(src);
  assert.ok(first.width>=40 && first.width<96 && first.width===first.height);
  assert.ok(first.png.equals(second.png));
});

test("avatar receiver rejects URLs, paths, scripts, unsupported formats and animated images",withPillow,()=>{
  for (const value of ["","https://example.invalid/"+marker,marker+".png","<svg/>"])
    rejected(Buffer.from(value));
  rejected(fixture("normal"),marker);
  for (const kind of ["gif","apng","animated-webp"]) rejected(fixture(kind));
});

test("oversized or corrupt avatar data fails without output",withPillow,()=>{
  rejected(Buffer.alloc(4*1024*1024+1));
  for (const kind of ["too-wide","too-many"]) rejected(fixture(kind));
  const normal=fixture("normal");
  rejected(Buffer.concat([normal, Buffer.from(marker)]));
  rejected(normal.subarray(0,-13));
  const corrupt=Buffer.from(normal);
  corrupt[corrupt.indexOf("IDAT")+5]^=1;
  rejected(corrupt);
  const zipText=Buffer.concat([Buffer.from("zTXtlabel\0\0"),deflateSync(Buffer.alloc(140*1024,65))]);
  const length=Buffer.alloc(4),crc=Buffer.alloc(4);
  length.writeUInt32BE(zipText.length-4);
  crc.writeUInt32BE(crc32(zipText));
  rejected(Buffer.concat([normal.subarray(0,33),length,zipText,crc,normal.subarray(33)]));
});
