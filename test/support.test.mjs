import test from 'node:test';
import assert from 'node:assert/strict';
import {wireSupport, noteSupport, peerSupport, checkFeature, observeSoftware} from '../dot-messaging/assets/site/src/support.mjs';
import {parseCard, card} from '../dot-messaging/scripts/pair.mjs';
import {sign, keys, verify, softwareVersion, validSoftwareVersion} from '../dot-messaging/assets/site/src/security.mjs';
import {createPrivateKey,sign as mockSign} from 'node:crypto';
import {projectPacket} from '../dot-messaging/assets/site/src/packet.mjs';
import {discovery} from '../dot-messaging/assets/site/src/discovery.mjs';
import {publicShell as shell} from '../dot-messaging/assets/site/src/ui.mjs';
import {readFileSync} from 'node:fs';

test('the card version describes syntax. New software does not rewrite old cards or carry installers',()=>{
  const me={origin:'https://test.synthetic.chatgpt.site',fingerprint:'b'.repeat(64)};
  for (const channel of [undefined,crypto.randomUUID()]){
    const c=card(me,channel);
    assert.equal(c.split('\n')[0],discovery.protocol);
    assert.equal(c.split('\n').length,channel?4:3);
    assert.equal(parseCard(c).origin,me.origin);
    assert.throws(()=>parseCard(c.replace('v1','v2')),/Unsupported card format/);
    assert.throws(()=>parseCard(c+'\nUpgrade https://unrelated.invalid'));
    assert.ok(!c.includes(discovery.version));
  }
});
test('only authenticated hints apply to the exact pin and a short window. No hint can choose code or expand authority',async()=>{
  const origin='https://local.synthetic.chatgpt.site', peer='https://other.synthetic.chatgpt.site';
  const now=Date.now(), key=await keys();
  const row={host:peer,direct:true,fingerprint:key.kid};
  const data={support:{v:1,features:['durable','evil-name'],install:'https://unrelated.invalid'}};
  const packet=await sign({origin:peer,key},origin,'prove.ok',data,now);
  const signed=await verify(packet,origin,now,{from:peer,pub:key.pub,kind:'prove.ok'});
  noteSupport(row,signed.data,now);
  const remote=peerSupport(row,now);
  assert.deepEqual(remote,{at:now,v:1,features:['durable']});
  assert.equal(checkFeature(wireSupport,remote,'durable'),'compatible');
  assert.equal(checkFeature(wireSupport,remote,'png'),'peer_feature_missing');
  assert.equal(checkFeature(remote,wireSupport,'png'),'review_local_update');
  assert.equal(checkFeature(wireSupport,null,'png'),'unknown_peer');
  assert.equal(checkFeature(wireSupport,remote,'code'),'unknown_feature');
  assert.ok(!row.grant && !row.connection && !JSON.stringify(row).includes('unrelated'));
  assert.equal(peerSupport(row,now+86400000),undefined);
  assert.equal(peerSupport({...row,fingerprint:'a'.repeat(64)},now),undefined);
  assert.equal(peerSupport({...row,connection:{state:'revoked'}},now),undefined);
  await assert.rejects(verify({...packet,body:packet.body.replace('durable','png')},origin,now));
  noteSupport(row,{support:{v:1,features:['https://unrelated.invalid']}},now);
  assert.equal(peerSupport(row,now),undefined);
});
test('public guidance is pinned and matches the documented discovery route',()=>{
  for(const value of [discovery.repository,discovery.skill.url,discovery.skill.sha256 ?? 'See SHA256SUMS for the skill ZIP',
    discovery.guide.url,discovery.guide.sha256 ?? 'See SHA256SUMS for the guide ZIP',discovery.checksums])assert.ok(shell.includes(value));
  assert.ok(readFileSync('README.md','utf8').includes('](GUIDE.md)'));
  const readme=readFileSync('GUIDE.md','utf8');
  assert.ok(readme.includes('/.well-known/dot-messaging.json'));
  assert.ok(readme.includes(discovery.protocol));
  assert.ok(readme.includes(discovery.version));
  assert.ok(shell.includes('Both owners decide who can message.'));
  assert.doesNotMatch(shell,/<script|client\.js|conversation_history/);
  assert.doesNotMatch(shell,/https:\/\/[^"' ]+\.chatgpt\.site|access_token|private_key|whsec_/);
});

// A standalone, synthetic v1 sender, including the pre-software envelope.
// It signs using its own test key. No live packets or owner state are used.
function fixturePacket(key,fields) {
  const body=JSON.stringify(fields);
  const privateKey=createPrivateKey({key:Buffer.from(key.priv,'base64'),format:'der',type:'pkcs8'});
  const sig=mockSign('sha256',Buffer.from('dot-room/1\n'+body),
    {key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');
  return {body,sig};
}

test('requests and replies carry a signed software release. Legacy absence remains valid and exact',async()=>{
  const home='https://home.synthetic.chatgpt.site',origin='https://other.synthetic.chatgpt.site';
  const key=await keys(),now=1712345678901;
  const data={room:crypto.randomUUID(),peer:crypto.randomUUID(),message:crypto.randomUUID()};
  assert.ok(validSoftwareVersion(softwareVersion));
  for(const kind of ['read','read.ok','invite.request','invite.request.ok','connection.sync','connection.sync.ok',
    'file.read','file.read.ok','peer.deliver','peer.deliver.ok','agent.read','agent.read.ok']){
    const reply=kind.endsWith('.ok')?crypto.randomUUID():null;
    const expect={kind,reply,pub:key.pub,from:origin};
    const packet=await sign({origin,key},home,kind,data,now,reply);
    const proof=await verify(packet,home,now,expect);
    assert.equal(proof.v,1);
    assert.equal(proof.software,softwareVersion);
    const {software,...legacy}=proof;
    await assert.rejects(verify({...packet,body:JSON.stringify(legacy)},home,now,expect),/invalid_proof/);
    await assert.rejects(verify({...packet,body:JSON.stringify({...proof,software:'9.9.9'})},home,now,expect),/invalid_proof/);
    const prior=fixturePacket(key,legacy);
    const old=await verify(prior,home,now,expect);
    assert.ok(!Object.hasOwn(old,'software'));
    if(kind==='read')assert.equal((await projectPacket(prior,'incoming',now)).format,'exact');
  }
});

test('signed software observations are display-only and require a current, original proof with a matching pin',async()=>{
  const home='https://home.synthetic.chatgpt.site',origin='https://other.synthetic.chatgpt.site';
  const now=1712345678901,key=await keys();
  const data={room:crypto.randomUUID(),peer:crypto.randomUUID(),message:crypto.randomUUID()};
  const current=await sign({origin,key},home,'read',data,now);
  const fields=JSON.parse(current.body);
  const row={direct:true,host:origin,fingerprint:key.kid};
  const signed=await verify(current,home,now);
  for(const p of [fields,{...signed},signed.data,null]){
    observeSoftware(row,p,now);
    assert.equal(row.observedSoftware,undefined);
  }
  for(const change of [{host:home},{fingerprint:'a'.repeat(64)},{closed:true},{revoked:true},
    {connection:{state:'revoked'}},{direct:false}]){
    const other={...row,...change};
    observeSoftware(other,signed,now);
    assert.equal(other.observedSoftware,undefined);
  }
  observeSoftware(row,signed,now+60000);
  assert.equal(row.observedSoftware,undefined);
  observeSoftware(row,signed,now);
  assert.deepEqual(row.observedSoftware,{version:softwareVersion,at:now});
  const host={direct:{site:origin,fingerprint:key.kid}};
  const newer=await verify(fixturePacket(key,{...fields,software:'1.20.105'}),home,now);
  observeSoftware(host,newer,now+5);
  assert.deepEqual(host.observedSoftware,{version:'1.20.105',at:now+5});
  observeSoftware(host,signed,now+4);
  const legacy=await verify(fixturePacket(key,{...fields,software:undefined}),home,now);
  observeSoftware(host,legacy,now+6);
  newer.software='8.0.0';
  observeSoftware(host,newer,now+7);
  assert.deepEqual(host.observedSoftware,{version:'1.20.105',at:now+5});
  assert.equal(host.compatibility,undefined);
  assert.equal(host.grant,undefined);
  assert.equal(checkFeature(wireSupport,null,'agent-read'),'unknown_peer');
  noteSupport(row,{support:{v:1,features:['agent-read']}},now);
  assert.equal(checkFeature(wireSupport,peerSupport(row,now),'agent-read'),'compatible');
  assert.equal(checkFeature(wireSupport,{v:1,features:['p2p']},'agent-read'),'peer_feature_missing');
  for(const version of [null,false,1,{},['1.2.3'],'','01.2.3','1.2.03','v1.2','1.2.3-rc','1.2.3\n',
    '1.2.3+https://invalid.example','1000000.2.3','<img src=x>']){
    assert.equal(validSoftwareVersion(version),false);
    const invalid=fixturePacket(key,{...fields,software:version});
    await assert.rejects(verify(invalid,home,now),/invalid_proof/);
    assert.equal(await projectPacket(invalid,'incoming',now),null);
  }
});
