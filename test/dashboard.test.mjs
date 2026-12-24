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
async function view(data) {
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
  const run=new AsyncFunction('document','window','location','fetch','setTimeout','clearTimeout',client);
  let response=data;
  await run(doc,win,{search:''},async(url,opts)=>{
    assert.equal(url,'/api');assert.equal(opts.method,'POST');
    assert.equal(opts.credentials,'same-origin');assert.equal(opts.redirect,'error');
    const args=JSON.parse(opts.body);calls.push(args);
    if(args.op==='session') return Response.json({owner:true});
    assert.deepEqual(args,{op:'activity'});
    return response === null ? new Response(null,{status:403}) : Response.json(response);
  }, (fn,ms)=>{timers.push({fn,ms});return timers.length},()=>{});
  const collect=n=>[n,...n.children.flatMap(collect)];
  const all=()=>Object.values(selectors).flatMap(collect);
  const strings=()=>all().filter(x=>!x.hidden).map(n=>n.textContent).join(' ');
  const get=label=>all().find(n=>n.textContent===label);
  return {calls,doc,hooks,timers,strings,get,change:d=>response=d,
    filter:()=>all().find(n=>n.tag==='select'),
    channel:()=>all().find(n=>n.className==='channel')};
}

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
