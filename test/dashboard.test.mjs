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
      querySelector(selector) {
        if (selector!=='.dot-face img') return null;
        return children.find(n=>n.tag==='img' && this.className==='dot-face') ||
          children.map(n=>n.querySelector?.(selector)).find(Boolean);
      },
      focus(){this.focused=true;},
      replaceChildren(...nodes) { children.splice(0,children.length,...nodes); },
      setAttribute(k,v){this[k]=v;},insertBefore(){},
      set innerHTML(s){assert.fail('untrusted HTML')}, textContent:''};
  }
  const icons=new Set();
  const doc={createElement:node,querySelector:k=>selectors[k]??=node(k),
    head:{append(icon){icons.add(icon);icon.remove=()=>icons.delete(icon);}},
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
      'conversation_history','message_protocol','site_identity','access_detail','incoming_settings','set_incoming',
      'connection_settings','set_connection_instructions','set_sharing'].includes(args.op)) return query(args);
    assert.deepEqual(args,{op:'activity'});
    return response === null ? new Response(null,{status:403}) : Response.json(response);
  }, (fn,ms)=>{timers.push({fn,ms});return timers.length},()=>{});
  const collect=n=>[n,...n.children.flatMap(collect)];
  const all=()=>Object.values(selectors).flatMap(collect);
  const strings=()=>all().filter(x=>!x.hidden).map(n=>n.textContent).join(' ');
  const get=label=>all().find(n=>n.textContent===label);
  return {calls,doc,hooks,timers,strings,get,all,icons,change:d=>response=d,
    reload:()=>hooks.pageshow({persisted:true}),
    filter:()=>all().find(n=>n.className==='filter-events'),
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
  assert.equal(v.get('View protocol'),undefined);
  v.get('Site activity').onclick();
  assert.equal(v.all().filter(n=>n.textContent==='View protocol').length,1);
  assert.match(v.strings(),/Older events/);
  assert.ok(!v.strings().includes(ref));
  const filter=v.filter();
  filter.value='protocol'; filter.onchange();
  assert.ok(!v.get('Connection revoked'));
  assert.equal(v.calls.length,2);
  const btn=v.get('View protocol');
  assert.equal(btn['aria-expanded'],'false');
  assert.equal(btn['aria-label'],'View protocol');
  await btn.onclick();
  assert.deepEqual(v.calls.at(-1),{op:'protocol_detail',ref});
  assert.equal(btn['aria-expanded'],'true');
  assert.equal(btn['aria-label'],'Hide protocol');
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
  assert.equal(v.get('Saved packets'),undefined);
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
      if(action==='Refresh') await v.reload();
      if(action==='filter') v.get('Site activity').onclick();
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
    v.get('Site activity').onclick();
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
  assert.doesNotMatch(v.strings(),/Refresh|Manage access|Delivery accepted|Event log|Revoke access/);
  assert.equal(v.channel()['aria-expanded'],'false');
  v.get('Site activity').onclick();
  assert.match(v.strings(),/Delivery accepted/);
  assert.match(v.strings(),/doesn’t prove a Dot woke/);
  assert.match(v.strings(),/Connection revoked/);
  v.channel().onclick();
  assert.doesNotMatch(v.strings(),/Connection revoked|Site connected/);
  assert.equal(v.channel()['aria-expanded'],'true');
  v.get('Site activity').onclick();
  assert.match(v.strings(),/Connection revoked/);
  const filter=v.filter();
  filter.value='permission'; filter.onchange();
  assert.match(v.strings(),/Connection revoked/);
  assert.doesNotMatch(v.strings(),/Site connected/);
  filter.value='';filter.onchange();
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
    assert.ok(v.get('v0.9.1'));
    assert.doesNotMatch(v.strings(),/Peer reports|receipt|Delivery accepted/);
    v.channel().onclick();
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
  assert.ok(!absent.get('Version unknown'));
  absent.channel().onclick();
  assert.ok(absent.get('Version unknown'));
  assert.ok(absent.get('Send Dot read receipts · Off'));
  assert.doesNotMatch(absent.strings(),/Last read receipt|unread/i);
  for(const [version,direction,delta] of [['<img onerror="unsafe">','human',0],['0.9.1','incoming',1],
    ['00.9.1','peer',0],['9.1','incoming',Infinity]]){
    const data=snapshot(),at=data.asOf+delta;
    data.channels[0].peerSoftware={version,at};
    data.channels[0].agentRead={direction,at};
    const v=await view(data);
    assert.ok(!v.get('Version unknown'));
    v.channel().onclick();
    assert.ok(v.get('Version unknown'));
    assert.doesNotMatch(v.strings(),/Peer reports|unsafe|Last read receipt/);
  }
  const waiting=snapshot();
  Object.assign(waiting.channels[0],{status:'pending',peerSoftware:{version:'0.9.1',at:waiting.asOf}});
  const pending=await view(waiting);
  pending.channel().onclick();
  assert.ok(pending.get('Peer reports v0.9.1'));
  assert.doesNotMatch(pending.strings(),/Last read receipt|Send Dot read receipts/);
  const other=snapshot();
  other.channels.shift();
  Object.assign(other.channels[0],{peerSoftware:{version:'0.9.1',at:other.asOf},
    agentRead:{direction:'incoming',at:other.asOf},readReceipts:true});
  const stale=await view(other);stale.channel().onclick();
  assert.doesNotMatch(stale.strings(),/Peer reports|Last read receipt|Send Dot read receipts/);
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
    v.channel().onclick();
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
  const jump=v.get('Site activity');
  v.change(null);
  await v.reload();
  assert.ok(!v.get(title));
  jump.onclick();
  assert.ok(!v.get('Event log'));
  assert.match(v.strings(),/unavailable/);
  v.change(snapshot(Date.now()-400000));
  await v.reload();
  assert.ok(!v.get(title));
  const current=snapshot();
  current.channels[0].expiresAt=Date.now()+15000;
  current.channels[0].durable=false;
  v.change(current);
  await v.reload();
  assert.ok(v.get(title));
  const timer=v.timers.at(-1);
  assert.ok(timer.ms>0 && timer.ms<=15000);
  timer.fn();
  assert.ok(!v.get(title));
  await v.reload();
  v.doc.hidden=true;
  v.hooks.visibilitychange();
  assert.ok(!v.get(title));
  v.doc.hidden=false;
  v.change({asOf:Date.now(),channels:[],events:[]});
  await v.hooks.visibilitychange();
  assert.match(v.strings(),/No direct channels yet/);
  v.get('Site activity').onclick();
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
    v.channel().onclick();
    assert.equal(v.get(label).tag,'strong');
    assert.equal(v.calls.length,2);
    if (mode==='available') assert.match(v.strings(),/Switches automatically/);
  }
  for (const changes of [{durable:false},{status:'closed'},{status:'unverified'},{status:'expired'},
    {status:'pending'},{status:'revoked'},{transport:'__proto__'},{transport:'<img onerror=run()>'}]) {
    const base=snapshot();
    Object.assign(base.channels[0],{transport:'p2p'},changes);
    const v=await view(base); v.channel().onclick();
    assert.doesNotMatch(v.strings(),/Peer-to-peer|__proto__|onerror=run/);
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
  assert.ok(!v.get('History limit · No message limit'));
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
  assert.ok(v.get('History limit · Keep the latest 2 messages'));
  assert.equal(v.channel()['aria-expanded'],'true');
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
    if(capacity===null)assert.ok(v.get('History limit · No message limit'));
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
    if(action==='refresh')await v.reload();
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
  v.get('Site activity').onclick();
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
  v.get('Site activity').onclick();
  assert.ok(!v.get('signed-data'));
  assert.ok(!v.get('Synthetic message'));
});

test('the profile panel mounts once per owner snapshot and clears when hidden',async()=>{
  const data=withHistory();
  data.identity={name:'Birch',avatar:null,invite:{active:false,singleUse:false,revision:null,pending:false}};
  data.channels[0].history.storageLimited=true;
  const v=await view(data);
  assert.equal(v.get('Birch').tag,'bdi');
  v.channel().onclick();
  assert.ok(v.get('Storage limit reached. Check available space.'));
  v.get('Site activity').onclick();
  assert.equal(v.all().filter(n=>n.textContent==='Create link').length,1);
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
  assert.equal(v.icons.size,1);
  assert.equal(v.get('Event log'),undefined);
  const link=v.all().find(n=>n.className==='dot-url');
  assert.match(link.value,/^https:\/\/dot\.birch\.example\/invite\/[a-z]{43}#[a-z]{43}\.[0-9]{64}$/);
  await v.get('Copy').onclick();
  assert.ok(v.get('Preview · Copy simulated'));
  const first=link.value;
  v.get('…').onclick();
  v.get('Reset link').onclick();
  assert.match(v.strings(),/cancels all pending requests/);
  await v.get('Replace link').onclick();
  const replacement=v.all().find(n=>n.className==='dot-url');
  assert.ok(replacement.value && replacement.value!==first);
  v.get('…').onclick();
  v.get('Revoke link').onclick();
  assert.match(v.strings(),/cancels all pending requests/);
  await v.get('Confirm revocation').onclick();
  assert.equal(link.value,'');
  assert.equal(replacement.value,'');
  assert.ok(v.get('Invite link revoked.'));
  v.get('…').onclick();
  v.get('Sync with my Dot').onclick();
  await v.get('Copy prompt').onclick();
  assert.ok(v.get('Preview · Prompt copy simulated'));
  v.get('Cancel').onclick();
  assert.ok(v.get('Clear profile'));
  v.get('…').onclick();
  assert.ok(v.get('Birch'));
  await v.get('Incoming messages').onclick();
  v.get('Edit instructions').onclick();
  v.all().find(n=>n.tag==='textarea').value='Summarize any changes.';
  await v.get('Save instructions').onclick();
  assert.ok(v.get('Summarize any changes.'));
  await v.get('Reset to default').onclick();
  assert.match(v.strings(),/Promptly tell me privately/);
  await v.get('Incoming messages').onclick();
  await v.get('Your Site and fingerprint').onclick();
  assert.ok(v.get('https://dot.birch.example'));
  await v.get('Your Site and fingerprint').onclick();
  assert.ok(!v.get('https://dot.birch.example'));
  v.all().filter(n=>n.className==='channel')[1].onclick();
  assert.ok(v.get('Send Dot read receipts · Off'));
  assert.ok(v.get('Version unknown'));
  v.channel().onclick();
  await v.get('Permissions').onclick();
  assert.equal(v.get('Permissions')['aria-label'],'Permissions');
  assert.ok(v.get('Connection instructions'));
  v.get('Add rule').onclick();
  v.all().find(n=>n.tag==='textarea').value='Share only the selected trail.';
  v.get('Review sharing').onclick();
  await v.get('Approve sharing').onclick();
  assert.ok(v.get('Share only the selected trail.'));
  v.get('Revoke sharing').onclick();
  await v.get('Confirm removal').onclick();
  assert.ok(!v.get('Share only the selected trail.'));
  v.get('Revoke access').onclick();
  assert.ok(v.get('Confirm revocation'));
  v.get('Cancel').onclick();
  assert.ok(!v.get('Confirm revocation'));
  assert.equal(v.get('Revoke access').hidden,false);
  assert.ok(v.get('a'.repeat(64)));
  await v.get('Permissions').onclick();
  await v.get('View history').onclick();
  const messages=()=>v.all().filter(n=>n.className==='hist-body');
  assert.equal(messages().length,7);
  assert.equal(messages()[0].textContent,'How about a walk by the lake?');
  assert.ok(v.get('Original expired'));
  assert.ok(v.get('Saved original'));
  assert.ok(v.get('Peer Dot acknowledged reading'));
  assert.ok(v.get('Your Dot sent a read receipt'));
  assert.ok(v.get('Last read receipt from peer Dot'));
  assert.ok(v.get('Send Dot read receipts · On') && !v.get('Send Dot read receipts · Off'));
  assert.match(v.strings(),/Peer reports v\d+\.\d+\.\d+/);
  assert.ok(!v.get('Version unknown'));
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
  v.get('Site activity').onclick();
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
    rendered.channel().onclick();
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

test('opening permissions is an explicit, exact-row read and Escape clears a late response',async()=>{
  const data=withHistory();
  data.channels[1]={...data.channels[0],history:{selector:'another-row'}};
  let resolve;
  const v=await view(data,()=>new Promise(done=>resolve=done));
  const channel=v.channel();
  const panel=v.all().find(n=>n.id===channel['aria-controls']);
  assert.equal(channel.tag,'button');
  assert.equal(panel.hidden,true);
  assert.equal(panel['aria-labelledby'],channel.id);
  channel.onclick();
  assert.equal(panel.hidden,false);
  assert.equal(v.calls.length,2);
  const pending=v.get('Permissions').onclick();
  assert.deepEqual(v.calls.at(-1),{op:'access_detail',selector});
  let stopped=false;
  panel.onkeydown({key:'Escape',preventDefault(){stopped=true;}});
  assert.equal(stopped,true);
  assert.equal(panel.hidden,true);
  assert.equal(channel.focused,true);
  assert.equal(channel['aria-expanded'],'false');
  v.all().filter(n=>n.className==='channel')[1].onclick();
  resolve(Response.json({row:{id:'first',direct:true,peer:'demo',host:'inert.example',fingerprint:'mock',
    connection:{state:'active'},sharing:{policy:'do not leak'}},host:false,subscribed:true}));
  await pending;
  assert.doesNotMatch(v.strings(),/do not leak|Revoke access|inert.example/);
  assert.equal(v.calls.length,3);
});

test('the favicon follows the validated owner avatar and is removed on hide, expiry, sign-out or owner loss',async()=>{
  const data=snapshot();
  const avatar='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  data.identity={name:'Birch',avatar,invite:{active:false,singleUse:false,revision:null,pending:false}};
  for(const action of ['hidden','pagehide','expired','401','403']){
    const v=await view(data,()=>Response.json({error:'owner_required'},{status:Number(action)}));
    assert.equal(v.icons.size,1);
    const [icon]=v.icons;
    assert.equal(icon.rel,'icon');
    assert.equal(icon.href,'data:image/png;base64,'+avatar);
    if(action==='hidden'){v.doc.hidden=true;v.hooks.visibilitychange();}
    else if(action==='pagehide')v.hooks.pagehide();
    else if(action==='expired')v.timers.at(-1).fn();
    else await v.get('Your Site and fingerprint').onclick();
    assert.equal(v.icons.size,0);
    assert.ok(!v.get('Birch'));
    assert.ok(!v.get(title));
  }
  for (const bad of ['https://private.invalid/image.png','not base64','PHN2Zz4=',null]){
    data.identity.avatar=bad;
    assert.equal((await view(data)).icons.size,0);
  }
});

const guidance='Send a private note when something needs a decision.';
const site='https://test.apricot.chatgpt.site',pin='d'.repeat(64),audience='peer-local';
async function settingsPage({scope='post',durable=true,override,fail}={}) {
  const snapshotData=withHistory(), now=snapshotData.asOf;
  const grant={id:audience,status:'active',site,fingerprint:pin,scope,exp:durable?null:now+3600000};
  Object.assign(snapshotData.channels[0],{durable,scope,expiresAt:grant.exp});
  const row={id:'local-room',title,direct:{site,fingerprint:pin},members:[grant],mode:'all',
    connection:durable?{title,scope,state:'active',channel:'channel-0'}:undefined};
  const incoming={instructions:guidance,defaultInstructions:guidance,source:'default',revision:'none',updatedAt:null};
  const local={room:row.id,channel:durable?'channel-0':null,peer:audience,site,fingerprint:pin,
    scope,title,durable,expiresAt:grant.exp,instructions:'Suggest quiet outings.',source:'owner_chat',revision:'r-initial',
    updatedAt:now-3600000,canShare:durable,sharing:{active:false,policy:'',revision:'none',expiresAt:null},
    incoming,...override};
  let writes=0;
  const v=await view(snapshotData,async args=>{
    const error=fail?.(args);
    if(error)return error;
    const changed=()=>({revision:'v-'+(++writes),source:'owner_site',updatedAt:Date.now()});
    switch(args.op) {
      case 'access_detail': return Response.json({row,host:true,subscribed:true});
      case 'incoming_settings':return Response.json(incoming);
      case 'set_incoming':return Response.json(Object.assign(incoming,changed(),
        {instructions:args.instructions||guidance}));
      case 'connection_settings':return Response.json(local);
      case 'set_connection_instructions':return Response.json(Object.assign(local,changed(),{instructions:args.instructions}));
      case 'set_sharing': {
        local.sharing={policy:args.policy,active:!!args.policy,expiresAt:args.expiresAt,...changed()};
        return Response.json({revision:local.sharing.revision});
      }
      default: throw Error('Unexpected operation '+args.op);
    }
  });
  const edit=label=>v.all().find(x=>x.tag==='textarea' && x['aria-label']===label);
  const expiry=()=>v.all().find(x=>x.type==='datetime-local');
  return {...v,local,edit,expiry,permissions:async()=>{
    v.channel().onclick();
    await v.get('Permissions').onclick();
  }};
}

test('incoming settings stay private until opened, honor the 500 character limit and reset using the last revision',async()=>{
  const v=await settingsPage();
  assert.equal(v.calls.length,2);
  assert.doesNotMatch(v.strings(),/instructions|private note|sharing|quiet outings/i);
  const trigger=v.get('Incoming messages');
  assert.equal(trigger['aria-expanded'],'false');
  await trigger.onclick();
  assert.deepEqual(v.calls.at(-1),{op:'incoming_settings'});
  assert.ok(v.get(guidance));
  assert.equal(trigger['aria-expanded'],'true');
  assert.ok(!v.get('Reset to default'));
  v.get('Edit instructions').onclick();
  const field=v.edit('Instructions');
  assert.equal(field.value,guidance);
  assert.equal(field.maxLength,500);
  const save=v.get('Save instructions');
  for(const text of ['   ','q'.repeat(501)]){
    field.value=text;
    await save.onclick();
    assert.equal(v.calls.length,3);
  }
  const text='<img src=x> Tell me about time changes.';
  field.value=text;
  await Promise.all([save.onclick(),save.onclick()]);
  assert.deepEqual(v.calls.slice(3),[{op:'set_incoming',revision:'none',instructions:text}]);
  assert.equal(v.get(text).tag,'p');
  assert.equal(field.value,'');
  await v.get('Reset to default').onclick();
  assert.deepEqual(v.calls.at(-1),{op:'set_incoming',revision:'v-1',instructions:''});
  assert.ok(v.get(guidance));
  assert.ok(!v.get('Reset to default'));
  v.get('Edit instructions').onclick();
  const abandoned=v.edit('Instructions'),stale=v.get('Save instructions');
  await trigger.onclick();
  assert.equal(abandoned.value,'');
  assert.ok(!v.get(guidance));
  await stale.onclick();
  assert.equal(v.calls.length,5);
});

test('peer guidance changes only the pinned local context, independently of sharing and the Site-wide rule',async()=>{
  for(const scope of ['post','negotiate','read'])for(const durable of scope==='read'?[false]:[true,false]){
    const v=await settingsPage({scope,durable});
    await v.permissions();
    assert.deepEqual(v.calls.slice(2),[{op:'access_detail',selector},{op:'connection_settings',selector}]);
    assert.ok(v.get('Connection instructions'));
    if(scope==='read')assert.match(v.strings(),/notifications only/);
    assert.equal(!!v.get('Add rule'),durable);
    assert.ok(!v.get(guidance));
    v.get('Edit instructions').onclick();
    const field=v.edit('Instructions');
    assert.equal(field.value,'Suggest quiet outings.');
    field.value='Avoid noisy venues.';
    await v.get('Save instructions').onclick();
    const target={op:'set_connection_instructions',selector,peer:audience,fingerprint:pin};
    assert.deepEqual(v.calls.at(-1),{...target,revision:'r-initial',instructions:'Avoid noisy venues.'});
    assert.ok(v.get('Avoid noisy venues.'));
    await v.get('Clear instructions').onclick();
    assert.deepEqual(v.calls.at(-1),{...target,revision:'v-1',instructions:''});
    assert.ok(!v.get('Avoid noisy venues.'));
    assert.ok(!v.get('Clear instructions'));
    assert.equal(v.calls.length,6);
  }
});

test('sharing requires review of this exact peer, topic, rule and expiry, then rereads after approve and revoke',async()=>{
  const v=await settingsPage();
  await v.permissions();
  v.get('Add rule').onclick();
  const text='Only available meeting times. <script>never run</script>';
  const field=v.edit('What may your Dot share?');
  assert.equal(field.maxLength,500);
  field.value=text;
  const review=v.get('Review sharing');
  v.expiry().value='2001-10-11T11:30';
  review.onclick();
  assert.ok(!v.get('Approve sharing'));
  assert.match(v.strings(),/future local time/);
  const future=new Date();
  future.setFullYear(future.getFullYear()+1,5,15);
  future.setHours(14,0,0,0);
  v.expiry().value=future.getFullYear()+'-06-15T14:00';
  review.onclick();
  assert.equal(v.calls.length,4);
  assert.equal(v.get(text).tag,'p');
  assert.equal(v.all().filter(n=>n.textContent===text).length,1);
  assert.ok(!v.all().some(n=>n.tag==='script'));
  const card=v.all().find(n=>n.className==='setting-share');
  assert.ok([site,title,pin,text].every(t=>card.children.some(n=>n.textContent===t)));
  assert.match(v.strings(),/Expires /);
  const canceled=v.get('Approve sharing');
  v.get('Cancel').onclick();
  await canceled.onclick();
  assert.equal(v.calls.length,4);
  assert.equal(v.edit('What may your Dot share?').value,text);
  v.get('Review sharing').onclick();
  const approve=v.get('Approve sharing');
  await Promise.all([approve.onclick(),approve.onclick()]);
  const target={op:'set_sharing',selector,peer:audience,fingerprint:pin,channel:'channel-0'};
  const read={op:'connection_settings',selector};
  assert.deepEqual(v.calls.slice(4),[{...target,revision:'none',policy:text,expiresAt:future.getTime()},read]);
  assert.equal(v.all().filter(n=>n.textContent===text).length,1);
  v.get('Edit rule').onclick();
  assert.equal(v.edit('What may your Dot share?').value,text);
  v.expiry().value='';
  v.get('Review sharing').onclick();
  assert.ok(v.get('Until revoked'));
  await v.get('Approve sharing').onclick();
  assert.deepEqual(v.calls.slice(6),[{...target,revision:'v-1',policy:text,expiresAt:null},read]);
  v.get('Revoke sharing').onclick();
  const stale=v.get('Confirm removal');
  v.get('Cancel').onclick();
  await stale.onclick();
  assert.equal(v.calls.length,8);
  v.get('Revoke sharing').onclick();
  await v.get('Confirm removal').onclick();
  assert.deepEqual(v.calls.slice(8),[{...target,revision:'v-2',policy:'',expiresAt:null},read]);
  assert.ok(v.get('Add rule'));
  assert.ok(!v.get(text));
});

test('expired, unbound or inactive rules stay hidden and settings failures leave revocation usable',async()=>{
  const policy='Only share opening hours.';
  for(const override of [{active:true,expiresAt:Date.now()-60000},{active:false,expiresAt:null}]){
    const v=await settingsPage({override:{sharing:{revision:'opaque',policy,...override}}});
    await v.permissions();
    assert.ok(!v.get(policy));
    assert.ok(!v.get('Revoke sharing'));
    assert.ok(v.get('Add rule'));
  }
  for (const mismatch of [{channel:'wrong'},{fingerprint:'b'.repeat(64)},{title:'different'},{scope:'read'},null]) {
    const v=await settingsPage({override:mismatch,fail:args=>!mismatch && args.op==='connection_settings' &&
      Response.json({error:'unavailable'},{status:409})});
    await v.permissions();
    assert.match(v.strings(),/Instructions unavailable/);
    assert.ok(!v.get('Add rule'));
    assert.ok(!v.get('Edit instructions'));
    assert.ok(v.get('Revoke access'));
  }
  const v=await settingsPage({fail:args=>args.op==='set_connection_instructions' &&
    Response.json({error:'changed'},{status:409})});
  await v.permissions();
  const clear=v.get('Clear instructions');
  await clear.onclick();
  await clear.onclick();
  assert.match(v.strings(),/Change unconfirmed/);
  assert.ok(v.get('Revoke access'));
  assert.equal(v.calls.length,5);
});

test('switch, collapse and page hide invalidate outstanding sharing approvals and stale responses',async()=>{
  for (const action of ['switch','collapse','hide']) {
    const v=await settingsPage();
    await v.permissions();
    v.get('Add rule').onclick();
    v.edit('What may your Dot share?').value='Only the current book title.';
    v.get('Review sharing').onclick();
    const actionButton=v.get('Approve sharing');
    if(action==='switch')v.all().filter(n=>n.className==='channel')[1].onclick();
    if(action==='collapse')await v.get('Permissions').onclick();
    if(action==='hide'){v.doc.hidden=true;v.hooks.visibilitychange();}
    await actionButton.onclick();
    assert.equal(v.calls.length,4);
    assert.ok(!v.get('Only the current book title.'));
  }
  let finish;
  const v=await settingsPage({fail:args=>args.op==='connection_settings' && new Promise(done=>finish=done)});
  v.channel().onclick();
  const pending=v.get('Permissions').onclick();
  await new Promise(done=>setImmediate(done));
  await v.get('Permissions').onclick();
  finish(Response.json(v.local));
  await pending;
  assert.ok(!v.get('Suggest quiet outings.'));
});
