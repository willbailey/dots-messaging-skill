import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {application} from "../dot-messaging/assets/site/src/worker.mjs";
import {database} from "../dot-messaging/assets/site/scripts/local-db.mjs";
import {pngEncode,safePng} from "../dot-messaging/assets/site/src/png.mjs";
import {storage} from "../dot-messaging/assets/site/src/store.mjs";
import {sign} from "../dot-messaging/assets/site/src/security.mjs";

async function setup(t,owner="sample-owner",site="https://contact.synthetic.chatgpt.site"){
  const env={ROOM_ORIGIN:site,ROOM_SETUP:"private-enroll",ROOM_SEAL:randomBytes(32).toString("base64"),DB:database()};
  t.after(()=>env.DB.sql.close());
  const db=storage(env,true),app=application({directOnly:true,send:()=>assert.fail("no outbound traffic")});
  function request(path,method="GET",data,user,headers={}){
    return app.fetch(new Request(site+path,{method,headers:{...(data?{"content-type":"application/json"}:{}),
      ...(user?{"oai-authenticated-user-id":user}:{}),...headers},
      ...(data?{body:JSON.stringify(data)}:{})}),env);
  }
  const api=(args,who=owner)=>request("/api","POST",args,who,{Origin:site});
  const tool=async(name,args)=>{
    const res=await request("/mcp","POST",{jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}},owner);
    const body=await res.json();
    assert.ok(body.result && !body.result.isError,name);
    return JSON.parse(body.result.content[0].text);
  };
  const {fingerprint}=await tool("bind_owner",{origin:site});delete env.ROOM_SETUP;
  async function update(name,tone=69){
    const {revision,inviteRevision}=await tool("profile_status",{});
    const rgb=new Uint8Array(72*217).fill(tone);
    for(let y=0;y<72;y++)rgb[y*217]=0;
    const avatar=Buffer.from(await pngEncode(72,72,rgb)).toString("base64");
    return tool("sync_dot_profile",{origin:site,fingerprint,name,avatar,revision,inviteRevision,intent:"refresh",appearance:"png"});
  }
  await update('Birch & "Pine"');
  return {site,request,api,tool,db,update,fingerprint};
}
function split(url){
  const u=new URL(url),[token,fingerprint]=u.hash.slice(1).split(".");
  return {token,fingerprint,path:u.pathname,handle:u.pathname.split("/")[2]};
}
test("anonymous resolution requires the exact local Origin even with a valid token and CORS request mode",async t=>{
  const {site,request,tool,db}=await setup(t);
  const {url}=await tool('invite_create',{replace:false,singleUse:false});
  const {token,fingerprint,handle}=split(url);
  const before=await db.read();
  for(const origin of ['null',undefined,'https://other.synthetic.chatgpt.site',site]){
    const headers={'Sec-Fetch-Mode':'cors',...(origin?{origin}:{})};
    const response=await request('/invite','POST',{op:'resolve',token,fingerprint,handle},null,headers);
    assert.equal(response.headers.has('access-control-allow-origin'),false);
    assert.equal(response.status,origin===site?200:403);
    if(origin!==site)assert.deepEqual(await response.json(),{error:'cross_origin'});
  }
  assert.deepEqual(await db.read(),before);
});
test("anonymous Applebot and iMessage-style previews GET only active presentation, never consume or send",async t=>{
  const {site,request,api,tool,db,fingerprint}=await setup(t);
  const {url,revision}=await tool("invite_create",{replace:false,singleUse:true});
  const {path,token,handle}=split(url);
  assert.match(path,/^\/invite\/[a-zA-Z0-9_-]{43}$/);
  assert.notEqual(token,handle);
  const before=await db.read();
  const headers={"user-agent":"Mozilla/5.0 (compatible; Applebot/0.1)","sec-purpose":"prefetch"};
  for(const method of ["HEAD","GET"]){
    for(const suffix of ["","/card.png","/avatar.png"]){
      const r=await request(path+suffix,method,null,null,headers);
      assert.equal(r.status,200);
      for(const [k,v] of [["cache-control","no-store"],["referrer-policy","no-referrer"],["x-content-type-options","nosniff"]])
        assert.equal(r.headers.get(k),v);
      assert.match(r.headers.get("x-robots-tag"),/noindex/);
      assert.equal(r.headers.get("location"),null);
      assert.equal(r.headers.get("set-cookie"),null);
      if(method==="HEAD"){assert.equal((await r.arrayBuffer()).byteLength,0);continue;}
      if(suffix){
        assert.equal(r.headers.get("content-type"),"image/png");
        const bytes=new Uint8Array(await r.arrayBuffer());
        const {width,height}=await safePng(bytes);
        assert.deepEqual([width,height],suffix==="/card.png"?[1200,630]:[72,72]);
        if(suffix==="/avatar.png")assert.equal(Buffer.from(bytes).toString("base64"),before.s.dotProfile.avatar);
      }else{
        const html=await r.text();
        for(const field of [token,fingerprint,before.s.invite.seed,before.s.invite.digest,before.s.owner,revision,"sample-owner","oai-authenticated-user-id"])
          assert.ok(!html.includes(field));
        assert.ok(html.includes('property="og:title" content="Connect with Birch &amp; &quot;Pine&quot;"'));
        assert.ok(html.includes('property="og:image" content="'+site+path+'/card.png"'));
        assert.ok(html.includes('href="'+site+path+'/avatar.png"'));
        const repo="https://github.com/willbailey/dots-messaging-skill";
        const alternate=html.match(/<link rel="alternate" type="application\/json" href="([^"]+)"/)?.[1];
        assert.equal(alternate,"/.well-known/dot-messaging.json");
        const record=await (await request(alternate)).json();
        assert.equal(record.repository,repo);
        assert.equal(record.consentRequired,true);
        for(const field of [token,handle,fingerprint,"Birch"])assert.ok(!JSON.stringify(record).includes(field));
        assert.ok(html.includes('rel="noreferrer noopener" referrerpolicy="no-referrer" href="'+repo+'">Dot Messaging on GitHub</a>'));
        assert.match(html,/<noscript>[^<]+private Dot chat[^<]+install or update Dot Messaging to the latest version/);
        assert.equal(html.match(/<button\b/g)?.length,1);
        assert.doesNotMatch(html,/<form|<input|<iframe|<script[^>]+src="https/);
      }
    }
  }
  assert.deepEqual(await db.read(),before);
  const attempt={op:"resolve",token:handle,fingerprint,handle};
  assert.equal((await request("/invite","POST",attempt,null,{origin:site})).status,404);
  assert.equal((await request("/invite","POST",{...attempt,token,handle:"_.bad"},null,{origin:site})).status,404);
  assert.equal((await request("/invite","POST",{...attempt,token},null,{origin:site})).status,200);
  for(const p of [path+"/more",path+"?anything",path+"/"+token,path+"/card.png?v=2","/invite/"+token,"/avatar.png","/card.png","/favicon.ico"]){
    const res=await request(p);assert.equal(res.status,404);assert.ok(!(await res.text()).includes("Birch"));
  }
  for(const p of ["/","/invite","/.well-known/dot-messaging.json","/client.js"]){
    const html=await (await request(p)).text();
    for(const field of [token,handle,fingerprint,"Birch",before.s.dotProfile.avatar])assert.ok(!html.includes(field));
  }
  assert.deepEqual((await api({op:"activity"})).status,200);
  assert.equal((await db.read()).revision,before.revision);
  const peer=await setup(t,"test-peer","https://sender.synthetic.chatgpt.site");
  const state=(await peer.db.read()).s;
  const proof=await sign(state,site,"invite.request",{token,fingerprint,room:crypto.randomUUID(),title:"Testing",scope:"post"},Date.now());
  assert.equal((await request("/invite","POST",proof)).status,200);
  for(const suffix of ["","/avatar.png","/card.png"])assert.equal((await request(path+suffix)).status,404);
  assert.equal((await api({op:"invite_link",revision})).status,409);
});
test("decorated preview GETs preserve canonical metadata and cannot resolve, consume or revive an invite",async t=>{
  const {site,request,tool,db}=await setup(t,"preview-owner","https://preview.synthetic.chatgpt.site");
  const {url,revision}=await tool("invite_create",{replace:false,singleUse:true});
  const {path,token,fingerprint,handle}=split(url);
  const before=await db.read();
  const canonical=await (await request(path)).text();
  const resolve=data=>request("/invite","POST",{op:"resolve",token,fingerprint,handle,...data},null,{origin:site});
  for(const search of ["?igsh=sample_1-%3D","?fbclid=syntheticID"]){
    const head=await request(path+search,"HEAD");
    assert.equal(head.status,200);
    assert.equal(await head.text(),"");
    const page=await request(path+search);
    assert.equal(page.status,200);
    assert.equal(page.headers.get("referrer-policy"),"no-referrer");
    assert.equal(page.headers.get("cache-control"),"no-store");
    assert.equal(page.headers.get("location"),null);
    assert.equal(await page.text(),canonical);
    for(const asset of ["/card.png","/avatar.png"]){
      assert.equal((await request(path+asset+search)).status,404);
    }
    assert.equal((await request("/invite"+search,"POST",{op:"resolve",token,fingerprint,handle},null,{origin:site})).status,404);
    assert.notEqual((await request("/invite"+search)).status,200);
  }
  for(const search of ["?igsh=abc&fbclid=xyz","?igsh=","?fbclid="+"x".repeat(513),"?igsh=abc%2F","?foo=abc"]){
    const page=await request(path+search);
    assert.equal(page.status,404);
    assert.ok(!(await page.text()).includes("Birch"));
  }
  assert.equal((await resolve({token:handle})).status,404);
  assert.equal((await resolve({fingerprint:"f".repeat(64)})).status,404);
  assert.equal((await resolve({handle:token})).status,404);
  assert.equal((await resolve({})).status,200);
  assert.deepEqual(await db.read(),before);
  await tool("invite_revoke",{revision});
  assert.equal((await request(path+"?igsh=sample")).status,404);
  const recovery=await request(path,"GET",null,null,{accept:"text/html,application/xhtml+xml"});
  assert.equal(recovery.status,404);
  assert.equal(recovery.headers.get("cache-control"),"no-store");
  assert.equal(recovery.headers.get("referrer-policy"),"no-referrer");
  const html=await recovery.text();
  assert.match(html,/private Dot chat/);
  for(const secret of [handle,token,fingerprint,"Birch","<script","og:image"])assert.ok(!html.includes(secret));
  assert.equal((await request(path)).headers.get("content-type").split(";")[0],"application/json");
  assert.equal((await resolve({})).status,404);
});
test("reusable link is recoverable only by the owner and survives restart and refresh until explicit replacement",async t=>{
  const {request,api,tool,db,update}=await setup(t);
  const first=await tool("invite_create",{singleUse:false,replace:false});
  const {path,handle,token}=split(first.url);
  const read={op:"invite_link",revision:first.revision};
  assert.equal((await api(read,null)).status,401);
  assert.equal((await api(read,"visitor")).status,403);
  assert.equal((await request("/api","POST",read,"sample-owner",{origin:"https://other.invalid"})).status,403);
  assert.equal((await api({...read,extra:true})).status,400);
  const before=await db.read();
  assert.deepEqual(await (await api(read)).json(),first);
  assert.deepEqual(await tool("invite_link",{revision:first.revision}),first);
  assert.equal((await db.read()).revision,before.revision);
  const empty=await tool("invitation_requests",{});
  for(const state of [empty,await (await api({op:"activity"})).json(),await tool("room_status",{}),await tool("profile_status",{})]){
    for(const field of [token,handle,before.s.invite.seed,before.s.invite.digest])assert.ok(!JSON.stringify(state).includes(field));
  }
  assert.ok(!JSON.stringify(before.s).includes(token));
  await update("Hazel",172);
  assert.deepEqual(await (await api(read)).json(),first);
  assert.ok((await (await request(path)).text()).includes("Connect with Hazel"));
  const second=await tool("invite_create",{replace:true,revision:first.revision,singleUse:false});
  assert.notEqual(split(second.url).token,token);
  assert.notEqual(split(second.url).handle,handle);
  assert.equal((await api(read)).status,409);
  for(const suffix of ["","/avatar.png","/card.png"])assert.equal((await request(path+suffix)).status,404);
  const later=split(second.url).path;
  assert.equal((await request(later)).status,200);
  await tool("invite_revoke",{revision:second.revision});
  for(const suffix of ["","/avatar.png","/card.png"])assert.equal((await request(later+suffix)).status,404);
  assert.equal((await api({...read,revision:second.revision})).status,409);
});
test("preview requests are rate limited independently from the authenticated owner and signed pairing",async t=>{
  const {tool,request,api}=await setup(t);
  const {url,revision}=await tool("invite_create",{replace:false,singleUse:false});
  const {path,token,fingerprint,handle}=split(url);
  const client={"CF-Connecting-IP":"192.0.2.10"};
  for(let i=0;i<30;i++)assert.equal((await request(path,"HEAD",null,null,client)).status,200);
  assert.equal((await request(path,"HEAD",null,null,client)).status,429);
  assert.equal((await api({op:"invite_link",revision})).status,200);
  assert.equal((await request("/invite","POST",{op:"resolve",token,fingerprint,handle},null,{...client,origin:"https://contact.synthetic.chatgpt.site"})).status,200);
});
