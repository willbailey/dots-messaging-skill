import test from 'node:test';
import assert from 'node:assert/strict';
import {client} from '../dot-messaging/assets/site/src/ui.mjs';
import {ownerActivity} from '../dot-messaging/assets/site/src/activity.mjs';
import {grantBinding} from '../dot-messaging/assets/site/src/rooms.mjs';
import {hash, uid} from '../dot-messaging/assets/site/src/security.mjs';

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const title = '<img src=x onerror="alert(1)"> & other plans';
function snapshot(now = Date.now()) {
  return {asOf:now,channels:[
    {topic:title,origin:'https://test.apricot.chatgpt.site',scope:'post',status:'active',durable:true,
      delivery:{at:now-35000,outcome:'accepted'}},
    {topic:null,origin:null,status:'revoked',lastActivityAt:now-50000},
  ],events:[
    {at:now-35000,kind:'delivery',label:'Delivery accepted',channel:0},
    {at:now-50000,kind:'permission',label:'Connection revoked',channel:1},
    {at:now-55000,kind:'connection',label:'Site connected',channel:null}
  ]};
}
async function view(data, query, preview) {
  const selectors = {}, calls = [], hooks = {}, timers = [];
  function node(tag) {
    const children = [];
    return {tag,children,append(...nodes){ children.push(...nodes); },
      replaceChildren(...nodes) { children.splice(0,children.length,...nodes); },
      setAttribute(k,v){this[k]=v;},insertBefore(){},
      set innerHTML(s){assert.fail('untrusted HTML')}, textContent:''};
  }
  const doc={createElement:node,querySelector:k=>selectors[k]??=node(k),
    addEventListener:(k,f)=>hooks[k]=f};
  const win={matchMedia:()=>({matches:false}),addEventListener:(k,f)=>hooks[k]=f};
  const run=new AsyncFunction('document','window','location','fetch','setTimeout','clearTimeout',preview ? '{'+preview+'}' : client);
  let response=data;
  await run(doc,win,{search:''},async(url,opts)=>{
    assert.equal(url,'/api');assert.equal(opts.method,'POST');
    assert.equal(opts.credentials,'same-origin');assert.equal(opts.redirect,'error');
    assert.equal(opts.cache,'no-store');
    const args=JSON.parse(opts.body);calls.push(args);
    if(args.op==='session') return Response.json({owner:true});
    if(query && ['protocol_page','protocol_detail','history_limit','set_history_limit',
      'conversation_history','message_protocol'].includes(args.op)) return query(args);
    assert.deepEqual(args,{op:'activity'});
    return response === null ? new Response(null,{status:403}) : Response.json(response);
  }, (fn,ms)=>{timers.push({fn,ms});return timers.length},()=>{});
  const collect=n=>[n,...n.children.flatMap(collect)];
  const all=()=>Object.values(selectors).flatMap(collect);
  const strings=()=>all().filter(x=>!x.hidden).map(n=>n.textContent).join(' ');
  const get=label=>all().find(n=>n.textContent===label);
  return {calls,doc,hooks,timers,strings,get,all,change:d=>response=d,
    filter:()=>all().find(n=>n.tag==='select'),
    channel:()=>all().find(n=>n.className==='channel')};
}

function packetFixture(){
  const data=snapshot(), archive='1'.repeat(72), ref='2'.repeat(72), ref2='3'.repeat(72);
  data.channels[0].archive=archive;
  data.events[0].protocol=ref;
  const fields={kind:'peer.read.ok',message:'<img alt="untrusted"> https://malicious.invalid'};
  const digest='ab'.repeat(32);
  const detail={format:'exact',digest,at:data.events[0].at,direction:'incoming',kind:fields.kind,
    packet:{body:JSON.stringify(fields),sig:'signed-data'},data:null,
    saved:{text:'<script>alert(1)</script>',attachment:{name:'<b>unsafe label</b>',size:37}}};
  const redacted={...detail,format:'redacted',kind:'notice',packet:null,data:{message:'sample-id'},saved:null};
  const items=[{ref:ref2,at:detail.at,kind:'notice',direction:'outgoing'}];
  return {data,archive,ref,ref2,detail,redacted,items,fields,digest};
}

test('protocol details require a click and render raw and formatted fields as inert text only',async()=>{
  const {data,ref,detail,fields,digest}=packetFixture();
  const v=await view(data,()=>Response.json(detail));
  assert.equal(v.calls.length,2);
  assert.equal(v.all().filter(n=>n.textContent==='View protocol').length,1);
  assert.match(v.strings(),/Events before the upgrade/);
  assert.ok(!v.strings().includes(ref));
  const filter=v.filter();
  filter.value='protocol'; filter.onchange();
  assert.ok(!v.get('Connection revoked'));
  assert.equal(v.calls.length,2);
  const btn=v.get('View protocol');
  assert.equal(btn['aria-expanded'],'false');
  await btn.onclick();
  assert.deepEqual(v.calls.at(-1),{op:'protocol_detail',ref});
  assert.equal(btn['aria-expanded'],'true');
  assert.equal(v.get('Raw signed packet').tag,'summary');
  assert.equal(v.get(detail.packet.body).tag,'pre');
  assert.equal(v.get(JSON.stringify(fields,null,2)).tag,'pre');
  assert.equal(v.get(detail.packet.sig).tag,'pre');
  assert.ok(v.get('SHA-256 of the original body'));
  assert.equal(v.get(digest).tag,'pre');
  assert.equal(v.get(detail.saved.text).tag,'bdi');
  assert.equal(v.get(detail.saved.attachment.name).tag,'bdi');
  assert.match(v.strings(),/37 bytes/);
  assert.ok(!v.all().some(n=>['a','script','img','iframe'].includes(n.tag)));
  await btn.onclick();
  assert.equal(btn['aria-expanded'],'false');
  assert.doesNotMatch(v.strings(),/signed-data|malicious|alert\(1\)<\/script>|unsafe label/);
  await btn.onclick();
  assert.equal(v.calls.length,4);
  v.channel().onclick();
  assert.ok(!v.get(detail.packet.body));
  assert.equal(v.get(title).tag,'bdi');
});

test('archive paging is topic scoped and never loads packets automatically or reveals a redacted signature',async()=>{
  const {data,archive,ref2,redacted,items,detail}=packetFixture();
  const v=await view(data,args=>{
    if(args.op==='protocol_page') return Response.json(args.before ? {items:[],next:null} : {items,next:7});
    // A redacted response must never render a stray raw envelope.
    return Response.json({...redacted,packet:detail.packet});
  });
  assert.equal(v.get('Saved packets').hidden,true);
  v.channel().onclick();
  assert.equal(v.calls.length,2);
  assert.equal(v.get('Saved packets').hidden,false);
  await v.get('Saved packets').onclick();
  assert.deepEqual(v.calls.slice(2),[{op:'protocol_page',archive}]);
  assert.ok(v.get('Outgoing · notice'));
  await v.get('View protocol').onclick();
  assert.deepEqual(v.calls.at(-1),{op:'protocol_detail',ref:ref2});
  assert.match(v.strings(),/Redacted for privacy/);
  assert.match(v.strings(),/sample-id/);
  assert.doesNotMatch(v.strings(),/signed-data|Raw signed packet|malicious/);
  await v.get('Older').onclick();
  assert.deepEqual(v.calls.at(-1),{op:'protocol_page',archive,before:7});
  assert.match(v.strings(),/No saved packets/);
  assert.ok(v.get('Older').hidden);
  assert.ok(!v.get('View protocol'));
  v.get('Back to recent').onclick();
  assert.ok(v.get('View protocol'));
  assert.equal(v.calls.length,5);
});

test('detail or page arriving after a change of view, expiry or hidden state is discarded',async()=>{
  for(const op of ['Saved packets','View protocol']){
    for(const action of ['Refresh','filter','hidden','expiry','cancel']){
      const {data,detail,items}=packetFixture();
      let resolve;
      const v=await view(data,()=>new Promise(done=>resolve=done));
      v.channel().onclick();
      const pending=v.get(op).onclick();
      assert.equal(v.calls.length,3);
      if(action==='Refresh') await v.get('Refresh').onclick();
      if(action==='filter') v.get('Show all').onclick();
      if(action==='hidden'){ v.doc.hidden=true; v.hooks.visibilitychange(); }
      if(action==='expiry') v.timers.at(-1).fn();
      if(action==='cancel') await v.get(op==='Saved packets'?'Back to recent':'Hide protocol').onclick();
      resolve(Response.json(op==='Saved packets'?{items,next:null}:detail));
      await pending;
      assert.doesNotMatch(v.strings(),/signed-data|malicious|Outgoing · notice|Checking saved packets|Checking access/);
    }
  }
});

test('missing or malformed records never leak raw fallback data or trigger automatic retries',async()=>{
  const {data,detail}=packetFixture();
  for(const bad of [null,{...detail,format:'unknown'},{...detail,digest:'invalid'},
    {...detail,packet:{sig:'signed-data',body:'malformed'}}]){
    const v=await view(data,()=>bad ? Response.json(bad) : new Response(null,{status:403}));
    await v.get('View protocol').onclick();
    assert.match(v.strings(),/details unavailable/);
    assert.doesNotMatch(v.strings(),/signed-data|malicious|Saved message/);
    assert.equal(v.calls.length,3);
    v.channel().onclick();
    await v.get('Saved packets').onclick();
    assert.match(v.strings(),/Saved packets unavailable/);
    assert.equal(v.calls.length,4);
  }
});

test('overview uses only minimal reads, escapes topics, filters locally and distinguishes delivery from a wake',async()=>{
  const v=await view(snapshot());
  assert.deepEqual(v.calls,[{op:'session',view:'activity'},{op:'activity'}]);
  assert.equal(v.get(title).tag,'bdi');
  assert.match(v.strings(),/Delivery accepted/);
  assert.match(v.strings(),/doesn’t prove a Dot woke/);
  assert.match(v.strings(),/Connection revoked/);
  v.channel().onclick();
  assert.doesNotMatch(v.strings(),/Connection revoked|Site connected/);
  assert.equal(v.channel()['aria-pressed'],'true');
  v.get('Show all').onclick();
  assert.match(v.strings(),/Connection revoked/);
  const filter=v.filter();
  filter.value='permission'; filter.onchange();
  assert.match(v.strings(),/Connection revoked/);
  assert.doesNotMatch(v.strings(),/Site connected/);
  v.get('Show all').onclick();
  assert.equal(filter.value,'');
  assert.match(v.strings(),/Site connected/);
  assert.equal(v.calls.length,2);
});
test('a software report is informational and receipt direction remains separate from delivery and local opt-in',async()=>{
  for(const direction of ['incoming','outgoing']){
    const data=snapshot(),channel=data.channels[0];
    channel.peerSoftware={version:'0.9.1',at:data.asOf-60000};
    channel.agentRead={at:data.asOf-120000,direction};
    channel.readReceipts=direction==='outgoing';
    const v=await view(data);
    assert.ok(v.get('Peer reports v0.9.1'));
    const times=v.all().filter(n=>n.className==='peer-report').map(n=>n.children.find(c=>c.tag==='time')?.dateTime);
    assert.deepEqual(times,[channel.peerSoftware.at,channel.agentRead.at].map(ms=>new Date(ms).toISOString()));
    assert.ok(v.get('Delivery accepted'));
    assert.ok(v.get(direction==='incoming'?'Last read receipt from peer Dot':'Last read receipt sent by your Dot'));
    assert.ok(v.get('Send Dot read receipts · '+(channel.readReceipts?'On':'Off')));
    assert.match(v.strings(),/Human viewing and file inspection remain unknown/);
    assert.ok(!v.all().some(n=>n.tag==='a'||n.tag==='input'));
    assert.deepEqual(v.calls,[{op:'session',view:'activity'},{op:'activity'}]);
  }
  const absent=await view(snapshot());
  assert.ok(absent.get('Peer version unknown'));
  assert.ok(absent.get('Send Dot read receipts · Off'));
  assert.doesNotMatch(absent.strings(),/Last read receipt|unread/i);
  for(const [version,direction,delta] of [['<img onerror="unsafe">','human',0],['0.9.1','incoming',1],
    ['00.9.1','peer',0],['9.1','incoming',Infinity]]){
    const data=snapshot(),at=data.asOf+delta;
    data.channels[0].peerSoftware={version,at};
    data.channels[0].agentRead={direction,at};
    const v=await view(data);
    assert.ok(v.get('Peer version unknown'));
    assert.doesNotMatch(v.strings(),/Peer reports|unsafe|Last read receipt/);
  }
  const waiting=snapshot();
  Object.assign(waiting.channels[0],{status:'pending',peerSoftware:{version:'0.9.1',at:waiting.asOf}});
  const pending=await view(waiting);
  assert.ok(pending.get('Peer reports v0.9.1'));
  assert.doesNotMatch(pending.strings(),/Last read receipt|Send Dot read receipts/);
  const other=snapshot();
  other.channels.shift();
  Object.assign(other.channels[0],{peerSoftware:{version:'0.9.1',at:other.asOf},
    agentRead:{direction:'incoming',at:other.asOf},readReceipts:true});
  assert.doesNotMatch((await view(other)).strings(),/Peer reports|Last read receipt|Send Dot read receipts/);
});

test('only an agent.read request denotes a Dot acknowledgment, while its .ok response confirms receipt acceptance',async()=>{
  for(const [kind,direction,explanation] of [
    ['agent.read','incoming','The peer Dot acknowledged reading this message.'],
    ['agent.read','outgoing','Your Dot acknowledged reading this message.'],
    ['agent.read.ok','incoming','The peer Site accepted your Dot’s read receipt.'],
    ['agent.read.ok','outgoing','Your Site accepted the peer Dot’s read receipt.']
  ]){
    const {data,detail,ref}=packetFixture();
    const message=uid(),body=JSON.stringify({kind,data:{message,peer:uid(),room:uid(),channel:uid()}});
    const v=await view(data,()=>Response.json({...detail,kind,direction,packet:{body,sig:'synthetic'},saved:null}));
    assert.ok(!v.strings().includes(explanation));
    await v.get('View protocol').onclick();
    assert.deepEqual(v.calls.slice(2),[{op:'protocol_detail',ref}]);
    assert.ok(v.strings().includes(explanation));
    assert.equal(v.get(body).tag,'pre');
    if(kind==='agent.read.ok')assert.doesNotMatch(v.strings(),/acknowledged reading this message/);
    await v.get('Hide protocol').onclick();
    assert.ok(!v.strings().includes(explanation));
  }
});

test('activity clears on access loss, old snapshots, a hidden page and expiry and reloads after return',async()=>{
  const v=await view(snapshot());
  const jump=v.get('Event log ↓');
  v.change(null);
  await v.get('Refresh').onclick();
  assert.ok(!v.get(title));
  assert.equal(jump.onclick,null);
  assert.match(v.strings(),/unavailable/);
  v.change(snapshot(Date.now()-400000));
  await v.get('Refresh').onclick();
  assert.ok(!v.get(title));
  const current=snapshot();
  current.channels[0].expiresAt=Date.now()+15000;
  current.channels[0].durable=false;
  v.change(current);
  await v.get('Refresh').onclick();
  assert.ok(v.get(title));
  const timer=v.timers.at(-1);
  assert.ok(timer.ms>0 && timer.ms<=15000);
  timer.fn();
  assert.ok(!v.get(title));
  await v.get('Refresh').onclick();
  v.doc.hidden=true;
  v.hooks.visibilitychange();
  assert.ok(!v.get(title));
  v.doc.hidden=false;
  v.change({asOf:Date.now(),channels:[],events:[]});
  await v.hooks.visibilitychange();
  assert.match(v.strings(),/No direct channels yet/);
  assert.match(v.strings(),/No recent events/);
  assert.ok(!v.get(title));
});


test("a slow local clock never extends snapshot or permission display",async()=>{
  const data=snapshot(Date.now()+240000);
  data.channels[0].durable=false;
  data.channels[0].expiresAt=data.asOf+20000;
  const v=await view(data);
  assert.ok(v.timers[0].ms<=20000);
});

test('only active durable connections show a known transport, with automatic upgrade guidance',async()=>{
  const data=snapshot(), row=data.channels[0];
  for (const [mode,label] of [['legacy','Legacy'],['available','Upgrade available'],
    ['upgrading','Upgrading'],['p2p','Peer-to-peer']]) {
    row.transport=mode;
    const v=await view(data);
    assert.equal(v.get(label).tag,'strong');
    assert.equal(v.calls.length,2);
    if (mode==='available') assert.match(v.strings(),/Switches automatically/);
  }
  for (const changes of [{durable:false},{status:'closed'},{status:'unverified'},{status:'expired'},
    {status:'pending'},{status:'revoked'},{transport:'__proto__'},{transport:'<img onerror=run()>'}]) {
    const base=snapshot();
    Object.assign(base.channels[0],{transport:'p2p'},changes);
    assert.doesNotMatch((await view(base)).strings(),/Peer-to-peer|__proto__|onerror=run/);
  }
});

const selector='opaque-history-selector';
function withHistory(data=snapshot(),capacity=null){
  data.channels[0].history={selector,capacity};
  return data;
}
function editLimit(v,label='No message limit'){
  v.channel().onclick();
  const toggle=v.get('History limit · '+label);
  assert.equal(toggle['aria-expanded'],'false');
  toggle.onclick();
  const get=type=>v.all().find(n=>n.tag==='input' && n.type===type);
  const check=get('checkbox'), field=get('text');
  return {toggle,check,field,change:async value=>{
    check.checked=value!==null;
    check.onchange();
    if(value!==null) {field.value=String(value);field.oninput();}
    return v.get('Review change').onclick();
  }};
}
const review={capacity:null,proposed:2,count:5,evict:3,revision:'sample-revision',enabled:true};

test('review a per-channel limit before deleting oldest messages and packets, then refresh once',async()=>{
  const data=withHistory();
  let resolve;
  const v=await view(data,args=>args.op==='history_limit' ? Response.json(review) : new Promise(done=>resolve=done));
  assert.ok(v.get('History · No message limit'));
  assert.ok(!v.get('Review change'));
  assert.ok(!v.get('Saved packets') || v.get('Saved packets').hidden);
  const editor=editLimit(v);
  assert.equal(editor.check.checked,false);
  assert.equal(v.calls.length,2);
  assert.doesNotMatch(v.strings(),/opaque-history-selector/);
  for(const value of [null,'','0','-1','1.5','1e4','100001','0xF','2,000']){
    await editor.change(value);
    assert.match(v.strings(),value===null ? /current setting/ : /whole number/);
    assert.equal(v.calls.length,2);
  }
  await editor.change(2);
  assert.deepEqual(v.calls.at(-1),{op:'history_limit',selector,capacity:2});
  assert.match(v.strings(),/oldest 3 messages.*linked protocol records.*Independently saved originals are kept/);
  const canceled=v.get('Delete 3 messages and save');
  v.get('Cancel').onclick();
  await canceled.onclick();
  assert.equal(v.calls.length,3);
  assert.equal(editor.toggle['aria-expanded'],'false');
  editor.toggle.onclick();
  await editor.change(2);
  const apply=v.get('Delete 3 messages and save');
  const saving=apply.onclick();
  await apply.onclick();
  assert.equal(apply.disabled,true);
  assert.equal(v.calls.length,5);
  assert.deepEqual(v.calls.at(-1),{op:'set_history_limit',selector,capacity:2,revision:review.revision,confirmEviction:true});
  v.change(withHistory(snapshot(),2));
  resolve(Response.json({capacity:2,count:2,evicted:3,enabled:true}));
  await saving;
  assert.deepEqual(v.calls.at(-1),{op:'activity'});
  assert.equal(v.calls.length,6);
  assert.ok(v.get('History · Keep the latest 2 messages'));
  assert.equal(v.channel()['aria-pressed'],'true');
  assert.match(v.strings(),/History limit saved.*Removed 3 messages/);
  assert.ok(!v.get('Delete 3 messages and save'));
});

test('removing the cap and setting either boundary keep paused saving paused',async()=>{
  for(const capacity of [null,1,100000]){
    const data=withHistory(snapshot(),5);
    const v=await view(data,args=>{
      if(args.op==='history_limit')return Response.json({...review,capacity:5,count:1,evict:0,enabled:false,proposed:capacity});
      data.channels[0].history.capacity=capacity;
      return Response.json({capacity,count:1,evicted:0,enabled:false});
    });
    const editor=editLimit(v,'Keep the latest 5 messages');
    assert.equal(editor.check.checked,true);
    assert.equal(editor.field.value,'5');
    await editor.change(capacity);
    assert.match(v.strings(),/Saving will stay paused/);
    assert.equal(v.calls.length,3);
    await v.get('Save limit').onclick();
    assert.deepEqual(v.calls.slice(2),[{op:'history_limit',selector,capacity},
      {op:'set_history_limit',selector,capacity,revision:review.revision,confirmEviction:false},{op:'activity'}]);
    assert.match(v.strings(),/History limit saved/);
    if(capacity===null)assert.ok(v.get('History · No message limit'));
  }
});

test('stale or inaccurate history previews cannot be applied or automatically retried',async()=>{
  for(const bad of [{evict:0},{proposed:3},{count:5.5},{revision:''},{capacity:4},null]){
    const v=await view(withHistory(),args=>bad ? Response.json({...review,...bad}) :
      args.op==='history_limit' ? Response.json(review) : Response.json({error:'history_changed'},{status:409}));
    const editor=editLimit(v);
    await editor.change(2);
    if(!bad){
      const apply=v.get('Delete 3 messages and save');
      await apply.onclick();
      await apply.onclick();
    }
    assert.ok(!v.get('Delete 3 messages and save'));
    assert.match(v.strings(),/Change unconfirmed.*Refresh and review/);
    assert.equal(v.calls.length,bad?3:4);
  }
});

test('late review responses are dropped after an edit, channel switch, refresh, expiry or page hide',async()=>{
  for(const action of ['edit','switch','refresh','expire','hide']){
    let resolve;
    const v=await view(withHistory(),()=>new Promise(done=>resolve=done));
    const editor=editLimit(v);
    const pending=editor.change(2);
    if(action==='edit'){editor.field.value='1';editor.field.oninput();}
    if(action==='switch')v.all().filter(n=>n.className==='channel')[1].onclick();
    if(action==='refresh')await v.get('Refresh').onclick();
    if(action==='expire')v.timers.at(-1).fn();
    if(action==='hide'){v.doc.hidden=true;v.hooks.visibilitychange();}
    resolve(Response.json(review));
    await pending;
    assert.ok(!v.get('Delete 3 messages and save'));
    assert.ok(!v.calls.some(a=>a.op==='set_history_limit'));
  }
});

test('the protocol inspector opens one saved message and the conversation links back to its exact packet',async()=>{
  const {data,detail,ref}=packetFixture(),message='1c4e5137-3e59-46ea-9e97-721ea4c17de1';
  detail.saved.message=message;
  const {at,direction,kind}=detail;
  const v=await view(withHistory(data),args=>{
    if(args.op==='protocol_detail')return Response.json(detail);
    if(args.op==='message_protocol')return Response.json({items:[{kind,at,direction,ref}],next:null});
    return Response.json({items:[{message,at,direction,text:'Synthetic message'}],enabled:true,count:1,next:null});
  });
  assert.equal(v.calls.length,2);
  await v.get('View protocol').onclick();
  assert.equal(v.calls.length,3);
  v.get('View saved message').onclick();
  await new Promise(done=>setImmediate(done));
  assert.deepEqual(v.calls.at(-1),{op:'conversation_history',selector,message});
  assert.ok(v.get('Back to conversation'));
  assert.equal(v.get('Synthetic message').tag,'bdi');
  assert.ok(!v.get('signed-data'));
  await v.get('Back to conversation').onclick();
  assert.deepEqual(v.calls.at(-1),{op:'conversation_history',selector,limit:20});
  await v.get('Inspect').onclick();
  assert.deepEqual(v.calls.at(-1),{op:'message_protocol',selector,message});
  await v.get(kind).onclick();
  assert.deepEqual(v.calls.at(-1),{op:'protocol_detail',ref});
  assert.equal(v.get('signed-data').tag,'pre');
  v.get('Show all').onclick();
  assert.ok(!v.get('signed-data'));
  assert.ok(!v.get('Synthetic message'));
});

test('the profile panel mounts once per owner snapshot and clears when hidden',async()=>{
  const data=withHistory();
  data.identity={name:'Birch',avatar:null,invite:{active:false,singleUse:false,revision:null,pending:false}};
  data.channels[0].history.storageLimited=true;
  const v=await view(data);
  assert.equal(v.get('Birch').tag,'bdi');
  assert.ok(v.get('Storage limit reached. Check available space.'));
  v.channel().onclick();
  v.get('Show all').onclick();
  assert.equal(v.all().filter(n=>n.textContent==='Invite').length,1);
  v.get('Invite').onclick();
  assert.ok(v.get('Create link'));
  assert.equal(v.calls.length,2);
  v.doc.hidden=true;
  v.hooks.visibilitychange();
  assert.ok(!v.get('Birch'));
  assert.ok(!v.get('Create link'));
});

test('standalone offline preview exercises the synthetic link, chat, file, packet and rolling history paths',async t=>{
  const {execFileSync}=await import('node:child_process');
  const {readFileSync,mkdtempSync,rmSync}=await import('node:fs');
  const {join}=await import('node:path');
  const {tmpdir}=await import('node:os');
  const {createHash}=await import('node:crypto');
  const dir=mkdtempSync(join(tmpdir(),'synthetic-dashboard-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const output=join(dir,'preview.html');
  execFileSync(process.execPath,['scripts/preview-activity.mjs',output]);
  const html=readFileSync(output,'utf8');
  const source=html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
  const styles=html.match(/<style>([\s\S]*?)<\/style>/)[1];
  const hash=text=>"'sha256-"+createHash('sha256').update(text).digest('base64')+"'";
  assert.ok(html.includes("connect-src 'none'"));
  assert.ok(html.includes('script-src '+hash(source)));
  assert.ok(html.includes('style-src '+hash(styles)));
  assert.doesNotMatch(html,/\bfetch\s*\(|chatgpt\.site/);
  const v=await view(null,null,source);
  assert.ok(v.get('Birch'));
  v.get('Invite').onclick();
  await v.get('Create link').onclick();
  const link=v.all().find(n=>n.tag==='textarea');
  assert.match(link.value,/^https:\/\/dot\.birch\.example\/invite#[a-z]{43}\.[0-9]{64}$/);
  await v.get('Copy link').onclick();
  assert.ok(v.get('Preview · Copy simulated'));
  const first=link.value;
  v.get('Reset link').onclick();
  assert.match(v.strings(),/cancels all pending requests/);
  await v.get('Replace link').onclick();
  const replacement=v.all().find(n=>n.tag==='textarea');
  assert.ok(replacement.value && replacement.value!==first);
  v.get('Revoke link').onclick();
  assert.match(v.strings(),/cancels all pending requests/);
  await v.get('Confirm revocation').onclick();
  assert.equal(link.value,'');
  assert.equal(replacement.value,'');
  assert.ok(v.get('Invite link revoked.'));
  v.get('Edit profile').onclick();
  v.all().find(n=>n.tag==='input' && n.type==='text').value='Rowan';
  await v.get('Save profile').onclick();
  assert.ok(v.get('Rowan'));
  v.channel().onclick();
  await v.get('View history').onclick();
  const messages=()=>v.all().filter(n=>n.className==='hist-body');
  assert.equal(messages().length,7);
  assert.equal(messages()[0].textContent,'How about a walk by the lake?');
  assert.ok(v.get('Original expired'));
  assert.ok(v.get('Saved original'));
  assert.ok(v.get('Peer Dot acknowledged reading'));
  assert.ok(v.get('Your Dot sent a read receipt'));
  assert.ok(v.get('Last read receipt from peer Dot'));
  assert.ok(v.get('Send Dot read receipts · On') && v.get('Send Dot read receipts · Off'));
  assert.match(v.strings(),/Peer reports v\d+\.\d+\.\d+/);
  assert.ok(v.get('Peer version unknown'));
  await v.get('Preview').onclick();
  assert.ok(v.all().some(n=>n.tag==='img' && n.src.startsWith('blob:')));
  await v.get('Hide preview').onclick();
  const search=v.all().find(n=>n.tag==='input' && n.type==='search');
  search.value='marker';
  await v.get('Search').onclick();
  assert.equal(messages().length,1);
  await v.get('Inspect').onclick();
  await v.get('notice').onclick();
  assert.ok(v.get('synthetic-preview-only'));
  v.get('Hide history').onclick();
  await v.get('View protocol').onclick();
  v.get('View saved message').onclick();
  await new Promise(done=>setImmediate(done));
  assert.equal(messages().length,1);
  await v.get('Inspect').onclick();
  await v.get('agent.read').onclick();
  assert.match(v.strings(),/peer Dot acknowledged reading this message/);
  const packet=JSON.parse(v.all().find(n=>n.tag==='pre' && n.textContent.includes('"agent.read"')).textContent);
  assert.deepEqual(Object.keys(packet.data).sort(),['channel','message','peer','room']);
  assert.ok(!JSON.stringify(packet).includes(messages()[0].textContent));
  await v.get('agent.read.ok').onclick();
  assert.match(v.strings(),/Your Site accepted the peer Dot’s read receipt/);
  await v.get('Back to conversation').onclick();
  assert.equal(messages().length,7);
  v.get('Show all').onclick();
  const editor=editLimit(v);
  await editor.change(3);
  await v.get('Delete 4 messages and save').onclick();
  await v.get('View history').onclick();
  assert.equal(messages().length,3);
  assert.equal(messages()[0].textContent,'Look for this trail marker.');
  assert.equal(v.calls.length,0);
});

// Snapshot the sealed state projection in both directions without invoking a peer.
test('transport badges require current pins and grants; private migration records stay local',async()=>{
  const now=Date.now(), site='https://test.apricot.chatgpt.site';
  const pub='synthetic-demo-key', fingerprint=await hash(pub);
  for (const guest of [false,true]) {
    const s={owner:'demo',directOnly:true,key:{kid:'local-demo-key'},allowed:[site],rooms:[],links:[],audit:[]};
    const room=uid(), peer=uid(), channel=uid(), ticket=uid();
    const access={durable:true,exp:null,scope:'post'};
    const row=guest ? {id:uid(),direct:true,host:site,peer,room,pub,fingerprint,grant:{topic:title,...access}} :
      {id:room,title,direct:{site,fingerprint},members:[{id:peer,kind:'dot',status:'active',site,pub,fingerprint,...access}]};
    (guest ? s.links : s.rooms).push(row);
    row.connection={room,peer,title,site,channel,scope:'post',state:'active',key:s.key.kid,
      fingerprint,local:guest?ticket:channel,other:guest?channel:ticket};
    row.dialog={channel,ticket,binding:grantBinding(s,row,now)};
    const read=()=>ownerActivity(s,s.owner,now);
    const mode=async()=>(await read()).channels[0].transport;
    assert.equal(await mode(),'legacy');
    row.compatibility={at:now,fingerprint,features:['p2p']};
    assert.equal(await mode(),'available');
    row.compatibility.at=now-86400000;
    assert.equal(await mode(),'legacy');
    row.dialog.peer={phase:'prepared',epoch:'internal-epoch',log:['no-preview'],
      base:{count:0,last:null,lastFrom:null},sent:0,received:0,confirmed:false};
    row.dialog.binding.localKey='p2p:'+s.key.kid;
    row.dialog.pending={text:'unsent-text',attachment:'file-ticket'};
    assert.equal(await mode(),'upgrading');
    row.dialog.peer.phase='active';
    row.dialog.peer.confirmed=true;
    const audit=(action,age)=>({action,room:row.id,subject:'private-id',at:now-age});
    s.audit=[audit('peer_delivered',5),audit('peer_delivered',10),audit('transport_active',20),
      audit('transport_prepared',30),audit('accepted/200',50)];
    const before=structuredClone(s);
    const projection=await read();
    assert.equal(projection.channels[0].transport,'p2p');
    assert.deepEqual(projection.channels[0].delivery,{outcome:'accepted',at:now-5});
    assert.deepEqual(projection.events.map(e=>e.label),['Peer Site accepted delivery',
      'Peer-to-peer activated','Peer-to-peer upgrade started','Delivery accepted']);
    const serialized=JSON.stringify(projection);
    assert.doesNotMatch(serialized,/internal-epoch|no-preview|private-id|synthetic-demo-key|unsent-text|file-ticket/);
    for (const id of [room,peer,fingerprint,channel,ticket,s.key.kid]) assert.ok(!serialized.includes(id));
    const rendered=await view(projection);
    assert.ok(rendered.get('Peer-to-peer'));
    assert.doesNotMatch(rendered.strings(),/internal-epoch|no-preview|private-id|synthetic-demo-key|unsent-text|file-ticket/);
    assert.deepEqual(s,before);
    s.audit=s.audit.slice(2);
    assert.equal((await read()).channels[0].delivery,null);
    row.connection.fingerprint='changed';
    assert.equal(await mode(),undefined);
    row.connection.fingerprint=fingerprint;
    row.connection.state='revoked';
    assert.equal(await mode(),undefined);
  }
});
