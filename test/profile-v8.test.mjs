// The candidate runs with only plain ECMAScript and two authenticated Site
// callbacks. Node creates synthetic sources and checks results independently.
import test from "node:test";
import assert from "node:assert/strict";
import {runInNewContext} from "node:vm";
import {spawnSync} from "node:child_process";
import {randomBytes} from "node:crypto";
import {crc32, deflateSync, inflateSync, constants} from "node:zlib";
import profileV8 from "../dot-messaging/scripts/profile-v8.mjs";
import * as nodeInstaller from "../dot-messaging/scripts/sync-profile.mjs";
import {applyDisplay} from "../dot-messaging/scripts/private-profile.mjs";
import {pngParse,pngUnfilter} from "../dot-messaging/assets/site/src/png.mjs";
import {application} from "../dot-messaging/assets/site/src/worker.mjs";
import {database} from "../dot-messaging/assets/site/scripts/local-db.mjs";

const marker="private-synthetic-tag";
const info={name:"Birch",profile_id:marker,avatar_url:"https://example.invalid/"+marker};
const origin="https://docs.synthetic.chatgpt.site", fingerprint="a".repeat(64);
const plan={origin,fingerprint,context:"private-owner",actor:"primary-dot",approved:true,operation:"upgrade"};
const v8=runInNewContext("("+profileV8.toString()+")", {console:undefined}, {
  contextCodeGeneration:{strings:false,wasm:false}
});
const run=async(...args)=>structuredClone(await v8(...args));

function chunk(tag,data=Buffer.alloc(0)){
  const b=Buffer.alloc(12+data.length);
  b.writeUInt32BE(data.length);
  b.write(tag,4);
  data.copy(b,8);
  b.writeUInt32BE(crc32(b.subarray(4,-4)),b.length-4);
  return b;
}
const first=Buffer.from("89504e470d0a1a0a","hex");
const header=Buffer.from("00000200000002000806000000","hex");
function png(z,{ihdr=header,extra=[]}={}){
  return Buffer.concat([first,chunk("IHDR",ihdr),...extra,
    chunk("IDAT",z.subarray(0,17)),chunk("IDAT",z.subarray(17)),chunk("IEND")]);
}
function paeth(a,b,c){
  const d=Math.abs(b-c),e=Math.abs(a-c),f=Math.abs(a+b-c-c);
  return d<=e && d<=f?a:e<=f?b:c;
}
// Four quadrants, one fully transparent, one partially transparent.
// Use each filter on both sides of the horizontal boundary.
function rows(hidden=23){
  const colors=[[5,233,71,255],[hidden,39,99,0],[0,0,255,170],[129,87,61,255]];
  const stride=1+512*4, raw=Buffer.alloc(512*stride);
  let above=Buffer.alloc(stride-1);
  for(let y=0;y<512;y++){
    const line=Buffer.alloc(2048), base=y<256?0:2, filter=y%5;
    line.fill(Buffer.from(colors[base]),0,1024);
    line.fill(Buffer.from(colors[base+1]),1024);
    raw[y*stride]=filter;
    for(let i=0;i<line.length;i++){
      const a=line[i-4]??0,b=above[i],c=above[i-4]??0;
      raw[y*stride+1+i]=line[i]-[0,a,b,(a+b)>>1,paeth(a,b,c)][filter];
    }
    above=line;
  }
  return raw;
}
const raw=rows(), compressed=deflateSync(raw);
const block=bytes=>({type:"image",mimeType:"image/png",data:bytes.toString("base64")});
const good=block(png(compressed));
const profile=(image=good,fields=info)=>({structuredContent:fields,content:[{type:"text",text:marker},image]});

function fixture(reply=profile(),overrides={}){
  const status={origin,fingerprint,revision:"none",inviteRevision:"none",active:false,
    configured:false,mode:"unset",hasAvatar:false,...overrides};
  const calls=[],writes=[];
  const self=async options=>{
    calls.push("lookup");
    assert.deepEqual(structuredClone(options),{include_image:true});
    return reply;
  };
  const site={
    profile_status:async()=>{calls.push("status");return {...status};},
    sync_dot_profile:async payload=>{
      calls.push("sync");writes.push(structuredClone(payload));
      Object.assign(status,{configured:true,mode:"primary",revision:"next",hasAvatar:true});
      return {saved:true,changed:true,revision:status.revision,hasAvatar:true};
    }
  };
  return {site,self,calls,writes,status,apply:opts=>run({...plan,...opts},self,site)};
}
function checkOutput(payload){
  const {avatar,...other}=payload;
  assert.deepEqual(other,{origin,fingerprint,revision:"none",inviteRevision:"none",
    intent:"setup",name:"Birch",appearance:"png"});
  const png=Buffer.from(avatar,"base64");
  assert.ok(png.length<=8192 && png.toString("base64")===avatar);
  const envelope=JSON.stringify({jsonrpc:"2.0",method:"tools/call",id:1,
    params:{name:"sync_dot_profile",arguments:payload}});
  assert.ok(Buffer.byteLength(envelope)<=12288);
  assert.ok(!png.includes(marker) && !envelope.includes(marker) && !envelope.includes("https://example.invalid"));
  const {width,height,channels,data}=pngParse(png);
  assert.deepEqual([width,height,channels],[48,48,3]);
  const chunks=[];
  for(let p=8;p<png.length;p+=12+png.readUInt32BE(p))chunks.push(png.toString("ascii",p+4,p+8));
  assert.deepEqual(chunks,["IHDR","IDAT","IEND"]);
  const scan=inflateSync(data,{maxOutputLength:48*145});
  assert.equal(scan.length,48*145);
  let prev=Buffer.alloc(145);
  for(let y=0;y<48;y++){
    const row=scan.subarray(145*y,145*(y+1));
    pngUnfilter(row,prev,3);
    for(let x=0;x<48;x++){
      const expected=y<24?(x<24?[5,233,71]:[255,255,255]):(x<24?[85,85,255]:[129,87,61]);
      assert.deepEqual([...row.subarray(1+3*x,4+3*x)],expected);
    }
    prev=row;
  }
}

test("private V8 handles stored, fixed and dynamic PNG, all filters, split chunks and hidden RGB",async()=>{
  let previous;
  for(const [kind,z] of [[0,deflateSync(raw,{level:0})],[1,deflateSync(raw,{strategy:constants.Z_FIXED})],
    [2,compressed],[2,deflateSync(rows(207))]]){
    assert.equal((z[2]>>>1)&3,kind);
    const image=block(png(z,{extra:[chunk("tEXt",Buffer.from("Comment\0"+marker))]}));
    const f=fixture(profile(image));
    assert.deepEqual(await f.apply(),{state:"synced",changed:true,hasAvatar:true});
    assert.deepEqual(f.calls,["status","lookup","sync","status"]);
    assert.equal(f.writes.length,1);
    checkOutput(f.writes[0]);
    const {avatar}=f.writes[0];
    assert.ok(avatar!==image.data && (!previous || avatar===previous));
    previous=avatar;
  }
});

test("a private readiness check returns a fixed verdict and never calls the Site",async()=>{
  const f=fixture();
  assert.deepEqual(await f.apply({operation:"check"}),{state:"name_and_avatar_ready"});
  assert.deepEqual(f.calls,["lookup"]);
  const failing=async()=>{throw Error(marker)};
  assert.deepEqual(await run(plan,failing,f.site),{state:"profile_unavailable"});
  assert.equal(f.writes.length,0);
});

test("V8 binding enforces private context, owner approval, exact target and opt-outs",async()=>{
  for(const change of [{actor:"delegate"},{context:"room.message"},{operation:"preview"},
    {operation:"refresh"},{approved:false},{approved:"true"}]){
    const f=fixture();
    const result=await f.apply(change);
    assert.ok(["wrong_context","approval_needed"].includes(result.state));
    assert.deepEqual(f.calls,[]);
  }
  for(const prefs of [{origin:"https://else.synthetic.chatgpt.site"},{fingerprint:"b".repeat(64)},
    {mode:"manual"},{mode:"paused"}]){
    const f=fixture(profile(),prefs);
    assert.ok(["check_site","keep_manual","paused"].includes((await f.apply()).state));
    assert.deepEqual(f.calls,["status"]);
  }
  const f=fixture(profile(),{mode:"manual",revision:"legacy",configured:true});
  assert.equal((await f.apply({operation:"refresh",replaceApproved:true})).state,"synced");
  assert.equal(f.writes[0].intent,"refresh");
  assert.equal(f.writes[0].revision,"legacy");
});

const textBlock=value=>({type:"text",text:JSON.stringify(value)});
const typedReply=image=>({content:[textBlock(info),image]});

const nodeRun=(p,self,site)=>applyDisplay(nodeInstaller,p,self,site);
const pillow=spawnSync("python3",["-I","-c","import PIL"]).status===0;
for(const [runtime,runAdapter] of [["V8",run],["Node",nodeRun]]){
  test(runtime+" accepts the primary tool's private JSON and PNG in either order",
    {skip:runtime==="Node" && !pillow ? "Pillow is absent" : false},async()=>{
    for(const reverse of [false,true]){
      const reply=typedReply(good);
      if(reverse)reply.content.reverse();
      const f=fixture(reply);
      const outcome=await runAdapter({...plan,operation:"install"},f.self,f.site);
      assert.deepEqual(outcome,{state:"synced",changed:true,hasAvatar:true});
      assert.deepEqual(f.calls,["status","lookup","sync","status"]);
      assert.equal(f.writes.length,1);
      const data=JSON.stringify(f.writes[0]);
      assert.ok(!data.includes(marker) && !data.includes("example.invalid") && !data.includes(good.data));
      assert.equal(f.writes[0].name,info.name);
      assert.equal(f.writes[0].appearance,"png");
      assert.ok(Buffer.from(f.writes[0].avatar,"base64").length<=8192);
    }
  });
}

test("ambiguous or missing primary fields stop both private helpers before writing",async()=>{
  const typed=textBlock(info), block=text=>({type:"text",text});
  const wrongText=[
    '{"name":"Birch","name":"Maple"}',
    '{"name":"Birch","\\u006eame":"Maple"}',
    '{"name":"Birch","avatar":"data:image/png;base64,AAAA"}',
    '{"name":"Birch","image":{} }', '{"name":"Birch","isError":true}',
    '{"name":"Birch","error":"invalid"}', '{"name":"Birch","ok":false}',
    '{"name":"https://example.invalid"}', '{"name":"Birch"} trailing',
    'Dot name Birch', '"Birch"', '[{"name":"Birch"}]', '{}', 'null',
    ' '.repeat(16384)+'{"name":"Birch"}'
  ];
  for(const reply of [
    ...wrongText.map(t=>({content:[block(t),good]})),
    {structuredContent:info,content:[typed,good]},
    {name:info.name,content:[typed,good]},
    {structuredContent:{...info,avatar:info.avatar_url},content:[good]},
    {name:info.name,images:[good],content:[good]},
    {content:[textBlock({...info,avatarRemoved:true}),good]},
    {isError:true,content:[typed,good]},
    {content:[typed,typed,good]},
    {content:[typed,good,good]},
    {content:[typed,{...good,mimeType:"image/jpeg"}]},
    {content:[typed,{...good,data:info.avatar_url}]},
    {content:[typed,{type:"resource_link",uri:info.avatar_url}]},
    {content:[typed]}, {name:info.name,avatar_url:info.avatar_url}
  ]){
    for(const runAdapter of [run,nodeRun]){
      const f=fixture(reply);
      const outcome=await runAdapter(plan,f.self,f.site);
      assert.ok(["profile_unavailable","avatar_required"].includes(outcome.state));
      assert.deepEqual(Object.keys(outcome),["state"]);
      assert.equal(f.writes.length,0);
      assert.equal(f.status.mode,"unset");
    }
  }
});

test("V8 does not guess a profile from prose, URLs, ambiguous images or invalid base64",async()=>{
  for(const result of [
    {isError:true,...profile()},{content:[{type:"text",text:"My name is Birch"},good]},
    profile(good,{name:"<script>"}),profile(good,{name:"A".repeat(49)}),
    {structuredContent:info,content:[good,good]},profile(good,{...info,image:good}),
    {structuredContent:info,content:[{type:"resource_link",uri:info.avatar_url}]},
    profile({...good,mimeType:"image/jpeg"}),profile({...good,data:info.avatar_url}),
    profile({...good,data:good.data+"\n"}),profile({...good,data:"A".repeat(1_500_000)})
  ]){
    const f=fixture(result);
    const resultState=await f.apply();
    assert.ok(["avatar_required","profile_unavailable"].includes(resultState.state));
    assert.deepEqual(Object.keys(resultState),["state"]);
    assert.equal(f.writes.length,0);
  }
});

test("V8 rejects bad PNG structure, dimensions, interlace, animation and CRC before write",async()=>{
  const mutate=(buf,pos,val)=>{const copy=Buffer.from(buf);copy[pos]=val;return copy;};
  const source=png(compressed);
  for(const bad of [
    mutate(source,0,0),source.subarray(0,-1),Buffer.concat([source,Buffer.of(0)]),
    mutate(source,31,source[31]^1),mutate(source,43,source[43]^1),
    png(compressed,{extra:[chunk("IHDR",header)]}),
    png(compressed,{extra:[chunk("acTL",Buffer.alloc(8))]}),
    png(compressed,{extra:[chunk("IDAT"),chunk("tEXt",Buffer.from("one\0two"))]}),
    ...[[0,255],[3,1],[7,1],[8,16],[9,2],[10,1],[11,1],[12,1]].map(([i,v])=>
      png(compressed,{ihdr:mutate(header,i,v)}))
  ]){
    const f=fixture(profile(block(bad)));
    assert.ok(["avatar_required","profile_unavailable"].includes((await f.apply()).state));
    assert.equal(f.writes.length,0);
  }
});

test("V8 rejects DEFLATE corruption even with valid PNG CRCs and exact-looking headers",async()=>{
  const wrongChecksum=Buffer.from(compressed);
  wrongChecksum[wrongChecksum.length-1]^=1;
  const invalidFilter=Buffer.from(raw);
  invalidFilter[2049*511]=5;
  const badLength=deflateSync(raw,{level:0});
  badLength[5]^=1;
  const reserved=Buffer.from(compressed);
  reserved[2]|=6;
  for(const z of [
    wrongChecksum,badLength,reserved,compressed.subarray(0,-1),
    Buffer.concat([compressed,compressed]),
    Buffer.concat([compressed.subarray(0,-4),Buffer.of(0),compressed.subarray(-4)]),
    deflateSync(invalidFilter),deflateSync(raw.subarray(1)),deflateSync(Buffer.alloc(raw.length+1))
  ]){
    const f=fixture(profile(block(png(z))));
    assert.ok(["avatar_required","profile_unavailable"].includes((await f.apply()).state));
    assert.equal(f.writes.length,0);
  }
});

test("uncertain writes and a changed invitation require reconciliation, never a blind retry",async()=>{
  for(const failure of ["exception","invite","revision"]){
    const f=fixture();
    const save=f.site.sync_dot_profile;
    f.site.sync_dot_profile=async data=>{
      const result=await save(data);
      if(failure==="exception")throw Error(marker);
      if(failure==="invite")f.status.inviteRevision="replacement";
      else f.status.revision="replacement";
      return result;
    };
    assert.deepEqual(await f.apply(),{state:"check_status"});
    assert.equal(f.writes.length,1);
  }
});

test("private V8 sends only its thumbnail through a real local owner MCP round trip",async t=>{
  const app=application({directOnly:true,send:()=>assert.fail("unexpected peer request")});
  const env={DB:database(),ROOM_ORIGIN:origin,ROOM_SETUP:"private-enroll",
    ROOM_SEAL:randomBytes(32).toString("base64")};
  t.after(()=>env.DB.sql.close());
  const call=async(name,args={})=>{
    const response=await app.fetch(new Request(origin+"/mcp",{method:"POST",
      headers:{"Content-Type":"application/json",origin,"oai-authenticated-user-id":"synthetic"},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})}),env);
    const {result}=await response.json();
    assert.ok(result && !result.isError);
    return result;
  };
  const read=async name=>JSON.parse((await call(name)).content[0].text);
  const {fingerprint}=JSON.parse((await call("bind_owner",{origin})).content[0].text);
  delete env.ROOM_SETUP;
  // Add deterministic noise to successive rows to exercise multi-block DEFLATE
  // with a synthetic PNG close to the size seen in a real callback.
  const mixed=Buffer.from(raw);
  let seed=372;
  for(let y=0;y<512;y++)for(let j=1;j<=166;j++){
    seed=(Math.imul(1664525,seed)+1013904223)>>>0;
    mixed[2049*y+j]=seed>>>24;
  }
  const source=png(deflateSync(mixed));
  assert.ok(source.length>85_000 && source.length<105_000);
  const before=await read("profile_status");
  const site={profile_status:()=>call("profile_status"),sync_dot_profile:args=>call("sync_dot_profile",args)};
  assert.deepEqual(await run({...plan,fingerprint,operation:"install"},async()=>typedReply(block(source)),site),
    {state:"synced",changed:true,hasAvatar:true});
  const after=await read("profile_status");
  assert.ok(after.mode==="primary" && after.hasAvatar && after.configured && !after.active);
  assert.equal(after.fingerprint,fingerprint);
  assert.equal(after.inviteRevision,before.inviteRevision);
});
