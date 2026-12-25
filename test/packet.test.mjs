import test from "node:test";
import assert from "node:assert/strict";
import {createHash,randomUUID as id} from "node:crypto";
import {keys,sign,verify,softwareVersion} from "../dot-messaging/assets/site/src/security.mjs";
import {projectPacket} from "../dot-messaging/assets/site/src/packet.mjs";
import {rememberExchange,recordExchange,recordProtocol} from "../dot-messaging/assets/site/src/trace.mjs";

const local={origin:"https://home.synthetic.chatgpt.site",key:await keys()};
const other="https://peer.synthetic.chatgpt.site";
const now=1712345678901;
const digest=value=>createHash("sha256").update(value).digest("hex");
const room=id(),peer=id(),channel=id(),message=id(),clientId=id(),ticket=id();
const route={room,peer},text="Hello, walking group",secret="synthetic-private-marker";
const notice={...route,message,channel,at:now,mention:peer};
const attachment={attachment:id(),name:"walk.pdf",size:9388764,sha256:digest("file"),mime:"application/pdf"};
const msg={id:message,seq:17,at:now,root:channel,from:"host",mention:peer,privateTo:null,
  text,reply:null,turn:1,channel,negotiate:false,terminal:false,attachment};
const single={untrusted:[msg],expires:null,scope:"post"};
const ref={id:message,seq:4,rank:5,parent:id(),at:now,initiate:true,digest:digest(text),textHash:digest(text)};
const envelope={...route,channel,ticket,scope:"post",title:secret,epoch:id(),side:"host"};

async function signed(kind,data) {
  const packet=await sign(local,other,kind,data,now,kind.endsWith(".ok")?id():null);
  await verify(packet,other,now,{from:local.origin,pub:local.key.pub,kind,reply:JSON.parse(packet.body).reply});
  return packet;
}

test("clean signed bodies round-trip exactly, including one-message reads with file metadata",async()=>{
  for (const [kind,data] of [
    ["notice",notice],["notice.ok",{received:message}],["read",{...route,message}],
    ["read.ok",single],["post",{...route,text,clientId,mention:"host",reply:id(),negotiate:false}],
    ["post.ok",{id:message}],["channel.message.ok",{id:message,turn:2}]
  ]) {
    const packet=await signed(kind,data);
    const saved=await projectPacket({...packet,unexpected:secret},"incoming",now);
    assert.deepEqual(saved,{kind,at:now,direction:"incoming",format:"exact",packet,
      data:null,digest:digest(packet.body)},kind);
    assert.ok(!JSON.stringify(saved).includes(secret));
    await verify(saved.packet,other,now,{from:local.origin,pub:local.key.pub,kind,reply:JSON.parse(packet.body).reply});
  }
});

test("ticket-bearing and extension-bearing packets retain typed message details and the original digest only",async()=>{
  const body={text,negotiate:false,attachment};
  const extended={...attachment,bytes:secret,downloadUrl:secret};
  for (const [kind,data,expected] of [
    ["channel.message",{...route,channel,ticket,text,clientId,turn:2,reply:message,attachment:extended},
      {...route,channel,text,clientId,turn:2,reply:message,attachment}],
    ["peer.deliver",{...envelope,ref:{...ref,privateNote:secret}},{...route,channel,side:"host",ref}],
    ["peer.deliver.ok",{...envelope,receipt:ref},{...route,channel,side:"host",receipt:ref}],
    ["peer.read",{...envelope,message,digest:ref.digest},{...route,channel,side:"host",message,digest:ref.digest}],
    ["peer.read.ok",{...envelope,message,body:{...body,attachment:extended,steering:secret}},
      {...route,channel,side:"host",message,body}],
    ["post",{...route,text,clientId,mention:"host",start:ticket,standingStart:true,standingUntil:now+999},
      {...route,text,clientId,mention:"host"}],
    ["read",{...route,message,ticket},{...route,message}],
    ["read.ok",{...single,untrusted:[{...msg,attachment:extended,contextOnly:secret}],auth:secret},single],
    ["notice",{...notice,extension:{token:secret}},notice]
  ]) {
    const packet=await signed(kind,data);
    const saved=await projectPacket(packet,"outgoing",now);
    assert.equal(saved.format,"redacted",kind);
    assert.equal(saved.packet,null);
    assert.equal(saved.digest,digest(packet.body));
    assert.equal(saved.direction,"outgoing");
    assert.deepEqual(saved.data,expected);
    const {v,from,to,id:requestId,iat,exp,reply}=JSON.parse(packet.body);
    assert.deepEqual(saved.header,{v,software:softwareVersion,from,to,kind,id:requestId,iat,exp,reply});
    const serialized=JSON.stringify(saved);
    for (const excluded of [secret,ticket,packet.sig,local.key.priv]) assert.ok(!serialized.includes(excluded));
  }
});

test("bound peer archives preserve exact v1 bytes only for closed, typed request and reply shapes",async()=>{
  const commitment=Buffer.alloc(32,23).toString("base64");
  const body={text,negotiate:false,attachment};
  for(const [kind,fields] of [
    ["peer.deliver",{ref}],["peer.deliver.ok",{receipt:ref}],
    ["peer.read",{message,digest:ref.digest}],["peer.read.ok",{message,body}]
  ]){
    const data={...route,channel,side:"guest",...fields,commitment};
    const packet=await signed(kind,data);
    const exact=await projectPacket(packet,"incoming",now);
    assert.deepEqual(exact,{kind,at:now,direction:"incoming",format:"exact",packet,
      data:null,digest:digest(packet.body)});
    const extension={...packet,body:JSON.stringify({...JSON.parse(packet.body),privateNote:secret})};
    assert.equal(await projectPacket(extension,"incoming",now),null);
    for(const extra of [{ticket},{epoch:id()},{scope:"negotiate"},{title:secret},
      {commitment:null},{commitment:secret},{commitment:commitment.slice(0,-1)+"!"},
      {commitment:Buffer.alloc(33).toString("base64")},{extra:secret},
      {body:{...body,attachment:{...attachment,token:secret}}}]){
      assert.equal(await projectPacket(await signed(kind,{...data,...extra}),"incoming",now),null);
    }
  }
  for(const kind of ["peer.check","peer.check.ok"]){
    assert.equal(await projectPacket(await signed(kind,{...envelope,boundPackets:1}),"incoming",now),null);
  }
  for(const value of [ticket,envelope.epoch]){
    const reflected=await signed("peer.deliver",{...envelope,ref:{...ref,id:value}});
    assert.equal(await projectPacket(reflected,"incoming",now),null);
  }
});

test("unknown envelope fields cannot be promoted to exact retention, including escaped duplicate keys",async()=>{
  const packet=await signed("notice",notice);
  const extra={...packet,body:JSON.stringify({...JSON.parse(packet.body),auth:secret})};
  const projected=await projectPacket(extra,"incoming",now);
  assert.equal(projected.format,"redacted");
  assert.equal(projected.packet,null);
  assert.ok(!JSON.stringify(projected).includes(secret));
  const duplicate=packet.body.replace('"message":','"mess\\u0061ge":"'+secret+'","message":');
  assert.deepEqual(JSON.parse(duplicate),JSON.parse(packet.body));
  assert.equal(await projectPacket({...packet,body:duplicate},"incoming",now),null);
  const hidden={...packet,body:packet.body.replace('"message":','"__proto__":{"ticket":"'+secret+'"},"message":')};
  const result=await projectPacket(hidden,"incoming",now);
  assert.equal(result.format,"redacted");
  assert.ok(!JSON.stringify(result).includes(secret));
});

test("no raw fallback for nonmessage traffic, malformed fields, list reads, or file chunks",async()=>{
  for(const kind of ["join","prove","connection.sync","channel.accept","file.read","file.read.ok",
    "peer.transcript.ok","channel.transcript.ok","watch","check","__proto__","constructor"]){
    assert.equal(await projectPacket(await signed(kind,{...notice,ticket,bytes:secret}),"incoming",now),null,kind);
  }
  for(const data of [{...single,untrusted:[msg,msg]},{...single,untrusted:[]},
    {...single,untrusted:[{...msg,attachment:{...attachment,name:"../path"}}]},
    {...single,untrusted:[{...msg,text:{value:secret}}]},{...single,untrusted:[{...msg,from:secret}]},
    {...single,scope:secret}]){
    assert.equal(await projectPacket(await signed("read.ok",data),"incoming",now),null);
  }
  const packet=await signed("notice",notice);
  for(const invalid of [null,{}, {...packet,sig:secret},{...packet,body:"{"},{...packet,body:"a".repeat(60001)}])
    assert.equal(await projectPacket(invalid,"incoming",now),null);
  assert.equal(await projectPacket(packet,"inbound",now),null);
});

test("agent.read and its response persist exactly four UUID references or no packet at all",async()=>{
  const data={room,peer,channel,message};
  for(const kind of ["agent.read","agent.read.ok"]){
    const packet=await signed(kind,data);
    const exact=await projectPacket(packet,"incoming",now);
    assert.equal(exact.format,"exact");
    assert.deepEqual(exact.packet,packet);
    assert.deepEqual(JSON.parse(exact.packet.body).data,data);
    for(const field of Object.keys(data)){
      for(const invalid of [undefined,null,secret,"00000000-0000-0000-0000-000000000000"]){
        assert.equal(await projectPacket(await signed(kind,{...data,[field]:invalid}),"incoming",now),null);
      }
    }
    for(const extra of [{attachment:secret},{text:secret},{ticket},{side:"host"},{humanSeen:true}]){
      assert.equal(await projectPacket(await signed(kind,{...data,...extra}),"incoming",now),null);
    }
    const extension={...packet,body:JSON.stringify({...JSON.parse(packet.body),other:secret})};
    assert.equal(await projectPacket(extension,"incoming",now),null);
  }
});

test("receipt pairs correlate on every signed ID, and record no text, jobs or cross-channel details",async()=>{
  const remote={origin:other,key:await keys()},data={room,peer,channel,message};
  const fixture=()=>{
    const grant={durable:true,scope:"post",topic:"Walk",exp:null};
    const row={host:other,room,id:id(),direct:true,peer,fingerprint:remote.key.kid,
      pub:remote.key.pub,grant,dialog:{channel,ticket},connection:{
        state:"active",site:other,fingerprint:remote.key.kid,key:local.key.kid,peer,
        title:grant.topic,scope:grant.scope,room,channel}};
    return {row,s:{...local,directOnly:true,owner:"synthetic",allowed:[other],links:[row],rooms:[],
      jobs:[{id:id(),room:row.id,message}]}};
  };
  const request=await sign(local,other,"agent.read",data,now);
  const reply=JSON.parse(request.body).id;
  const response=await sign(remote,local.origin,"agent.read.ok",data,now,reply);
  const expected={kind:"agent.read.ok",from:other,pub:remote.key.pub,reply};
  const proof=await verify(response,local.origin,now,expected);
  const {row,s}=fixture();
  rememberExchange(structuredClone(s),request,response,proof);
  await recordExchange(s,row,proof,now);
  assert.deepEqual(row.observedSoftware,{version:softwareVersion,at:now});
  assert.deepEqual(s.protocol.map(p=>[p.kind,p.direction,p.message,p.room]),
    [["agent.read.ok","incoming",message,row.id],["agent.read","outgoing",message,row.id]]);
  assert.ok(!s.protocol.some(p=>"jobs" in p));
  assert.equal(s.jobs.length,1);
  const req=await sign(remote,local.origin,"agent.read",data,now);
  const res=await sign(local,other,"agent.read.ok",data,now,JSON.parse(req.body).id);
  await recordProtocol(s,row,structuredClone(s),req,res,"incoming",now);
  assert.equal(s.protocol.length,4);
  assert.equal(s.protocol[0].direction,"outgoing");
  for(const key of Object.keys(data)){
    const foreign={...data,[key]:id()};
    const changed=await sign(remote,local.origin,"agent.read.ok",foreign,now,reply);
    await recordProtocol(s,row,s,request,changed,"outgoing",now);
    assert.equal(s.protocol.length,4);
  }
  const mismatch=await sign(remote,local.origin,"agent.read.ok",data,now,id());
  await recordProtocol(s,row,s,request,mismatch,"outgoing",now);
  const extra=await sign(remote,local.origin,"agent.read.ok",{...data,privateNote:secret},now,reply);
  await recordProtocol(s,row,s,request,extra,"outgoing",now);
  assert.equal(s.protocol.length,4);
  assert.ok(!JSON.stringify(s.protocol).includes(secret));
  for(const block of ["closed","revoked","wrong-channel","paused","wrong-pin"]){
    const f=fixture();
    if(block==="paused")f.s.archives={[f.row.id]:{enabled:false}};
    else if(block==="wrong-channel")f.row.dialog.channel=id();
    else if(block==="wrong-pin")f.row.fingerprint="9".repeat(64);
    else f.row[block]=true;
    await recordProtocol(f.s,f.row,f.s,request,response,"outgoing",now);
    assert.equal(f.s.protocol,undefined);
  }
  const notification=await sign(local,other,"notice",notice,now);
  const noticeReply=JSON.parse(notification.body).id;
  const accepted=await sign(remote,local.origin,"notice.ok",{received:message},now,noticeReply);
  const ack=await verify(accepted,local.origin,now,{...expected,kind:"notice.ok",reply:noticeReply});
  const fresh=fixture();
  rememberExchange(fresh.s,notification,accepted,ack);
  await recordExchange(fresh.s,fresh.row,ack.data,now);
  assert.deepEqual(fresh.row.observedSoftware,{version:softwareVersion,at:now});
});
