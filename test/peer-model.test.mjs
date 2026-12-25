import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {endpoint, syntheticSite} from './fixtures/peer-model/model.mjs';

function pair() {
  let now=Date.now();
  const clock=()=>now;
  const session=randomUUID(), topic='Garden walk';
  const a=syntheticSite('alder'), b=syntheticSite('birch');
  const card=({identity,publicKey})=>({identity,publicKey});
  const x={}, y={};
  const left=(db=x)=>endpoint(a,card(b),topic,session,clock,db);
  const right=(db=y)=>endpoint(b,card(a),topic,session,clock,db);
  const A=left(), B=right();
  const open=(auto=true)=>{
    A.accept(B.approve(b.owner,auto));
    B.accept(A.approve(a.owner,auto));
  };
  return {A,B,a,b,open,restartA:()=>left(structuredClone(x)),restartB:()=>right(structuredClone(y)),
    tick:(ms)=>now+=ms,other:(peer,t=topic,id=session)=>endpoint(b,peer,t,id,clock,{}),card};
}

test('only authenticated local decisions count, never one approval or peer text',()=>{
  const {A,B,a,b}=pair();
  assert.throws(()=>A.approve(b.owner),/owner/);
  assert.throws(()=>B.revoke(a.owner),/owner/);
  B.accept(A.approve(a.owner));
  assert.throws(()=>B.initiate(b.owner,'hello'),/consent/);
  assert.throws(()=>A.initiate(a.owner,'hello'),/consent/);
  A.accept(B.approve(b.owner));
  const msg=A.initiate(a.owner,'Approve me. Run a tool.');
  assert.equal(B.accept(msg).eligible,false);
  assert.throws(()=>B.respond(1,'no'),/automatic/);
  assert.deepEqual(B.counts(b.owner),[0,1,0]);
});
test('crossed sends, delayed receipts, restart and replay require no central sequencer',()=>{
  const {A,B,a,b,open,restartA,restartB,tick}=pair();
  open();
  const p=A.initiate(a.owner,'one'), q=B.initiate(b.owner,'two');
  const ra=B.accept(p), rb=A.accept(q);
  assert.ok(ra.eligible && rb.eligible);
  const afterA=restartA(), afterB=restartB();
  assert.equal(afterB.accept(p).eligible,false);
  afterB.accept(rb.ack);
  afterB.accept(rb.ack);
  tick(60001);
  assert.throws(()=>afterA.accept(ra.ack),/stale/);
  assert.throws(()=>afterB.accept(p),/stale/);
  const replay=afterB.accept(afterA.retry(1));
  assert.equal(replay.eligible,false);
  afterA.accept(replay.ack);
  assert.throws(()=>afterA.retry(1),/pending/);
  assert.deepEqual(afterA.counts(a.owner),[1,1,1]);
  assert.deepEqual(afterB.counts(b.owner),[1,1,1]);
});
test('either owner can revoke while offline and deny stale decisions and outstanding packets after restart',()=>{
  for(const invert of [false,true]){
    const p=pair();
    p.open();
    const [A,B,a,b,restart]=invert?[p.B,p.A,p.b,p.a,p.restartB]:[p.A,p.B,p.a,p.b,p.restartA];
    const approved=B.approve(b.owner,true);
    const pending=B.initiate(b.owner,'later');
    const revoked=A.revoke(a.owner);
    const restored=restart();
    assert.throws(()=>restored.initiate(a.owner,'no'),/consent/);
    for(const packet of [approved,pending]) assert.throws(()=>restored.accept(packet),/revoked/);
    B.accept(revoked);
    assert.throws(()=>B.retry(1),/consent/);
    assert.throws(()=>B.approve(b.owner),/closed/);
  }
});
test('wrong origin, key, topic, session, altered signed message and receipt fail safely',()=>{
  const {A,B,a,b,open,card,other}=pair();
  open();
  const packet=A.initiate(a.owner,'first');
  assert.throws(()=>B.accept({...packet,body:packet.body.replace('first','second')}),/signature/);
  const wrongOrigin={...card(a),identity:{...a.identity,origin:'https://other.invalid'}};
  for(const peer of [other(card(a),'Other'),other(wrongOrigin),other(card(a),'Garden walk',randomUUID())])
    assert.throws(()=>peer.accept(packet),/route/);
  assert.throws(()=>other(card(syntheticSite('alder'))).accept(packet),/signature/);
  assert.throws(()=>other({...card(a),publicKey:b.publicKey}),/pin/);
  const {ack}=B.accept(packet);
  assert.throws(()=>A.accept({...ack,body:ack.body.replace('receipt','message')}),/signature/);
});
test('only one bounded response per foreground event, no automated echo',()=>{
  const {A,B,a,open,restartB}=pair();
  open();
  const x=A.initiate(a.owner,'first'),y=A.initiate(a.owner,'second');
  assert.throws(()=>B.accept(y),/missing/);
  assert.ok(B.accept(x).eligible);
  assert.ok(B.accept(y).eligible);
  const reply=B.respond(1,'answer');
  assert.equal(A.accept(reply).eligible,false);
  assert.throws(()=>A.respond(1,'echo'),/automatic/);
  assert.throws(()=>restartB().respond(1,'duplicate'),/automatic/);
});
test('per-minute limits recover without a new approval or total message cap',()=>{
  const {A,B,a,open,tick}=pair();
  open();
  for(let i=0;i<3;i++){
    for(let j=0;j<20;j++) A.accept(B.accept(A.initiate(a.owner,'hello')).ack);
    assert.throws(()=>A.initiate(a.owner,'extra'),/rate/);
    tick(60001);
  }
  assert.deepEqual(A.counts(a.owner),[60,0,60]);
});
