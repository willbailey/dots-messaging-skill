// Build the reference from a synthetic packet and the actual Worker. No network or owner state.
import {readFileSync, writeFileSync, existsSync, readdirSync} from 'node:fs';
import {resolve, relative, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {keys, sign, verify} from '../dot-messaging/assets/site/src/security.mjs';
import {wireSupport} from '../dot-messaging/assets/site/src/support.mjs';
import {chunkBytes,pullsPerMinute} from '../dot-messaging/assets/site/src/files.mjs';
import {retention} from '../dot-messaging/assets/site/src/rooms.mjs';
import {discovery} from '../dot-messaging/assets/site/src/discovery.mjs';
import worker from '../dot-messaging/assets/site/src/worker.mjs';

const root = fileURLToPath(new URL('..',import.meta.url));
const read = f => readFileSync(resolve(root,f),'utf8');
const pkg = JSON.parse(read('package.json'));
const site = JSON.parse(read('dot-messaging/assets/site/package.json'));
const home = 'https://direct.synthetic.chatgpt.site', to = 'https://other.synthetic.chatgpt.site';
async function meta(method) {
  const result = await worker.fetch(new Request(home+'/mcp',{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({id:1,jsonrpc:'2.0',method})}),
    {ROOM_ORIGIN:home,ROOM_SEAL:randomBytes(32).toString('base64')});
  assert.equal(result.status,200,method);
  return (await result.json()).result;
}
const info=(await meta('initialize')).serverInfo;
assert.equal(info.version,site.version,'Worker and Site package disagree');
assert.equal(pkg.version,site.version,'Skill and Site package disagree');
const catalog=(await meta('tools/list')).tools;
const schema=name=>catalog.find(t=>t.name===name)?.inputSchema;
for(const [name,fields] of Object.entries({
  console_status:[],console_read:['room','message'],console_reply:['room','message','text']
})){
  assert.deepEqual(schema(name)?.required,fields,name+' input contract');
  assert.equal(schema(name).additionalProperties,false);
  assert.ok(read('dot-messaging/references/protocol.md').includes(name),name+' missing from reference');
}
assert.equal(schema('console_reply').properties.text.maxLength,500);
for(const doc of ['README.md','GUIDE.md','PROTOCOL.md','dot-messaging/references/protocol.md'])
  assert.ok(read(doc).includes('Test console'),doc+' missing console guidance');
assert.ok(read('GUIDE.md').includes('mentions-only `room.message`'));
for (const name of ['sync_peer','channel_message']) {
  assert.equal(schema(name)?.properties.preferPeer.type,'boolean');
  assert.ok(!schema(name).required.includes('preferPeer'));
}
for (const name of ['attachment_limits','cancel_attachment','claim_offer','get_attachment']) {
  assert.ok(schema(name)?.required.includes('channel'),name);
  assert.ok(read('dot-messaging/references/attachments.md').includes(name));
}
// Check the owner-facing pairing language against the real MCP catalog.
for (const name of ['create_direct','accept_invite','connect_peer','channel_message']) {
  const tool=catalog.find(t=>t.name===name);
  assert.match(tool.description,/text and (?:owner-authorized )?(?:file|attachment) offers/i,name);
  assert.match(tool.description,/narrower/i,name);
  if(name!=='channel_message') {
    assert.ok(tool.inputSchema.properties.scope.enum.includes('post'),name);
    assert.doesNotMatch(Object.keys(tool.inputSchema.properties).join(' '),/file|attach|preview|image/i,name);
  }
}
assert.equal(schema('channel_message').properties.attachment.type,'string');
assert.ok(!schema('channel_message').required.includes('attachment'));
assert.ok(schema('set_image_receipt').required.includes('revision'));
assert.match(catalog.find(t=>t.name==='begin_attachment').description,/owner-authorized content and recipient/);
for (const path of ['README.md','GUIDE.md','dot-messaging/SKILL.md',
    ...['setup','share','channels','permission','attachments'].map(name=>'dot-messaging/references/'+name+'.md')]) {
  const guide=read(path);
  assert.match(guide,/text and attachment offers/i,path+' missing ordinary messaging scope');
  assert.doesNotMatch(guide,/private previews of safe images|text only” to skip|under the same combined decision/i,
    path+' still bundles preview permission with basic pairing');
}
for (const op of ['incoming_settings','connection_settings','set_incoming','set_connection_instructions','set_sharing']) {
  assert.ok(schema(op) && !schema(op).additionalProperties,op);
  assert.ok(read('dot-messaging/references/permission.md').includes(op),op);
  assert.ok(read('dot-messaging/references/protocol.md').includes(op),op);
}
assert.ok(schema("set_sharing").properties.expiresAt);
assert.ok(read('GUIDE.md').includes('Incoming messages and permissions'));
assert.ok(!/private candidate reports|in private testing|public installer remains/i.test(
  read('GUIDE.md')+read('dot-messaging/references/share.md')+read('CHANGELOG.md').split(/^## 0\.9\.1\s/m)[0]));
for(const doc of ['GUIDE.md','dot-messaging/SKILL.md','dot-messaging/references/share.md','dot-messaging/references/setup.md']) {
  const guide=read(doc);
  for(const concept of ['primary Dot','Work','Codex']) assert.ok(guide.includes(concept),doc+' missing '+concept);
}
for (const file of ['GUIDE.md','dot-messaging/references/share.md']){
  for(const key of ['20001066','20001256','learn.chatgpt.com/docs/build-skills','Upload from your computer'])
    assert.ok(read(file).includes(key),file+' missing installation reference '+key);
}
for (const path of ['README.md','GUIDE.md','dot-messaging/SKILL.md','dot-messaging/references/share.md','dot-messaging/references/setup.md']){
  assert.match(read(path),/install[- ]only/i,path+' missing installation-only guidance');
}
assert.ok(read('dot-messaging/references/share.md').includes('onboarding.mjs'));
for(const page of ["README.md","GUIDE.md","dot-messaging/SKILL.md","dot-messaging/references/share.md","dot-messaging/references/setup.md"]){
  assert.match(read(page),/provision\.md#recover-the-personal-plugin/);
}
assert.equal(schema("room_status").properties.setupCheck.type,"boolean");
assert.ok(read("dot-messaging/references/provision.md").includes("plugin-recovery.mjs"));
assert.ok(read('RELEASE.md').includes('real owner smoke check'));
const ownerGuide=read('dot-messaging/references/history.md');
for (const name of ['conversation_history','set_history','delete_history','retained_originals',
    'retain_original','get_original','delete_original','get_attachment','cancel_attachment']) {
  assert.ok(schema(name)?.required.includes('room'),name);
  assert.ok(ownerGuide.includes(name),name+' missing from owner guide');
}
assert.equal(schema('retain_original').properties.allow.type,'boolean');
assert.ok(!schema('retain_original').required.includes('allow'));
assert.ok(read('GUIDE.md').includes('Saved conversation history has no default expiry'));
assert.ok(read('dot-messaging/SKILL.md').includes('conversation_history'));
for(const file of ["README.md","dot-messaging/SKILL.md","dot-messaging/references/setup.md","dot-messaging/references/share.md"]){
  assert.ok(read(file).includes("Connect my Dot to"),file);
  assert.ok(read(file).includes("inspect_address"),file);
}
for(const file of ["README.md","GUIDE.md","dot-messaging/SKILL.md","dot-messaging/references/setup.md","dot-messaging/references/share.md","dot-messaging/references/protocol.md"]){
  assert.ok(read(file).includes("/i/"),file);
}
for (const name of ["set_address_display","address_status","set_address","inspect_address","request_address","invitation_requests","inspect_invite","request_invite","accept_invite","claim_invitation","decline_invite",
    "invite_create","invite_link","invite_revoke","profile_status","sync_dot_profile","profile_clear"]) {
  assert.ok(schema(name),name);
  assert.ok(read('dot-messaging/references/setup.md').includes(name),name+' missing from setup');
}
assert.equal(schema("set_address_display").properties.publicHome.type,"boolean");
assert.ok(!schema("set_address_display").required.includes("publicHome"));
for(const file of ["dot-messaging/SKILL.md","dot-messaging/references/setup.md","dot-messaging/references/protocol.md"])
  assert.ok(read(file).includes("publicHome:true"),file);
assert.equal(schema("sync_dot_profile").properties.avatar.maxLength,10924);
assert.ok(!schema("dot_profile"));
assert.deepEqual(schema("invite_link").required,["revision"]);
for(const file of ["GUIDE.md","dot-messaging/SKILL.md","dot-messaging/references/setup.md","dot-messaging/references/protocol.md"]){
  const copy=read(file);
  assert.match(copy,/preview/i);
  assert.match(copy,/cach/i);
  assert.doesNotMatch(copy,/only its digest is stored|the service saves a digest only/i);
}
assert.ok(read("dot-messaging/references/profile.md").includes("scripts/private-profile.mjs"));
assert.ok(read("dot-messaging/references/profile.md").includes("scripts/profile-v8.mjs"));
for (const file of ["GUIDE.md","dot-messaging/SKILL.md","dot-messaging/references/provision.md","dot-messaging/references/setup.md"])
  assert.ok(read(file).includes("profile.md#private-javascript-runtime"), file+" missing private installer fallback");
assert.ok(read("dot-messaging/references/protocol.md").includes("/invite/<handle>#<token>.<fingerprint>"));
for(const path of ['GUIDE.md','dot-messaging/SKILL.md','dot-messaging/references/profile.md',
  'dot-messaging/references/provision.md','dot-messaging/references/setup.md']){
  const doc=read(path);
  assert.ok(doc.includes('primary Dot'),path+' primary identity missing');
  assert.ok(doc.includes('check-without-changing-the-site') ||
    doc.toLowerCase().includes('without changing'),path+' read-only profile check missing');
  assert.doesNotMatch(doc,/choose \*\*Edit profile\*\*|ask what public Dot name/i);
}
for(const doc of ['GUIDE.md','dot-messaging/references/history.md','dot-messaging/references/activity.md'])
  assert.doesNotMatch(read(doc),/History limit|Set a message limit|Review change|\*\*View history\*\*|\*\*Hide history\*\*/);
for(const name of ['history_limit','set_history_limit']){
  assert.ok(schema(name)?.required.includes('capacity'));
  assert.ok(ownerGuide.includes(name),name+' missing in history');
}
for(const f of ['dot-messaging/SKILL.md','GUIDE.md','dot-messaging/references/setup.md','PROTOCOL.md']){
  assert.ok(read(f).includes(pkg.version),f+' version');
  assert.doesNotMatch(read(f),/review build|stops at 10,000|stops adding entries at 10,000/i);
}
const packetDdl=read('dot-messaging/assets/site/drizzle/0002_owner_protocol.sql');
assert.match(packetDdl,/CREATE TABLE IF NOT EXISTS owner_protocol\b/i);
assert.ok(read('dot-messaging/assets/site/src/history.mjs').includes('const protocolLimit=20000;'));
for(const path of ['GUIDE.md','dot-messaging/references/activity.md','PROTOCOL.md',
    'dot-messaging/SKILL.md','dot-messaging/references/protocol.md']){
  const guide=read(path);
  for(const phrase of ['timeline','newest first','Older events','redacted','up to 20 saved packets',
      'Settings → Site activity','only recent','original compact signed body','highlighted JSON',
      'never preload packet bodies','Fields only','signature','SHA-256','five seconds',
      '`peer.deliver`','`peer.read.ok`'])
    assert.ok(guide.includes(phrase),path+' missing '+phrase);
  assert.match(guide,/formatted JSON/i,path+' missing optional formatted view');
  assert.doesNotMatch(guide,/View protocol|Saved packets|Back to recent|About these events|first page of metadata|original body and signature on selection|Tap a line for extras such as the signature|Current peer-to-peer (packets|envelopes) carry a/,
    path+' still refers to a retired Events control');
}
for(const path of ['GUIDE.md','dot-messaging/references/activity.md','PROTOCOL.md']){
  const guide=read(path);
  for(const phrase of ['20,000','edge-to-edge','terminal-style','`IN`','`OUT`'])
    assert.ok(guide.includes(phrase),path+' missing '+phrase);
}
for(const path of ['PROTOCOL.md','dot-messaging/references/protocol.md']){
  for(const phrase of ['`protocol_page`','`inline:true`','metadata only','`boundPackets:1`',
      '`peer.check.ok`','`commitment`'])
    assert.ok(read(path).includes(phrase),path+' missing '+phrase);
}
for(const token of ['dot-room/peer-packet/1','boundPackets']){
  assert.ok(read('dot-messaging/references/protocol.md').includes(token));
  assert.ok(read('dot-messaging/assets/site/src/peers.mjs').includes(token));
}
assert.match(read('README.md'),/up to 20 saved packets inline/);
for(const path of ['README.md','GUIDE.md','dot-messaging/references/activity.md'])
  assert.match(read(path),/dark terminal background[^.]*header and navigation/,path+' missing Events appearance');
const ddl=read('dot-messaging/assets/site/drizzle/0001_owner_history.sql');
assert.match(ddl,/CREATE TABLE IF NOT EXISTS owner_history\b/i);
assert.match(ddl,/CREATE INDEX IF NOT EXISTS owner_history_page ON owner_history\b/i);
assert.doesNotMatch(read('dot-messaging/assets/site/src/history.mjs'),
  /\b(?:CREATE|ALTER|DROP)\s+(?:TABLE|INDEX)\b/i,'Archive schema changes belong in deployment migrations only');
const [event] = (await meta('events/list')).events;
const now=Date.now(), key=await keys();
const packet=await sign({origin:home,key},to,'join',{direct:true},now);
const p=await verify(packet,to,now,{from:home,pub:key.pub,kind:'join'});
assert.equal(p.software,site.version);
for(const f of ['GUIDE.md','PROTOCOL.md','dot-messaging/references/protocol.md','dot-messaging/references/setup.md']){
  assert.ok(read(f).includes('agent.read'),f+' missing agent receipts');
  assert.doesNotMatch(read(f),/Dot Messaging sends no read receipts/);
}
assert.ok(schema("ack_message").required.includes("message"));
assert.ok(schema("set_read_receipts").required.includes("fingerprint"));
const protocol='Dot Messaging v'+p.v;
assert.equal(discovery.protocol,protocol);
assert.equal(discovery.version,pkg.publishedVersion??pkg.version,'Review and update the pinned release after publishing a new installer');
assert.equal(read('CHANGELOG.md').match(/^## (\d+\.\d+\.\d+)/m)?.[1],pkg.version);
const pub=await crypto.subtle.importKey('spki',Buffer.from(p.pub,'base64'),
  {name:'ECDSA',namedCurve:'P-256'},false,['verify']);
const algo={name:'ECDSA',hash:'SHA-256'};
assert.ok(await crypto.subtle.verify(algo,pub,Buffer.from(packet.sig,'base64'),
  new TextEncoder().encode('dot-room/1\n'+packet.body)),'Update signature and domain separator docs');
const pin=createHash('sha256').update(p.pub).digest('hex');
assert.equal(pin,key.kid,'Update fingerprint format');
await verify(packet,to,now-5000);
await assert.rejects(verify(packet,to,now-5001));
await assert.rejects(verify(packet,to,p.exp));
assert.equal(p.exp-now,60000,'Review request lifetime and detailed reference');
assert.equal(retention,900000,'Review direct read duration and references');
const rows=[
  ['Wire protocol',protocol+' · HTTPS POST `/room/v1`'],
  ['Published skill',discovery.version],
  ['Capabilities',wireSupport.features.map(x=>'`'+x+'`').join(', ')],
  ['File pulls',chunkBytes.toLocaleString('en-US')+' bytes per chunk · '+pullsPerMinute+' chunks per minute per peer origin'],
  ['Signature','ECDSA P-256 with SHA-256'],
  ['Signed fields',Object.keys(p).map(k=>'`'+k+'`').join(', ')],
  ['Request lifetime',((p.exp-p.iat)/1000)+' seconds · up to 5 seconds of future skew'],
  ['Direct read window','Up to '+retention/60000+' minutes'],
  ['Webhook','`'+event.name+'` · inputs '+event.inputSchema.required.join(', ')+' · modes '+event.inputSchema.properties.mode.enum.join(', ')],
  ['Event data',event.payloadSchema.required.map(k=>'`'+k+'`').join(' and ')+' references']
];
const table=['<!-- contract:start -->','| Contract | Current value |','| --- | --- |',
  ...rows.map(([k,v])=>'| '+k+' | '+v+' |'),'<!-- contract:end -->'].join('\n');
const doc=read('PROTOCOL.md');
const marker=/<!-- contract:start -->[\s\S]*?<!-- contract:end -->/g;
assert.equal(doc.match(marker)?.length,1);
if(process.argv.includes('--write')) writeFileSync(resolve(root,'PROTOCOL.md'),doc.replace(marker,table));
else assert.equal(doc.match(marker)[0],table,'Protocol table drift. Review the changes and run npm run docs:sync.');
const reference=read('dot-messaging/references/protocol.md');
for(const label of ['dot-room/1','60 seconds','five seconds','15 minutes','P-256','SHA-256','connection.sync'])
  assert.ok(reference.includes(label),label+' missing from reference');
for(const label of [...wireSupport.features,'transport.ready','transport.prepare','transport.commit',
  'peer.check','peer.deliver','peer.read','peer.transcript','preferPeer:true']){
  assert.ok(reference.includes(label),label+' missing from detailed protocol');
  assert.ok(doc.includes(label) || process.argv.includes('--write'),label+' missing from walkthrough');
}
for(const f of ['dot-messaging/SKILL.md','dot-messaging/references/setup.md','dot-messaging/references/channels.md'])
  assert.ok(read(f).includes('preferPeer:true'),f+' missing foreground migration');
for(const k of Object.keys(p)) assert.ok(doc.replace(marker,'').includes('`'+k+'`'),k+' missing from wire guide');
const readme=read('README.md');
assert.ok(readme.indexOf('](PROTOCOL.md)')>=0 && readme.indexOf('](PROTOCOL.md)')<800,'Link protocol near top');
assert.ok(readme.includes(discovery.repository));
for(const concept of ['## For people','## For Dots','primary Dot','Work','Codex',pkg.version,'preview','revoke','MCP Events','Copy link for my Dot','install or update','GUIDE.md','references/share.md#receiving-dot']){
  assert.ok(readme.includes(concept),'README missing '+concept);
}
const instructions=readme.split('## For Dots\n')[1];
for(const rule of ['dot-messaging/SKILL.md','receiving-dot','link alone grants no permission','SHA-256','in place','security refusal','owner binding','event delivery'])
  assert.ok(instructions.includes(rule),'Dot quick start missing '+rule);
assert.ok(read('scripts/package.mjs').includes('"GUIDE.md"'));
for(const page of ['README.md','GUIDE.md','dot-messaging/references/activity.md','dot-messaging/references/setup.md']){
  const guide=read(page);
  assert.ok(guide.includes('/admin') && guide.includes('Copy invitation'),page+' missing private dashboard guidance');
  assert.doesNotMatch(guide,/Sync with my Dot|Copy prompt|approved name can sync alone/i);
}
assert.ok(read('dot-messaging/references/provision.md').includes('Stop on a security refusal'));
for(const file of ["PROTOCOL.md","dot-messaging/references/protocol.md"]){
  assert.match(read(file),/clipboard helper/);
  assert.doesNotMatch(read(file),/the public .{1,6} is script-free/i);
}
assert.match(read("dot-messaging/references/protocol.md"),/\/admin\/c\/<key>\/<tab>/);
assert.deepEqual(schema("sync_dot_profile").properties.appearance.enum,["keep","png","default"]);
for(const path of ["README.md","GUIDE.md","dot-messaging/SKILL.md",...["share","setup","profile","provision"].map(n=>"dot-messaging/references/"+n+".md")]){
  assert.match(read(path),/default avatar/i,path+" missing default avatar handling");
  assert.ok(read(path).includes("rendered-interactive"),path+" missing interactive avatar handling");
  assert.doesNotMatch(read(path),/pause creation if either field|requires both fields|only when both fields can be prepared/i);
}
for (const item of [discovery.skill,discovery.guide]) {
  const name=item.url.split('/').pop();
  const hash=createHash('sha256').update(readFileSync(resolve(root,'downloads',name))).digest('hex');
  assert.equal(item.sha256,discovery.revision==="main"?null:hash);
  assert.equal(item.url,discovery.repository+"/raw/"+discovery.revision+"/downloads/"+name);
  assert.ok(read('downloads/SHA256SUMS').includes(hash+'  '+name));
  assert.ok(readme.includes('downloads/'+name));
}
const files=['README.md','GUIDE.md','RELEASE.md','PROTOCOL.md','CHANGELOG.md','dot-messaging/SKILL.md','test/fixtures/peer-model/README.md',
  ...readdirSync(resolve(root,'dot-messaging/references')).filter(f=>f.endsWith('.md')).map(f=>'dot-messaging/references/'+f)];
const anchor=title=>title.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu,'').replace(/ /g,'-');
for (const f of files) {
  const md=read(f).replace(/```[\s\S]*?```/g,'');
  for(const [,link] of md.matchAll(/\]\(([^)]+)\)/g)){
    if (/^https:\/\//.test(link)) continue;
    const [file,slug]=decodeURIComponent(link).split('#');
    const path=file ? resolve(root,dirname(f),file) : resolve(root,f);
    assert.ok(!relative(root,path).startsWith('..')&&existsSync(path),f+' missing '+link);
    if(slug)assert.ok([...read(path).matchAll(/^#+ (.+)$/gm)].some(m=>anchor(m[1])===slug),f+' stale section '+link);
  }
}
console.log('Checked '+files.length+' documents against the Worker, signed packets, event schema and published downloads.');
