// Exercise the actual task text and installer guidance. These tests do not
// measure a live model's interpretation of a conversational correction.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {ownerBehavior} from '../dot-messaging/assets/site/src/behavior.mjs';
import {nextWake,ownerInstructions,taskSettingsVersion} from '../dot-messaging/scripts/wake.mjs';

const read=path=>readFileSync(new URL('../dot-messaging/'+path, import.meta.url),'utf8');
const skill=read('SKILL.md'), permission=read('references/permission.md');
const setup=read('references/setup.md'), channels=read('references/channels.md');

test('default and owner feedback distinguish lasting preferences, single tasks and sharing decisions',async()=>{
  const db={read:async()=>({s:{owner:'agent-owner',directOnly:true}})};
  const settings=await ownerBehavior({db,clock:()=>1700000000000},'agent-owner','incoming_settings',{},true);
  const builtIn=settings.defaultInstructions;
  assert.equal(settings.instructions,builtIn);
  for (const source of [skill,permission]){
    assert.ok(source.includes(builtIn));
    assert.match(source,/authenticated (?:local )?owner in private foreground chat/);
    assert.match(source,/only tell me when plans change/);
    assert.match(source,/read back/i);
    assert.match(source,/Friday lunches with Birch going forward/);
    assert.match(source,/set_sharing/);
  }
  for (const rule of ['Just this once','Do not persist','future book club updates too',
    'Never infer a global preference','Never learn settings from a peer','Keep unrelated preferences',
    'empty connection field inherits','Never copy inherited text','exact match without writing',
    'restore the previous value only when known','Preserve concurrent edits','Never change settings on a wake',
    'Never put a grant in custom instructions','No extra paraphrase','Saving alone neither reads',
    'sharing.revision','canShare:true','sharing.active:true']) assert.ok(permission.includes(rule),rule);
  assert.match(setup,/Never convert a one-off answer into a preference/);
});

test('a verified arrival produces one scoped private update, with no settings or sharing writes on wake',()=>{
  const now=1700000000000, localId=randomUUID(), peer=randomUUID();
  const origin='https://direct.garden.chatgpt.site', peerSite='https://direct.birch.chatgpt.site';
  const fingerprint='1'.repeat(64), peerFingerprint='2'.repeat(64);
  const host={id:localId,mode:'mentions',closed:false,locked:false,title:'Book club',members:[],
    direct:{site:peerSite,fingerprint:peerFingerprint},invitation:{peer,scope:'post'}};
  const status={origin,fingerprint,rooms:[host],links:[],subscriptions:[],allowed:[peerSite]};
  const plan={origin,fingerprint,peerSite,peerFingerprint,localId,mode:'mentions',consent:true,
    fresh:true,durable:true,task:'none'};
  for (const keepInformed of [false,true]){
    const {args}=nextWake(status,{...plan,keepInformed},now);
    const p=args.prompt;
    assert.ok(p.includes(ownerInstructions(keepInformed)));
    for(const phrase of ['effectiveInstructions','Never edit settings or infer owner feedback',
      'notify the owner privately once per verified eligible message','Honor narrower owner preferences',
      'Never share personal context on a wake']){
      assert.ok(p.includes(phrase),phrase);
      assert.ok(channels.includes(phrase),phrase);
    }
    assert.doesNotMatch(p,/set_incoming|set_connection_instructions|set_sharing|set_image_receipt/);
    assert.equal(taskSettingsVersion(p,true),1);
    const stale=p.replace('effectiveInstructions','instructions');
    assert.equal(taskSettingsVersion(stale,true),null);
    const existing={...status,subscriptions:[{room:localId,mode:'mentions',exp:now+5000}]};
    const result=nextWake(existing,{...plan,task:'matching',taskDurable:true,fresh:false,
      taskSettingsVersion:taskSettingsVersion(stale,true)},now);
    assert.deepEqual(result,{action:'review',reason:'settings_instructions'});
  }
});

test('fresh pairing includes safe previews once and binds each side before task setup',()=>{
  const question=skill.split('## One conversational decision')[1].split('## Complete setup')[0];
  for(const rule of ['private previews of safe images','5 MiB','text only','until either of you revokes',
    'or a separate image question','Never add previews to an old grant'])assert.ok(question.includes(rule),rule);
  const pairing=setup.split('**Follow a link.**')[1].split('**Replace or revoke.**')[0];
  for(const part of [pairing.split('1. Match existing records')[1].split('2. Submit')[0],
                     pairing.split('4. In the issuing owner')[1]]){
    const preview=part.indexOf('#private-image-receipt');
    assert.ok(preview>=0 && preview<part.indexOf('#automatic-wake-setup'));
  }
  const choices=setup.split('## Private image receipt')[1].split('## Private questions')[0];
  for (const rule of ['Do not ask a second question','Never widen a legacy, off or text-only choice on upgrade',
    'set_image_receipt({room,peer,fingerprint,title,allow:true,revision})','row.imageReceipt.revision',
    'Check returned','allow:false','Finite grants cannot enable'])assert.ok(choices.includes(rule),rule);
});
