// Synthetic D1 storage exercises. Wire/MCP and DOM entry points have separate tests.
import test from "node:test";
import assert from "node:assert/strict";
import {createCipheriv,createHash,randomBytes,randomUUID as uuid} from "node:crypto";
import {readFileSync} from "node:fs";
import {database,migrateHistory} from "../dot-messaging/assets/site/scripts/local-db.mjs";
import {storage} from "../dot-messaging/assets/site/src/store.mjs";
import {saveHistory,stageProtocol} from "../dot-messaging/assets/site/src/history.mjs";

const owner="synthetic-archive-owner", now=1782000000000;
const hash=text=>createHash("sha256").update(text).digest("hex");
const peerSite="https://birch.synthetic.chatgpt.site", fingerprint="1".repeat(64);
const attachment={attachment:uuid(),name:"Orchard map.pdf",mime:"application/pdf",size:28,sha256:hash("fixture-file")};
const ids=page=>page.items.map(x=>x.message);

test("provider capacity failure preserves the old queue and reports no successful write until retry", async t=>{
  const {DB,write,history,limit}=await fixture(t);
  await limit(1);
  const first={id:uuid()}, next={id:uuid()};
  await write(first);
  const batch=DB.batch;
  DB.batch=async()=>{throw new Error("D1_ERROR: database or disk is full: SQLITE_FULL");};
  await assert.rejects(write(next),e=>e.status===507 && e.message==="storage_full");
  assert.deepEqual(ids(await history()),[first.id]);
  DB.batch=batch;
  await write(next);
  await write(next);
  assert.deepEqual(ids(await history()),[next.id]);
});

async function fixture(t,legacy=false) {
  const DB=database({legacy});
  t.after(()=>DB.sql.close());
  const env={DB,ROOM_ORIGIN:"https://alder.synthetic.chatgpt.site",ROOM_SETUP:"private-enroll",
    ROOM_SEAL:randomBytes(32).toString("base64")};
  const db=storage(env,true), room=uuid(), other=uuid();
  await db.setup(owner,now);
  await db.change(s=>{
    s.rooms=[room,other].map(id=>({id,members:[],messages:[],closed:true,
      direct:{site:peerSite,fingerprint}}));
    // Existing records have no capacity field. Both topics use the same peer.
    s.archives={[room]:{enabled:true},[other]:{enabled:true}};
  },now);
  const preview=(capacity,id=room)=>db.historyAction("history_limit",{room:id,capacity},owner,now);
  const apply=(plan,confirmEviction=plan.evict>0,overrides={})=>db.historyAction("set_history_limit",
    {room,capacity:plan.proposed,revision:plan.revision,confirmEviction,...overrides},owner,now);
  const limit=async capacity=>apply(await preview(capacity));
  const history=(args={})=>db.historyAction("conversation_history",{room,...args},owner,now);
  const put=(s,{id,topic=room,text="Synthetic dispatch",direction="outgoing",at=now,file,ref})=>{
    const row=s.rooms.find(r=>r.id===topic);
    saveHistory(s,row,{id,text,at,...(file?{attachment:file}:{})},direction);
    if (ref) {
      const detail={kind:"read.ok",direction,at:now,format:"redacted",data:{text},digest:hash(text),packet:null};
      if (stageProtocol(s,topic,id,ref,detail)) {
        s.archives[topic].hasProtocol=true;
        (s.protocol??=[]).push({room:topic,message:id,ref,kind:detail.kind,direction,at:now});
      }
    }
  };
  const write=(...rows)=>db.change(s=>{for(const row of rows)put(s,row)},now);
  return {DB,db,env,room,other,preview,apply,limit,history,put,write};
}

// Seed a prior 0.7 archive using the original encryption format and one SQL
// transaction. Every row can be read by the real Worker after the upgrade.
function oldArchive({env,room,DB}) {
  DB.sql.exec(readFileSync("dot-messaging/assets/site/drizzle/0001_owner_history.sql","utf8"));
  const bucket=hash(JSON.stringify(["owner-history-v1",env.ROOM_ORIGIN,owner,room]));
  const insert=DB.sql.prepare("INSERT INTO owner_history(bucket,entry,sealed) VALUES(?,?,?)");
  const key=Buffer.from(env.ROOM_SEAL,"base64"), messages=[];
  DB.sql.exec("BEGIN");
  for(let n=0;n<10000;n++){
    const message=uuid(), entry=hash(bucket+"|"+message), iv=randomBytes(12);
    messages.push(message);
    const cipher=createCipheriv("aes-256-gcm",key,iv);
    cipher.setAAD(Buffer.from("local-history/1|"+bucket+"|"+entry));
    const item={room,message,direction:n%2?"incoming":"outgoing",at:now-10000+n,
      channel:null,peerSite,fingerprint,text:"Historic synthetic message "+n};
    const encrypted=Buffer.concat([cipher.update(JSON.stringify(item),"utf8"),cipher.final(),cipher.getAuthTag()]);
    insert.run(bucket,entry,iv.toString("base64")+"."+encrypted.toString("base64"));
  }
  DB.sql.exec("COMMIT");
  return messages;
}

test("a migrated full 0.7 archive accepts new encrypted messages beyond 10,000 without expiring the first ones",async t=>{
  const f=await fixture(t,true), {DB,env,room,db,history,write,preview,apply}=f;
  const old=oldArchive(f);
  const sealed=()=>DB.sql.prepare("SELECT sealed FROM owner_history ORDER BY seq LIMIT 1").get().sealed;
  const first=sealed();
  migrateHistory(DB.sql);
  migrateHistory(DB.sql);
  const before=await history({limit:1});
  assert.equal(before.capacity,null);
  assert.equal(before.count,10000);
  assert.equal(before.full,false);
  const a=uuid(),b=uuid();
  await write({id:a,direction:"outgoing"},{id:b,direction:"incoming"});
  const farFuture=now+10*365*86400000;
  await db.change(()=>{},farFuture);
  const restarted=storage(env,true);
  const page=await restarted.historyAction("conversation_history",{room,limit:3},owner,farFuture);
  assert.equal(page.count,10002);
  assert.equal(page.capacity,null);
  assert.equal(page.full,false);
  assert.deepEqual(ids(page),[b,a,old.at(-1)]);
  assert.equal(sealed(),first);
  assert.equal((await restarted.historyItem(room,old[0])).text,"Historic synthetic message 0");
  const plan=await preview(10000);
  assert.equal(plan.evict,2);
  await apply(plan);
  for(const message of old.slice(0,2))assert.equal(await db.historyItem(room,message),null);
  assert.equal((await db.historyItem(room,old[2])).text,"Historic synthetic message 2");
  const c=uuid();
  await write({id:c});
  assert.equal(await db.historyItem(room,old[2]),null);
  assert.equal((await history()).count,10000);
  assert.deepEqual(ids(await history({limit:3})),[c,b,a]);
});

test("FIFO follows local save order across directions, fences retries and leaves other topics and kept originals alone",async t=>{
  const {db,env,room,other,write,history,limit}=await fixture(t);
  const [a,b,c,d,e,pa,pb,pc,po]=Array.from({length:9},()=>uuid());
  await limit(2);
  const retained={room,message:a,attachment:attachment.attachment,name:attachment.name,size:attachment.size,sha256:attachment.sha256};
  await db.change(s=>{s.keptFiles=[retained]},now);
  await write({id:a,at:now,text:"Archive canary one",file:attachment,ref:pa},
    {id:b,direction:"incoming",at:now-2000,ref:pb},
    {id:a,topic:other,text:"Different topic",ref:po});
  await write({id:a,text:"Duplicate"}); // No refresh of the oldest position.
  assert.deepEqual(ids(await history()),[b,a]);
  assert.equal((await db.historyItem(room,a)).text,"Archive canary one");
  await write({id:c,at:now-5000,ref:pc});
  assert.deepEqual(ids(await history()),[c,b]);
  assert.equal(await db.historyItem(room,a),null);
  assert.equal(await db.protocolItem(room,pa,owner),null);
  assert.ok(await db.protocolItem(room,pb,owner));
  assert.equal((await db.protocolPage(room,null,owner)).items.length,2);
  assert.equal((await db.historyItem(other,a)).text,"Different topic");
  assert.ok(await db.protocolItem(other,po,owner));
  assert.equal((await history({room:other})).capacity,null);
  const replayRef=uuid();
  await write({id:a,text:"Late duplicate",ref:replayRef});
  assert.equal(await db.protocolItem(room,replayRef,owner),null);
  assert.deepEqual(ids(await history()),[c,b]);
  await write({id:d,direction:"incoming"},{id:e,direction:"incoming"});
  const rebooted=storage(env,true);
  const last=await rebooted.historyAction("conversation_history",{room},owner,now);
  assert.equal(last.capacity,2);
  assert.deepEqual(ids(last),[e,d]);
  assert.deepEqual(last.items.map(m=>m.direction),["incoming","incoming"]);
  assert.equal((await db.protocolPage(room,null,owner)).items.length,0);
  assert.deepEqual((await rebooted.read()).s.keptFiles,[retained]);
  await limit(null);
  await write({id:uuid()},{id:uuid()});
  assert.equal((await history()).count,4);
  assert.equal((await history()).capacity,null);
  assert.equal(await db.historyItem(room,a),null);
});

test("owner-only limit previews bind the topic, chosen limit and exact set of messages at risk",async t=>{
  const {db,room,other,preview,apply,history,limit,write}=await fixture(t);
  const [a,b,c,d]=Array.from({length:4},()=>uuid());
  await limit(3);
  await write({id:a},{id:b},{id:c});
  const plan=await preview(1);
  assert.equal(plan.count,3);
  assert.equal(plan.evict,2);
  assert.equal(plan.capacity,3);
  assert.equal(plan.proposed,1);
  assert.ok(plan.revision);
  for(const value of [0,-1,1.1,100001,"2",false,undefined])
    await assert.rejects(preview(value));
  for(const who of [null,undefined,"another-synthetic-owner"]){
    await assert.rejects(db.historyAction("conversation_history",{room,query:"synthetic"},who,now));
    await assert.rejects(db.historyAction("history_limit",{room,capacity:1},who,now));
    await assert.rejects(db.historyAction("set_history_limit",
      {room,capacity:1,revision:plan.revision,confirmEviction:true},who,now));
  }
  await assert.rejects(apply(plan,false));
  await assert.rejects(apply(plan,true,{room:other}));
  await assert.rejects(apply(plan,true,{capacity:2}));
  await assert.rejects(apply(plan,true,{revision:"stale"}));
  assert.deepEqual(ids(await history()),[c,b,a]);
  await write({id:d}); // Same count, different oldest entry.
  await assert.rejects(apply(plan));
  assert.deepEqual(ids(await history()),[d,c,b]);
  const changed=await apply(await preview(1));
  assert.equal(changed.capacity,1);
  assert.equal(changed.count,1);
  assert.equal(changed.evicted,2);
  assert.deepEqual(ids(await history()),[d]);
  assert.equal((await history({room:other})).capacity,null);
});

test("optimistic retries at capacity trim once and roll back linked packets and message changes atomically",async t=>{
  const {db,DB,room,env,put,write,history,limit}=await fixture(t);
  const [a,b,c,pa,pb,pc]=Array.from({length:6},()=>uuid());
  await limit(2);
  await write({id:a,ref:pa});
  let first=true;
  const rival=storage({...env,DB:{...DB,async batch(statements){
    if(first){
      first=false;
      await write({id:b,ref:pb});
    }
    return DB.batch(statements);
  }}},true);
  await rival.change(s=>put(s,{id:c,ref:pc}),now);
  assert.equal(first,false);
  assert.deepEqual(ids(await history()),[c,b]);
  assert.equal(await db.protocolItem(room,pa,owner),null);
  assert.deepEqual((await db.protocolPage(room,null,owner)).items.map(p=>p.ref),[pc,pb]);
  DB.sql.exec("CREATE TEMP TRIGGER fail_commit BEFORE UPDATE ON room_state BEGIN SELECT RAISE(ABORT,'test rollback'); END");
  await assert.rejects(write({id:uuid(),ref:uuid()}),/test rollback/);
  DB.sql.exec("DROP TRIGGER fail_commit");
  assert.deepEqual(ids(await history()),[c,b]);
  assert.deepEqual((await db.protocolPage(room,null,owner)).items.map(p=>p.ref),[pc,pb]);
  const dup=uuid();
  await Promise.all([write({id:dup}),write({id:dup}),write({id:dup})]);
  assert.deepEqual(ids(await history()),[dup,c]);
  assert.equal(await db.protocolItem(room,pb,owner),null);
  assert.ok(await db.protocolItem(room,pc,owner));
});

test("encrypted literal search and cursor pagination continue across sparse pages and concurrent appends",async t=>{
  const {DB,write,other,history}=await fixture(t);
  const rows=Array.from({length:257},(_,i)=>({id:uuid(),text:"Saved dispatch "+i,
    direction:i%2?"outgoing":"incoming"}));
  const matches=[0,2,201,202,256];
  for (const i of matches)rows[i].text="Rain [A-Z]*_% "+i;
  rows[14].file=attachment;
  for(let start=0;start<rows.length;start+=30)await write(...rows.slice(start,start+30));
  await write({id:uuid(),topic:other,text:rows[0].text,file:attachment});
  const queryAll=async query=>{
    let before;
    const found=[];
    do{
      const page=await history({limit:2,query,before});
      assert.ok(page.items.length<=2);
      assert.equal(page.count,rows.length);
      found.push(...ids(page));
      if(page.next!==null)assert.ok(Number.isSafeInteger(page.next) && page.next>0 &&
        (before===undefined || page.next<before));
      before=page.next;
    }while(before!==null);
    return found;
  };
  assert.deepEqual(await queryAll("rAiN [a-z]*_%"),matches.toReversed().map(i=>rows[i].id));
  assert.deepEqual(await queryAll("ORCHARD MAP"),[rows[14].id]);
  assert.deepEqual(await queryAll("no synthetic match"),[]);
  const head=await history({limit:7});
  await write({id:uuid()});
  const next=await history({limit:40,before:head.next});
  assert.deepEqual([...ids(head),...ids(next)],rows.toReversed().slice(0,47).map(r=>r.id));
  const disk=JSON.stringify(DB.sql.prepare("SELECT * FROM owner_history").all());
  for (const secret of ["Rain [A-Z]*_%","Saved dispatch","Orchard map.pdf",rows[0].id,other])
    assert.equal(disk.includes(secret),false);
});

test("confirmed trim and clear while paused erase packet bodies, retain separate originals and never resurrect retries",async t=>{
  const {db,room,other,history,write,preview,apply}=await fixture(t);
  const [a,b,c,pa,pb,pc,po]=Array.from({length:7},()=>uuid());
  const original={room,message:a,...attachment};
  await write({id:a,ref:pa,file:attachment},{id:b,direction:"incoming",ref:pb},
    {id:c,ref:pc},{id:b,topic:other,ref:po});
  await db.change(s=>{s.keptFiles=[original]},now);
  const enable=allow=>db.historyAction("set_history",{room,allow},owner,now);
  await enable(false);
  const plan=await preview(1);
  assert.equal(plan.enabled,false);
  assert.equal(plan.evict,2);
  assert.equal((await apply(plan)).enabled,false);
  assert.deepEqual(ids(await history()),[c]);
  for(const ref of [pa,pb])assert.equal(await db.protocolItem(room,ref,owner),null);
  assert.ok(await db.protocolItem(room,pc,owner));
  assert.ok(await db.protocolItem(other,po,owner));
  await db.historyAction("delete_history",{room},owner,now);
  assert.equal((await history()).capacity,1);
  assert.equal((await history()).enabled,false);
  await enable(true);
  await write(...[a,b,c].map(id=>({id,ref:uuid()})));
  assert.equal((await history()).count,0);
  assert.deepEqual(await db.protocolPage(room,null,owner),{items:[],next:null});
  assert.ok(await db.protocolItem(other,po,owner));
  assert.deepEqual((await db.read()).s.keptFiles,[original]);
});

test("a limit preview cannot trim a message committed by a writer inside its optimistic transaction",async t=>{
  const {DB,env,room,preview,limit,history,write}=await fixture(t);
  await limit(2);
  const [a,b,c]=Array.from({length:3},()=>uuid());
  await write({id:a},{id:b});
  const plan=await preview(1);
  let interleaved=false;
  const changing=storage({...env,DB:{...DB,async batch(statements){
    if(!interleaved){
      interleaved=true;
      await write({id:c});
    }
    return DB.batch(statements);
  }}},true);
  await assert.rejects(changing.historyAction("set_history_limit",{
    room,capacity:1,revision:plan.revision,confirmEviction:true
  },owner,now));
  assert.equal(interleaved,true);
  const current=await history();
  assert.equal(current.capacity,2);
  assert.deepEqual(ids(current),[c,b]);
});

test("an in-flight page or search cannot return text evicted while the encrypted rows were being read",async t=>{
  const {DB,env,room,limit,write,history}=await fixture(t);
  await limit(1);
  await write({id:uuid(),text:"Transient payload"});
  for(const args of [{},{query:"transient"}]){
    let race=false;
    const id=uuid();
    const reader=storage({...env,DB:{...DB,prepare(query){
      const statement=DB.prepare(query);
      if(!/SELECT[\s\S]*sealed[\s\S]*FROM\s+owner_history\b/i.test(query))return statement;
      return {bind(...params){
        const bound=statement.bind(...params);
        return {...bound,async all(){
          const page=await bound.all();
          if(!race){
            race=true;
            await write({id,text:"Transient replacement"});
          }
          return page;
        }};
      }};
    }}},true);
    await assert.rejects(reader.historyAction("conversation_history",{room,...args},owner,now),/history_changed/);
    assert.equal(race,true);
    assert.deepEqual(ids(await history()),[id]);
  }
});
