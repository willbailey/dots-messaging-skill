import test from "node:test";
import assert from "node:assert/strict";
import {createHash,randomUUID as id} from "node:crypto";
import {keys,sign,verify} from "../dot-messaging/assets/site/src/security.mjs";
import {projectPacket} from "../dot-messaging/assets/site/src/packet.mjs";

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
    assert.deepEqual(saved.header,{v,from,to,kind,id:requestId,iat,exp,reply});
    const serialized=JSON.stringify(saved);
    for (const excluded of [secret,ticket,packet.sig,local.key.priv]) assert.ok(!serialized.includes(excluded));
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
