import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes,randomUUID as uuid} from "node:crypto";
import {readFileSync} from "node:fs";
import {database,migrateHistory} from "../dot-messaging/assets/site/scripts/local-db.mjs";
import {storage} from "../dot-messaging/assets/site/src/store.mjs";
import {saveHistory,stageProtocol} from "../dot-messaging/assets/site/src/history.mjs";

const now=1782000000000, owner="synthetic-owner";
const detail=(kind="notice")=>({kind,direction:"incoming",at:now,digest:"b".repeat(64),
  format:"exact",packet:{body:'{"canary":"synthetic-wire-payload"}',sig:"mock-signature"},data:null});

async function fixture(t) {
  const DB=database({legacy:true});
  t.after(()=>DB.sql.close());
  const env={DB,ROOM_ORIGIN:"https://sample.synthetic.chatgpt.site",ROOM_SETUP:"private-enroll",
    ROOM_SEAL:randomBytes(32).toString("base64")};
  const db=storage(env,true), room=uuid(), other=uuid();
  await db.setup(owner,now);
  await db.change(s=>{
    s.rooms=[room,other].map(id=>({id,closed:true,members:[],messages:[],
      direct:{site:"https://peer.synthetic.chatgpt.site",fingerprint:"a".repeat(64)}}));
    s.archives={[room]:{enabled:true},[other]:{enabled:true}};
  },now);
  DB.sql.exec(readFileSync("dot-messaging/assets/site/drizzle/0001_owner_history.sql","utf8"));
  const old=uuid(), save=(s,id)=>saveHistory(s,s.rooms[0],{id,text:"fixture",at:now},"incoming");
  await db.change(s=>save(s,old),now);
  const state=DB.sql.prepare("SELECT * FROM room_state").get();
  const oldItem=DB.sql.prepare("SELECT * FROM owner_history").get();
  migrateHistory(DB.sql);
  migrateHistory(DB.sql);
  assert.deepEqual(DB.sql.prepare("SELECT * FROM room_state").get(),state);
  assert.deepEqual(DB.sql.prepare("SELECT * FROM owner_history").get(),oldItem);
  assert.equal((await db.historyItem(room,old)).text,"fixture");
  const erase=message=>db.historyAction("delete_history",{room,message},owner,now);
  const enable=allow=>db.historyAction("set_history",{room,allow},owner,now);
  const put=(message,ref,kind)=>db.change(s=>stageProtocol(s,room,message,ref,detail(kind)),now);
  return {DB,env,db,room,other,put,erase,enable,save};
}

test("owner protocol store migrates in place, seals fields, isolates pins and pages beyond the delivery window",async t=>{
  const {DB,env,db,room,other,put}=await fixture(t);
  const message=uuid(), refs=Array.from({length:22},()=>uuid());
  for (const ref of refs) assert.equal(await put(message,ref),true);
  await put(message,refs[0]); // Retry of an already stored event.
  const records=DB.sql.prepare("SELECT * FROM owner_protocol").all();
  assert.equal(records.length,22);
  const disk=JSON.stringify(records);
  for (const value of [message,room,...refs,"notice","synthetic-wire-payload","mock-signature",owner])
    assert.ok(!disk.includes(value));
  await db.change(()=>{},now+86400000);
  const rebooted=storage(env,true);
  const first=await rebooted.protocolPage(room,null,owner);
  assert.equal(first.items.length,20);
  assert.deepEqual(Object.keys(first.items[0]).sort(),["at","direction","kind","ref"]);
  assert.ok(Number.isSafeInteger(first.next));
  const second=await rebooted.protocolPage(room,first.next,owner);
  assert.equal(second.next,null);
  assert.deepEqual([...first.items,...second.items].map(x=>x.ref),refs.toReversed());
  const get=()=>db.protocolItem(room,refs[0],owner);
  assert.deepEqual(await get(),detail());
  assert.deepEqual(await db.protocolItem(room,refs[0],owner,true),{detail:detail(),message});
  assert.equal(await db.protocolItem(other,refs[0],owner),null);
  for (const who of [undefined,null,"other-owner"]) {
    await assert.rejects(db.protocolItem(room,refs[0],who),/owner_required/);
    await assert.rejects(db.protocolPage(room,null,who),/owner_required/);
  }
  for (const before of [-1,0,"1",2.3]) await assert.rejects(db.protocolPage(room,before,owner),/invalid_page/);
  await db.change(s=>{s.rooms[0].direct.fingerprint="c".repeat(64)},now);
  assert.equal(await get(),null);
  await db.change(s=>{s.rooms[0].direct.fingerprint="a".repeat(64)},now);
  DB.sql.prepare("UPDATE owner_protocol SET sealed=? WHERE seq=?").run(records[1].sealed,records[0].seq);
  await assert.rejects(get());
});

test("protocol body packets require a committed history row and pause or erasure fences future retries",async t=>{
  const {db,DB,room,other,put,erase,enable,save}=await fixture(t);
  const m=uuid(), pre=uuid(), paused=uuid(), otherRef=uuid();
  for (const kind of ["read.ok","peer.read.ok","channel.message","post"]) {
    const ref=uuid();
    await put(m,ref,kind);
    assert.equal(await db.protocolItem(room,ref,owner),null);
  }
  const ref=uuid();
  await db.change(s=>{
    stageProtocol(s,room,m,ref,detail("read.ok"));
    save(s,m);
    stageProtocol(s,other,m,otherRef,detail());
    s.protocol=[{ref,room,message:m},{ref:otherRef,room:other,message:m}];
    s.archives[room].hasProtocol=true;
  },now);
  assert.deepEqual(await db.protocolItem(room,ref,owner),detail("read.ok"));
  await put(pre,uuid());
  await enable(false);
  assert.equal(await put(paused,uuid()),false);
  await enable(true);
  const pausedRef=uuid();
  await put(paused,pausedRef);
  assert.equal(await db.protocolItem(room,pausedRef,owner),null);
  await erase(m);
  assert.equal(await db.protocolItem(room,ref,owner),null);
  assert.equal(await db.historyItem(room,m),null);
  assert.deepEqual((await db.read()).s.protocol.map(p=>p.ref),[otherRef]);
  await put(m,ref);
  assert.equal(await db.protocolItem(room,ref,owner),null);
  assert.equal((await db.protocolPage(room,null,owner)).items.length,1);
  await erase();
  assert.equal((await db.read()).s.archives[room].hasProtocol,undefined);
  // The owner deleted a reference before pulling its corresponding body.
  await db.change(s=>save(s,pre),now);
  await put(pre,uuid());
  assert.equal(await db.historyItem(room,pre),null);
  assert.deepEqual(await db.protocolPage(room,null,owner),{items:[],next:null});
  assert.deepEqual(await db.protocolItem(other,otherRef,owner),detail());
  assert.equal(DB.sql.prepare("SELECT COUNT(*) AS n FROM owner_protocol").get().n,1);
});

test("failed packet transactions and stale archive reads never leak a partial result",async t=>{
  const {db,DB,env,room,put,erase}=await fixture(t);
  const message=uuid(), ref=uuid();
  DB.sql.exec("CREATE TEMP TRIGGER stop_test BEFORE UPDATE ON room_state WHEN EXISTS(SELECT 1 FROM owner_protocol) BEGIN SELECT RAISE(ABORT,'rollback test'); END");
  await assert.rejects(put(message,ref),/rollback test/);
  assert.equal(await db.protocolItem(room,ref,owner),null);
  DB.sql.exec("DROP TRIGGER stop_test");
  await put(message,ref);
  const raced=storage({...env,DB:{...DB,prepare(query){
    const statement=DB.prepare(query);
    if (!query.startsWith("SELECT entry,packet,sealed FROM owner_protocol")) return statement;
    return {bind(...args){return {async first(){
      const row=await statement.bind(...args).first();
      await erase(message);
      return row;
    }}}};
  }}},true);
  await assert.rejects(raced.protocolItem(room,ref,owner),/history_changed/);
  assert.equal(await db.protocolItem(room,ref,owner),null);
});

test("a losing revision cannot insert a stale protocol row after a concurrent owner pause",async t=>{
  const {DB,env,db,room,enable}=await fixture(t);
  const message=uuid(), ref=uuid();
  let race=true;
  const writer=storage({...env,DB:{...DB,async batch(statements){
    if (race) {
      race=false;
      await enable(false);
    }
    return DB.batch(statements);
  }}},true);
  const accepted=await writer.change(s=>stageProtocol(s,room,message,ref,detail()),now);
  assert.equal(accepted,false);
  assert.equal(await db.protocolItem(room,ref,owner),null);
});
