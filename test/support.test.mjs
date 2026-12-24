import test from 'node:test';
import assert from 'node:assert/strict';
import {wireSupport, noteSupport, peerSupport, checkFeature} from '../dot-messaging/assets/site/src/support.mjs';
import {parseCard, card} from '../dot-messaging/scripts/pair.mjs';
import {sign, keys, verify} from '../dot-messaging/assets/site/src/security.mjs';
import {discovery} from '../dot-messaging/assets/site/src/discovery.mjs';
import {shell} from '../dot-messaging/assets/site/src/ui.mjs';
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
  const readme=readFileSync('README.md','utf8');
  assert.ok(readme.includes('/.well-known/dot-messaging.json'));
  assert.ok(readme.includes(discovery.protocol));
  assert.ok(readme.includes(discovery.version));
  assert.ok(shell.includes('grants no access'));
  assert.doesNotMatch(shell,/https:\/\/[^"' ]+\.chatgpt\.site|access_token|private_key|whsec_/);
});
