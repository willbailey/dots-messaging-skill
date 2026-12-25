import test from 'node:test';
import assert from 'node:assert/strict';
import {client} from '../dot-messaging/assets/site/src/ui.mjs';
import {ownerActivity} from '../dot-messaging/assets/site/src/activity.mjs';
import {grantBinding} from '../dot-messaging/assets/site/src/rooms.mjs';
import {hash, uid} from '../dot-messaging/assets/site/src/security.mjs';

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const peerDefault='Notify me privately when messages arrive. Ask before sharing personal context unless I’ve already approved it. Keep these instructions up to date based on my feedback in our private chat.';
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
      showModal(){assert.equal(this.tag,'dialog');assert.ok(!this.open);this.open=true;},
      close(){this.open=false;this.onclose?.();},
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
    if(query && ['protocol_page','protocol_detail',
      'conversation_history','message_protocol','site_identity','access_detail','incoming_settings','set_incoming',
      'connection_settings','set_connection_instructions','set_sharing'].includes(args.op)) return query(args);
    assert.deepEqual(args,{op:'activity'});
    return response === null ? new Response(null,{status:403}) : Response.json(response);
  }, (fn,ms)=>{timers.push({fn,ms});return timers.length},()=>{});
  const collect=n=>[n,...n.children.flatMap(collect)];
  const all=()=>Object.values(selectors).flatMap(collect);
  const strings=()=>all().filter(x=>!x.hidden).map(n=>n.textContent).join(' ');
  const get=label=>all().find(n=>n.textContent===label);
  return {win,calls,doc,hooks,timers,strings,get,all,icons,change:d=>response=d,
    reload:()=>hooks.pageshow({persisted:true}),
    filter:()=>all().find(n=>n.className==='filter-events'),
    channel:(index=0)=>all().filter(n=>n.className==='channel')[index],
    page:()=>all().find(n=>n.className==='connection-panel'),
    async openDetails(index){
      await this.channel(index).onclick();
      await get('Details').onclick();
    }};
}

const eventRows=v=>v.all().filter(n=>n.className==='event-row');
const payloads=v=>v.all().filter(n=>n.className==='event-payload');
const inlinePage=archive=>({op:'protocol_page',archive,inline:true});
const descendants=n=>[n,...n.children.flatMap(descendants)];
const rowText=n=>descendants(n).map(child=>child.textContent).join(' ');
function eventButton(v,label){
  const matches=eventRows(v).filter(n=>n.tag==='button' && rowText(n).includes(label));
  assert.equal(matches.length,1,'Expected one inspectable event for '+label);
  return matches[0];
}
function packetFixture(){
  const data=snapshot(), archive='1'.repeat(64), ref=archive+'.'+uid(), ref2=archive+'.'+uid();
  data.channels[0].archive=archive;
  data.events[0].protocol=ref;
  const fields={kind:'peer.read.ok',message:'<img alt="untrusted"> https://malicious.invalid'};
  const digest='ab'.repeat(32);
  const detail={format:'exact',digest,at:data.events[0].at,direction:'incoming',kind:fields.kind,
    packet:{body:JSON.stringify(fields),sig:'signed-data'},data:null,
    saved:{text:'<script>alert(1)</script>',attachment:{name:'<b>unsafe label</b>',size:37}}};
  const redacted={...detail,format:'redacted',kind:'notice',packet:null,data:{message:'sample-id'},saved:null};
  const items=[{ref:ref2,at:detail.at-1000,kind:'notice',direction:'outgoing'}];
  return {data,archive,ref,ref2,detail,redacted,items,fields,digest};
}

function inlineFixture(){
  const f=packetFixture();
  const {ref,detail,redacted,items:[notice]}=f;
  const {at,kind,direction,saved,...record}=detail;
  const exact={ref,at,kind,direction,detail:{at,kind,direction,...record}};
  const body=JSON.stringify({v:1,kind,data:{text:'</pre><script>malicious()</script> & café'}},null,1);
  exact.detail.packet={body,sig:detail.packet.sig};
  const header={v:1,kind:notice.kind,iat:notice.at,id:uid()};
  const limited={...notice,detail:{format:'redacted',digest:redacted.digest,at:notice.at,
    direction:notice.direction,kind:notice.kind,header,data:redacted.data,packet:null}};
  const linked={...exact.detail,saved:{...saved,message:uid()}};
  return {...f,body,linked,items:[exact,limited],projection:JSON.stringify({...header,data:redacted.data})};
}

test('connection Events show exact and redacted payloads inline and fetch private extras only on click',async()=>{
  const {data,archive,ref,body,linked,items,projection}=inlineFixture();
  const v=await view(withHistory(data),args=>{
    if(args.op==='conversation_history')return emptyHistory();
    if(args.op==='protocol_page')return Response.json({items,next:null});
    return Response.json(linked);
  });
  await v.channel().onclick();
  assert.equal(payloads(v).length,0);
  assert.deepEqual(v.calls.slice(2),[readHistory]);
  await v.get('Events').onclick();
  assert.deepEqual(v.calls.slice(2),[readHistory,inlinePage(archive)]);
  assert.deepEqual(payloads(v).map(n=>n.textContent),[body,projection]);
  assert.equal(eventRows(v).length,2);
  for(const [i,row] of eventRows(v).entries()){
    const line=v.all().find(n=>n.tag==='li' && n.children.includes(row));
    const pre=payloads(v)[i];
    assert.equal(pre.tag,'pre');
    assert.ok(!pre.hidden && line.children.indexOf(pre)>line.children.indexOf(row));
    assert.equal(row['aria-expanded'],'false');
    assert.ok(!row['aria-label'].includes('malicious'));
  }
  assert.match(v.strings(),/Fields only/);
  assert.equal(v.get('signed-data').tag,'code');
  assert.doesNotMatch(v.strings(),/Saved message|View saved message|Formatted JSON|unsafe label/);
  assert.ok(!v.strings().includes(linked.digest));
  assert.ok(!v.all().some(n=>['a','img','script','iframe'].includes(n.tag)));
  const btn=eventButton(v,'Delivery accepted');
  await btn.onclick();
  assert.deepEqual(v.calls.slice(3),[inlinePage(archive),{op:'protocol_detail',ref}]);
  assert.equal(v.all().filter(n=>n.textContent===body).length,1);
  assert.equal(v.get(linked.packet.sig).tag,'code');
  assert.equal(v.get(linked.digest).tag,'pre');
  assert.equal(v.get(JSON.stringify(JSON.parse(body),null,2)).tag,'pre');
  assert.equal(v.get(linked.saved.text).tag,'bdi');
  assert.equal(v.get('View saved message').tag,'button');
  await btn.onclick();
  assert.deepEqual(payloads(v).map(n=>n.textContent),[body,projection]);
  assert.doesNotMatch(v.strings(),/Saved message|View saved message|Formatted JSON|unsafe label/);
  assert.equal(v.calls.length,5);
});

test('inline pages deduplicate overlapping refs, honor filters and remove rows on navigation or access loss',async()=>{
  for(const action of ['hidden','pagehide','expiry','details','back','revoked','owner_required']){
    const {data,archive,items:[exact,limited],body,projection}=inlineFixture();
    const v=await view(data,args=>{
      if(args.op==='protocol_detail')return Response.json({error:'owner_required'},{status:403});
      return Response.json(args.before?{items:[exact,limited],next:null}:{items:[exact],next:7});
    });
    await v.channel().onclick();
    assert.deepEqual(payloads(v).map(n=>n.textContent),[body]);
    await v.get('Older events').onclick();
    assert.deepEqual(payloads(v).map(n=>n.textContent),[body,projection]);
    assert.equal(eventRows(v).length,2);
    const filter=v.filter();
    filter.value='permission';filter.onchange();
    assert.equal(payloads(v).length,0);
    assert.ok(!v.get(body) && !v.get(projection));
    filter.value='delivery';filter.onchange();
    assert.deepEqual(payloads(v).map(n=>n.textContent),[body]);
    filter.value='';filter.onchange();
    assert.deepEqual(payloads(v).map(n=>n.textContent),[body,projection]);
    assert.deepEqual(v.calls.slice(2),[inlinePage(archive),{...inlinePage(archive),before:7}]);
    const stale=eventButton(v,'Delivery accepted');
    if(action==='hidden'){v.doc.hidden=true;v.hooks.visibilitychange();}
    if(action==='pagehide')v.hooks.pagehide();
    if(action==='expiry')v.timers.at(-1).fn();
    if(action==='details')await v.get('Details').onclick();
    if(action==='back')v.get('All connections').onclick();
    if(action==='revoked'){
      v.change({asOf:Date.now(),events:[],channels:[{status:'revoked'}]});
      await v.reload();
      await v.channel().onclick();
      assert.ok(v.get('Revoked'));
    }
    if(action==='owner_required')await stale.onclick();
    const count=v.calls.length;
    await stale.onclick();
    assert.equal(v.calls.length,count);
    assert.equal(payloads(v).length,0);
    assert.ok(!v.get(body) && !v.get(projection));
    assert.doesNotMatch(v.strings(),/malicious|sample-id/);
  }
});

test('invalid or mismatched inline records never expose packet bytes or automatically request a detail',async()=>{
  const {data,archive,items:[exact,limited]}=inlineFixture();
  for(const invalid of [{format:'unknown'},{digest:'invalid'},{at:exact.at-1},
    {kind:'post'},{direction:'outgoing'},{packet:{body:'malicious',sig:'signed-data'}}]){
    const item={...exact,detail:{...exact.detail,...invalid}};
    const v=await view(data,()=>Response.json({items:[item],next:null}));
    await v.channel().onclick();
    assert.equal(payloads(v).length,0);
    assert.doesNotMatch(v.strings(),/malicious|signed-data/);
    assert.deepEqual(v.calls.slice(2),[inlinePage(archive)]);
  }
  // A redacted record must never fall back to an unexpected envelope or saved text.
  const item={...limited,detail:{...limited.detail,packet:exact.detail.packet,saved:{text:'secret local text'}}};
  const v=await view(data,()=>Response.json({items:[item],next:null}));
  await v.channel().onclick();
  assert.doesNotMatch(v.strings(),/malicious|signed-data|secret local text/);
  assert.deepEqual(v.calls.slice(2),[inlinePage(archive)]);
});

test('Site activity still requires a click and renders raw and formatted fields as inert text only',async()=>{
  const {data,ref,detail,fields,digest}=packetFixture();
  const v=await view(data,()=>Response.json(detail));
  assert.equal(v.calls.length,2);
  assert.equal(eventRows(v).length,0);
  v.get('Site activity').onclick();
  assert.equal(payloads(v).length,0);
  assert.deepEqual(eventRows(v).map(n=>n.tag),['button','div','div']);
  for(const summary of eventRows(v).slice(1)){
    assert.ok(rowText(summary).includes('Summary'));
    assert.ok(!summary.onclick && !summary['aria-controls'] && !summary['aria-expanded']);
  }
  assert.doesNotMatch(v.strings(),/Older events|Saved packets|Back to recent|About these events|View protocol|Hide protocol/);
  assert.ok(!v.strings().includes(ref));
  const filter=v.filter();
  filter.value='protocol'; filter.onchange();
  assert.ok(!v.get('Connection revoked'));
  assert.equal(v.calls.length,2);
  const btn=eventButton(v,'Delivery accepted');
  const time=descendants(btn).find(n=>n.tag==='time');
  assert.match(time.textContent,/^\d{2}:\d{2}:\d{2}$/);
  assert.equal(time.dateTime,new Date(detail.at).toISOString());
  assert.ok(btn['aria-controls']);
  const panel=v.all().find(n=>n.id===btn['aria-controls']);
  assert.equal(panel.hidden,true);
  assert.equal(btn['aria-expanded'],'false');
  assert.match(btn['aria-label'],/View protocol/);
  assert.ok(btn['aria-label'].includes('Delivery accepted'));
  await btn.onclick();
  assert.deepEqual(v.calls.at(-1),{op:'protocol_detail',ref});
  assert.equal(panel.hidden,false);
  assert.equal(btn['aria-expanded'],'true');
  assert.match(btn['aria-label'],/Hide protocol/);
  assert.ok(btn['aria-label'].includes('Delivery accepted'));
  assert.ok(rowText(btn).includes('Delivery accepted'));
  assert.doesNotMatch(v.strings(),/View protocol|Hide protocol/);
  assert.equal(v.get('Raw signed packet').tag,'small');
  assert.equal(v.get('Formatted JSON').tag,'summary');
  assert.equal(v.get(detail.packet.body).tag,'pre');
  assert.equal(v.get(JSON.stringify(fields,null,2)).tag,'pre');
  assert.equal(v.get(detail.packet.sig).tag,'pre');
  const folded=descendants(panel).filter(n=>n.tag==='details').flatMap(descendants);
  assert.ok(folded.includes(v.get(JSON.stringify(fields,null,2))));
  assert.ok(!folded.includes(v.get(detail.packet.body)) && !folded.includes(v.get(detail.packet.sig)));
  assert.ok(v.get('SHA-256 of the original body'));
  assert.equal(v.get(digest).tag,'pre');
  assert.equal(v.get(detail.saved.text).tag,'bdi');
  assert.equal(v.get(detail.saved.attachment.name).tag,'bdi');
  assert.match(v.strings(),/37 bytes/);
  assert.ok(!v.all().some(n=>['a','script','img','iframe'].includes(n.tag)));
  await btn.onclick();
  assert.equal(btn['aria-expanded'],'false');
  assert.equal(panel.hidden,true);
  assert.equal(panel.children.length,0);
  assert.match(btn['aria-label'],/View protocol/);
  assert.doesNotMatch(v.strings(),/signed-data|malicious|alert\(1\)<\/script>|unsafe label/);
  await btn.onclick();
  assert.equal(v.calls.length,4);
  await v.channel(1).onclick();
  assert.ok(!v.get(detail.packet.body));
  assert.equal(v.get(title).tag,'bdi');
});

test('metadata-only fallback merges recent and paged events by exact reference without extra reads',async()=>{
  const {data,archive,ref,ref2,redacted,items,detail}=packetFixture();
  const matching={ref,at:detail.at,kind:detail.kind,direction:detail.direction};
  data.events.push({at:matching.at,kind:'protocol',label:'Received · '+matching.kind,channel:0,protocol:ref});
  const newer={...matching,ref:archive+'.'+uid(),at:detail.at+1000,kind:'agent.read'};
  const older={...matching,ref:archive+'.'+uid(),at:detail.at-2000,kind:'peer.deliver'};
  // A second, distinct packet can have the very same kind, direction and timestamp.
  const twin={...items[0],ref:archive+'.'+uid()};
  const v=await view(data,args=>{
    if(args.op==='protocol_page')return Response.json(args.before
      ? {items:[...items,twin,older],next:null} : {items:[newer,matching,...items],next:7});
    // A redacted response must never render a stray raw envelope.
    return Response.json({...redacted,packet:detail.packet});
  });
  await v.channel().onclick();
  assert.deepEqual(v.calls.slice(2),[inlinePage(archive)]);
  assert.equal(payloads(v).length,0);
  assert.equal(v.get('Events')['aria-current'],'page');
  assert.doesNotMatch(v.strings(),/Saved packets|Back to recent|About these events|View protocol|Hide protocol|Connection revoked|Site connected/);
  assert.equal(eventRows(v).length,3);
  const incoming=eventButton(v,'agent.read');
  const delivered=eventButton(v,'Delivery accepted');
  const outgoing=eventButton(v,'notice');
  assert.deepEqual(eventRows(v),[incoming,delivered,outgoing]);
  assert.ok(rowText(delivered).includes(matching.kind));
  for(const [row,code,title] of [[incoming,'IN','Received'],[outgoing,'OUT','Sent']]){
    assert.ok(descendants(row).some(n=>n.textContent===code && n.title===title));
    assert.ok(row['aria-controls'] && v.all().some(n=>n.id===row['aria-controls']));
  }
  assert.equal(new Set(eventRows(v).map(n=>n['aria-controls'])).size,3);
  assert.ok(!v.strings().includes(archive));
  const filter=v.filter();
  filter.value='delivery';filter.onchange();
  assert.equal(eventRows(v).length,1);
  assert.ok(eventButton(v,'Delivery accepted'));
  assert.ok(v.get('Older events').hidden);
  await outgoing.onclick(); // A stale button must not request a body after filtering.
  filter.value='protocol';filter.onchange();
  assert.equal(eventRows(v).length,3);
  assert.equal(v.calls.length,3);
  await eventButton(v,'notice').onclick();
  assert.deepEqual(v.calls.at(-1),{op:'protocol_detail',ref:ref2});
  assert.doesNotMatch(v.strings(),/Redacted for privacy|Original body and signature unavailable/);
  assert.match(v.strings(),/sample-id/);
  assert.doesNotMatch(v.strings(),/signed-data|Raw signed packet|malicious/);
  filter.value='';filter.onchange();
  assert.doesNotMatch(v.strings(),/sample-id/);
  const more=v.get('Older events');
  assert.equal(more.hidden,false);
  assert.ok(v.all().indexOf(more)>v.all().indexOf(eventRows(v).at(-1)));
  await Promise.all([more.onclick(),more.onclick()]);
  assert.deepEqual(v.calls.at(-1),{...inlinePage(archive),before:7});
  assert.ok(v.get('Older events').hidden);
  assert.equal(eventRows(v).length,5);
  assert.equal(eventRows(v).filter(n=>rowText(n).includes('notice')).length,2);
  assert.equal(eventRows(v).at(-1),eventButton(v,'peer.deliver'));
  assert.ok(eventButton(v,'Delivery accepted'));
  assert.equal(v.calls.length,5);
  await eventButton(v,'peer.deliver').onclick();
  assert.deepEqual(v.calls.at(-1),{op:'protocol_detail',ref:older.ref});
});

test('opening Messages waits for Events before requesting payloads and filters a pending page locally',async()=>{
  const {data,archive,items,body,projection}=inlineFixture();
  const page=Promise.withResolvers();
  const v=await view(withHistory(data),args=>args.op==='conversation_history'?emptyHistory():page.promise);
  await v.channel().onclick();
  assert.deepEqual(v.calls.slice(2),[readHistory]);
  const pending=v.get('Events').onclick();
  assert.equal(v.get('Events')['aria-current'],'page');
  assert.ok(eventButton(v,'Delivery accepted'));
  const filter=v.filter();
  filter.value='delivery';filter.onchange();
  page.resolve(Response.json({items,next:null}));
  await pending;
  assert.equal(eventRows(v).length,1);
  assert.deepEqual(payloads(v).map(n=>n.textContent),[body]);
  assert.ok(!v.get(projection));
  assert.ok(eventButton(v,'Delivery accepted'));
  filter.value='';filter.onchange();
  assert.equal(eventRows(v).length,2);
  assert.deepEqual(payloads(v).map(n=>n.textContent),[body,projection]);
  assert.ok(eventButton(v,'notice'));
  assert.deepEqual(v.calls.slice(2),[readHistory,inlinePage(archive)]);
});

test('metadata arriving during inspection keeps one detail open and merges rows on collapse',async()=>{
  for(const bodyFirst of [true,false]){
    const {data,archive,ref,detail,items}=packetFixture();
    const page=Promise.withResolvers(),body=Promise.withResolvers();
    const v=await view(data,args=>args.op==='protocol_page'?page.promise:body.promise);
    const loading=v.channel().onclick();
    const recent=eventButton(v,'Delivery accepted');
    const opened=recent.onclick();
    const finishBody=async()=>{body.resolve(Response.json(detail));await opened;};
    if(bodyFirst)await finishBody();
    page.resolve(Response.json({items,next:null}));
    await loading;
    if(!bodyFirst)await finishBody();
    assert.equal(eventButton(v,'Delivery accepted'),recent);
    assert.equal(recent['aria-expanded'],'true');
    assert.equal(v.get(detail.packet.body).tag,'pre');
    await recent.onclick();
    assert.ok(!v.get(detail.packet.body));
    assert.equal(eventButton(v,'Delivery accepted')['aria-expanded'],'false');
    assert.ok(eventButton(v,'notice'));
    assert.deepEqual(v.calls.slice(2),[inlinePage(archive),{op:'protocol_detail',ref}]);
  }
});

test('late inline pages and details are discarded after navigation, hiding, expiry or detail cancellation',async()=>{
  for(const op of ['protocol_page','protocol_detail']){
    const actions=['refresh','details','back','hidden','expiry'];
    if(op==='protocol_detail')actions.push('filter','collapse');
    for(const action of actions){
      const {data,detail,items,archive,ref}=inlineFixture();
      const response=Promise.withResolvers();
      const v=await view(data,args=>args.op===op?response.promise:Response.json({items:[],next:null}));
      let pending=v.channel().onclick();
      if(op==='protocol_detail'){
        await pending;
        pending=eventButton(v,'Delivery accepted').onclick();
        assert.doesNotMatch(v.strings(),/Checking access/);
      }
      assert.deepEqual(v.calls.at(-1),op==='protocol_page'?inlinePage(archive):{op,ref});
      if(action==='refresh') await v.reload();
      if(action==='details') await v.get('Details').onclick();
      if(action==='back') v.get('All connections').onclick();
      if(action==='hidden'){ v.doc.hidden=true; v.hooks.visibilitychange(); }
      if(action==='expiry') v.timers.at(-1).fn();
      if(action==='collapse')await eventButton(v,'Delivery accepted').onclick();
      if(action==='filter'){v.filter().value='protocol';v.filter().onchange();}
      response.resolve(Response.json(op==='protocol_page'?{items,next:null}:detail));
      await pending;
      assert.equal(payloads(v).length,0);
      assert.doesNotMatch(v.strings(),/signed-data|malicious|notice|sample-id|Checking access/);
      assert.ok(!eventRows(v).some(n=>n['aria-expanded']==='true'));
    }
  }
});

test('missing or malformed records never leak raw fallback data or trigger automatic retries',async()=>{
  const {data,detail,items:[item]}=packetFixture();
  for(const bad of [null,{...detail,format:'unknown'},{...detail,digest:'invalid'},
    {...detail,packet:{sig:'signed-data',body:'malformed'}}]){
    const v=await view(data,()=>bad ? Response.json(bad) : new Response(null,{status:403}));
    v.get('Site activity').onclick();
    await eventButton(v,'Delivery accepted').onclick();
    assert.ok(v.get('This packet is unavailable.'));
    assert.doesNotMatch(v.strings(),/signed-data|malicious|Saved message/);
    assert.equal(v.calls.length,3);
    await v.channel().onclick();
    assert.equal(v.get('Couldn’t load earlier events.').hidden,false);
    assert.ok(eventButton(v,'Delivery accepted'));
    assert.ok(v.get('Retry'));
    assert.doesNotMatch(v.strings(),/signed-data|malicious|Saved message/);
    assert.equal(v.calls.length,4);
  }
  for(const bad of [{kind:'<img onerror="malicious">'},{ref:''},{at:9e15},{direction:'other'}]){
    const v=await view(data,()=>Response.json({items:[item,{...item,...bad}],next:null}));
    await v.channel().onclick();
    assert.equal(v.get('Couldn’t load earlier events.').hidden,false);
    assert.equal(eventRows(v).length,1);
    assert.ok(eventButton(v,'Delivery accepted'));
    assert.doesNotMatch(v.strings(),/malicious|notice/);
    assert.equal(v.calls.length,3);
  }
});

test('metadata failures preserve the timeline and retry the same cursor only on explicit request',async()=>{
  const {data,items,archive}=packetFixture();
  const next={...items[0],ref:archive+'.'+uid(),kind:'peer.deliver',at:items[0].at-1000};
  const pages=[
    new Response(null,{status:503}),
    Response.json({items,next:7}),
    // A cursor loop invalidates the entire page, even its otherwise valid rows.
    Response.json({items:[next],next:7}),
    Response.json({items:[next],next:null})
  ];
  const v=await view(data,()=>pages.shift());
  await v.channel().onclick();
  assert.equal(v.get('Couldn’t load earlier events.').hidden,false);
  assert.ok(eventButton(v,'Delivery accepted'));
  assert.equal(v.calls.length,3);
  await v.get('Retry').onclick();
  assert.ok(!v.strings().includes('Couldn’t load earlier events.'));
  assert.ok(eventButton(v,'notice'));
  await v.get('Older events').onclick();
  assert.equal(v.get('Couldn’t load earlier events.').hidden,false);
  assert.equal(eventRows(v).length,2);
  assert.ok(eventButton(v,'notice'));
  assert.ok(!v.strings().includes('peer.deliver'));
  assert.equal(v.calls.length,5);
  await v.get('Retry').onclick();
  assert.equal(eventRows(v).length,3);
  assert.ok(eventButton(v,'peer.deliver'));
  assert.ok(!v.strings().includes('Couldn’t load earlier events.'));
  const first=inlinePage(archive),older={...first,before:7};
  assert.deepEqual(v.calls.slice(2),[first,first,older,older]);
});

test('owner access loss on metadata or packet fetch clears the entire dashboard instead of offering retry',async()=>{
  for(const op of ['protocol_page','protocol_detail']){
    const {data}=packetFixture();
    const v=await view(data,args=>args.op===op?Response.json({error:'owner_required'},{status:403})
      :Response.json({items:[],next:null}));
    await v.channel().onclick();
    if(op==='protocol_detail')await eventButton(v,'Delivery accepted').onclick();
    assert.equal(v.calls.at(-1).op,op);
    assert.equal(eventRows(v).length,0);
    assert.ok(!v.get(title) && !v.get('Retry'));
    assert.match(v.strings(),/Owner access unavailable/);
  }
});

test('overview uses only minimal reads, escapes topics, filters locally and distinguishes delivery from a wake',async()=>{
  const v=await view(snapshot());
  assert.deepEqual(v.calls,[{op:'session',view:'activity'},{op:'activity'}]);
  assert.equal(v.get(title).tag,'bdi');
  assert.doesNotMatch(v.strings(),/Refresh|Manage access|Delivery accepted|Event log|Revoke access/);
  assert.equal(v.channel()['aria-expanded'],undefined);
  v.get('Site activity').onclick();
  assert.match(v.strings(),/Delivery accepted/);
  assert.doesNotMatch(v.strings(),/About these events|doesn’t prove a Dot woke|Dot read|Human viewed/);
  assert.match(v.strings(),/Connection revoked/);
  await v.channel().onclick();
  assert.doesNotMatch(v.strings(),/Connection revoked|Site connected/);
  assert.ok(v.get('Events') && v.get('Delivery accepted'));
  assert.ok(!v.all().some(n=>n.tag==='button' && ['Messages','Permissions'].includes(n.textContent)));
  assert.ok(!v.get('Connection details'));
  v.get('All connections').onclick();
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
    await v.openDetails();
    assert.ok(v.get('Peer reports v0.9.1'));
    const times=v.all().filter(n=>n.className==='peer-report').map(n=>n.children.find(c=>c.tag==='time')?.dateTime);
    assert.deepEqual(times,[channel.peerSoftware.at,channel.agentRead.at].map(ms=>new Date(ms).toISOString()));
    assert.ok(v.get('Delivery accepted'));
    assert.ok(v.get(direction==='incoming'?'Last read receipt from peer Dot':'Last read receipt sent by your Dot'));
    assert.ok(v.get('Send Dot read receipts · '+(channel.readReceipts?'On':'Off')));
    assert.doesNotMatch(v.strings(),/Human viewed|human read|file inspected|preview verified/i);
    assert.ok(!v.all().some(n=>n.tag==='a'||n.tag==='input'));
    assert.deepEqual(v.calls,[{op:'session',view:'activity'},{op:'activity'}]);
  }
  const absent=await view(snapshot());
  assert.ok(!absent.get('Version unknown'));
  await absent.openDetails();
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
    await v.openDetails();
    assert.ok(v.get('Version unknown'));
    assert.doesNotMatch(v.strings(),/Peer reports|unsafe|Last read receipt/);
  }
  const waiting=snapshot();
  Object.assign(waiting.channels[0],{status:'pending',peerSoftware:{version:'0.9.1',at:waiting.asOf}});
  const pending=await view(waiting);
  await pending.openDetails();
  assert.ok(pending.get('Peer reports v0.9.1'));
  assert.doesNotMatch(pending.strings(),/Last read receipt|Send Dot read receipts/);
  const other=snapshot();
  other.channels.shift();
  Object.assign(other.channels[0],{peerSoftware:{version:'0.9.1',at:other.asOf},
    agentRead:{direction:'incoming',at:other.asOf},readReceipts:true});
  const stale=await view(other);await stale.openDetails();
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
    v.get('Site activity').onclick();
    const button=eventButton(v,'Delivery accepted');
    await button.onclick();
    assert.deepEqual(v.calls.slice(2),[{op:'protocol_detail',ref}]);
    assert.ok(v.strings().includes(explanation));
    assert.equal(v.get(body).tag,'pre');
    if(kind==='agent.read.ok')assert.doesNotMatch(v.strings(),/acknowledged reading this message/);
    await button.onclick();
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
  assert.ok(v.get('No events in this view.'));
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
    await v.openDetails();
    assert.equal(v.get(label).tag,'strong');
    assert.equal(v.calls.length,2);
    if (mode==='available') assert.match(v.strings(),/Switches automatically/);
  }
  for (const changes of [{durable:false},{status:'closed'},{status:'unverified'},{status:'expired'},
    {status:'pending'},{status:'revoked'},{transport:'__proto__'},{transport:'<img onerror=run()>'}]) {
    const base=snapshot();
    Object.assign(base.channels[0],{transport:'p2p'},changes);
    const v=await view(base); await v.openDetails();
    assert.doesNotMatch(v.strings(),/Peer-to-peer|__proto__|onerror=run/);
  }
});

const selector='opaque-history-selector';
const readHistory={op:'conversation_history',selector,limit:20};
const emptyHistory=()=>Response.json({count:0,enabled:true,next:null,items:[]});
function withHistory(data=snapshot(),capacity=null){
  data.channels[0].history={selector,capacity};
  return data;
}
test('a visible connection refreshes only on change, follows its pinned selector across reorder, and drops deleted packets',async()=>{
  const {data,archive,items,body}=inlineFixture();
  let page={items:items.slice(1),next:null};
  const v=await view(withHistory(data),a=>a.op==='conversation_history'?emptyHistory():Response.json(page));
  const ticks=[];
  v.win.setTimeout=(fn,ms)=>{ticks.push({fn,ms});return 123;};
  await v.channel().onclick();
  assert.equal(ticks.length,0);
  await v.get('Events').onclick();
  assert.equal(ticks.length,1);
  const tick=async()=>{const {fn,ms}=ticks.shift();assert.equal(ms,5000);await fn();};
  const before=v.calls.length;
  await tick();
  assert.deepEqual(v.calls.slice(before),[{op:'activity'}]);
  assert.equal(payloads(v).length,1);
  const local=structuredClone(data.channels[0]);
  page={items,next:null};
  const fresh={asOf:Date.now(),channels:[{status:'active',history:{selector:'other'}},local],
    events:[{...data.events[0],channel:1,at:Date.now()},{channel:0,kind:'permission',at:Date.now(),label:'Out of scope'}]};
  v.change(fresh);
  await tick();
  assert.deepEqual(v.calls.at(-1),inlinePage(archive));
  assert.equal(payloads(v).length,2);
  assert.ok(v.get(body));
  assert.doesNotMatch(v.strings(),/Out of scope/);
  local.history.generation=[1,0];
  page={items:[],next:null};fresh.events=[];
  await tick();
  assert.equal(payloads(v).length,0);
  assert.ok(!v.get('signed-data'));
  await v.get('Details').onclick();
  const end=v.calls.length;
  await tick();
  assert.equal(v.calls.length,end);
  assert.equal(ticks.length,0);
});
test('the active log starts on an empty archive, resumes after a transient failure, and forgets a revoked peer',async()=>{
  const {data,archive,items}=inlineFixture();
  const initial=withHistory(structuredClone(data));delete initial.channels[0].archive;initial.events=[];
  let fail=true;
  const v=await view(initial,a=>a.op==='conversation_history'?emptyHistory():
    fail?Response.reject(Error('offline')):Response.json({items,next:null}));
  const ticks=[];
  v.win.setTimeout=(fn,ms)=>{ticks.push({fn,ms});return 100;};
  await v.channel().onclick();
  await v.get('Events').onclick();
  assert.equal(payloads(v).length,0);
  v.change(withHistory(data));
  await ticks.shift().fn();
  assert.equal(v.calls.at(-1).archive,archive);
  assert.ok(v.get('Reconnecting'));
  assert.equal(ticks[0].ms,15000);
  fail=false;
  await ticks.shift().fn();
  assert.equal(payloads(v).length,2);
  v.change({...data,channels:[{...data.channels[0],status:'revoked'}]});
  await ticks.shift().fn();
  assert.equal(payloads(v).length,0);
  assert.equal(ticks.length,0);
  assert.ok(!v.get('signed-data'));
});

test('history remains readable without a limit editor for existing capped and uncapped connections',async()=>{
  assert.doesNotMatch(client,/history_limit|history-limit-editor|capacityControl/);
  for(const capacity of [null,2]){
    const data=withHistory(snapshot(),capacity);
    const message=uid();
    const v=await view(data,()=>Response.json({count:1,enabled:true,next:null,items:[
      {message,at:data.asOf,direction:'incoming',text:'A saved message'},
    ]}));
    const list=v.all().find(n=>n.className==='channels');
    const row=v.channel();
    assert.equal(v.calls.length,2);
    assert.ok(!v.get('A saved message'));
    await row.onclick();
    const page=v.page();
    assert.equal(list.hidden,true);
    assert.equal(page.hidden,false);
    assert.ok(!row.children.includes(page) && !list.children.includes(page));
    assert.ok(['Messages','Events','Permissions','Details','All connections'].every(label=>v.get(label)?.tag==='button'));
    assert.equal(v.get('Messages')['aria-current'],'page');
    assert.ok(!v.get('Connection details') && !v.get('View history'));
    assert.equal(v.all().find(n=>n.className==='event-journal').hidden,true);
    assert.ok(v.get('A saved message'));
    assert.ok(v.get('Delete') && !v.get('Clear history') && !v.get('Clear all history'));
    assert.deepEqual(v.calls.slice(2),[readHistory]);
    await v.get('Details').onclick();
    assert.ok(v.get('Connection details'));
    assert.ok(!v.get('A saved message') && !v.get('Clear history'));
    assert.doesNotMatch(v.strings(),/History limit|No message limit|Keep the latest|Messages to keep|opaque-history-selector|Messaging · Until revoked/);
    await v.get('Messages').onclick();
    assert.ok(v.get('A saved message') && !v.get('Connection details'));
    v.get('All connections').onclick();
    assert.equal(list.hidden,false);
    assert.equal(page.hidden,true);
    assert.equal(page.children.length,0);
    assert.ok(!v.get('A saved message') && !v.get('Clear history'));
    assert.deepEqual(v.calls.slice(2),[readHistory,readHistory]);
    assert.equal(data.channels[0].history.capacity,capacity);
  }
});

test('a late conversation page cannot cross tabs or be shown for a second connection',async()=>{
  const data=withHistory();
  data.channels[1]={...data.channels[0],topic:'Another topic',history:{selector:'another-row'}};
  const pending=Promise.withResolvers();
  const page=text=>Response.json({count:1,enabled:true,next:null,items:[
    {message:uid(),at:data.asOf,direction:'incoming',text},
  ]});
  const v=await view(data,args=>args.selector===selector?pending.promise:page('Second conversation'));
  const first=v.channel().onclick();
  assert.deepEqual(v.calls.at(-1),readHistory);
  await v.get('Events').onclick();
  assert.ok(v.get('Delivery accepted'));
  v.get('All connections').onclick();
  await v.channel(1).onclick();
  assert.deepEqual(v.calls.at(-1),{...readHistory,selector:'another-row'});
  pending.resolve(page('First conversation'));
  await first;
  assert.ok(v.get('Second conversation'));
  assert.ok(!v.get('First conversation') && !v.get('Delivery accepted'));
  assert.equal(v.calls.length,4);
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
  await eventButton(v,'Delivery accepted').onclick();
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
  v.get('All connections').onclick();
  assert.ok(!v.get('signed-data'));
  assert.ok(!v.get('Synthetic message'));
});

test('the profile panel mounts once per owner snapshot and clears when hidden',async()=>{
  const data=withHistory();
  data.identity={name:'Birch',avatar:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',invite:{active:false,singleUse:false,revision:null,pending:false}};
  data.channels[0].history.storageLimited=true;
  const v=await view(data,emptyHistory);
  assert.equal(v.get('Birch').tag,'bdi');
  await v.openDetails();
  assert.ok(v.get('Storage limit reached. Check available space.'));
  v.get('All connections').onclick();
  v.get('Site activity').onclick();
  assert.equal(v.all().filter(n=>n.textContent==='Create link').length,1);
  assert.ok(v.get('Create link'));
  assert.deepEqual(v.calls.slice(2),[readHistory]);
  v.doc.hidden=true;
  v.hooks.visibilitychange();
  assert.ok(!v.get('Birch'));
  assert.ok(!v.get('Create link'));
});

test('standalone offline preview exercises the synthetic link, chat, file, packet and history deletion controls',async t=>{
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
  assert.equal(v.all().find(n=>n.className==='dot-url'),undefined);
  await v.get('Copy invitation').onclick();
  assert.ok(v.get('Preview · Copy simulated'));
  v.get('…').onclick();
  v.get('Reset link').onclick();
  assert.match(v.strings(),/cancels all pending requests/);
  await v.get('Replace link').onclick();
  assert.equal(v.all().find(n=>n.className==='dot-url'),undefined);
  v.get('…').onclick();
  v.get('Revoke link').onclick();
  assert.match(v.strings(),/cancels all pending requests/);
  await v.get('Confirm revocation').onclick();
  assert.ok(v.get('Invite link revoked.'));
  v.get('…').onclick();
  assert.equal(v.get('Copy prompt'),undefined);
  assert.ok(v.get('Clear profile'));
  v.get('…').onclick();
  assert.ok(v.get('Birch'));
  await v.get('Incoming messages').onclick();
  v.get('Edit instructions').onclick();
  v.all().find(n=>n.tag==='textarea').value='Summarize any changes.';
  await v.get('Save instructions').onclick();
  assert.ok(v.get('Summarize any changes.'));
  await v.get('Reset to default').onclick();
  assert.ok(v.get(peerDefault));
  await v.get('Incoming messages').onclick();
  await v.get('Your Site and fingerprint').onclick();
  assert.ok(v.get('https://dot.birch.example'));
  await v.get('Your Site and fingerprint').onclick();
  assert.ok(!v.get('https://dot.birch.example'));
  await v.openDetails(1);
  assert.ok(v.get('Send Dot read receipts · Off'));
  assert.ok(v.get('Version unknown'));
  await v.get('Permissions').onclick();
  assert.equal(v.get('Permissions').tag,'button');
  const custom=()=>v.all().find(n=>n.tag==='textarea' && n['aria-label']==='Custom instructions');
  assert.ok(v.get('Custom instructions'));
  assert.equal(custom().value,peerDefault);
  const shared='Share only the title of the book we chose for the next meeting.';
  assert.ok(v.get(shared));
  v.get('Revoke sharing').onclick();
  await v.get('Confirm removal').onclick();
  assert.ok(!v.get(shared));
  assert.ok(!v.get('Add rule'));
  v.get('All connections').onclick();
  await v.channel().onclick();
  await v.get('Permissions').onclick();
  assert.ok(custom().value.length>0);
  assert.ok(!v.get('Approved sharing') && !v.get('Add rule'));
  v.get('Revoke access').onclick();
  const modal=v.all().find(n=>n.tag==='dialog' && n.open);
  assert.equal(modal?.role,'alertdialog');
  assert.ok(v.get('Confirm revocation'));
  v.get('Cancel').onclick();
  assert.equal(modal.open,false);
  assert.ok(!v.get('Confirm revocation'));
  assert.ok(!v.get('Revoke access').hidden);
  assert.ok(v.get('a'.repeat(64)));
  await v.get('Details').onclick();
  assert.ok(!v.get('Revoke access') && !v.get('Custom instructions') && !custom());
  assert.ok(v.get('Last read receipt from peer Dot'));
  assert.ok(v.get('Send Dot read receipts · On') && !v.get('Send Dot read receipts · Off'));
  assert.match(v.strings(),/Peer reports v\d+\.\d+\.\d+/);
  assert.ok(!v.get('Version unknown'));
  await v.get('Messages').onclick();
  const messages=()=>v.all().filter(n=>n.className==='hist-body');
  assert.equal(messages().length,7);
  assert.equal(messages()[0].textContent,'How about a walk by the lake?');
  assert.ok(v.get('Original expired'));
  assert.ok(v.get('Download'));
  assert.ok(v.get('Read by peer Dot'));
  assert.ok(v.get('Receipt sent'));
  assert.ok(!v.get('Preview') && !v.get('Load image'));
  const shown=()=>v.all().some(n=>n.tag==='img' && n.src?.startsWith('blob:'));
  for(let i=0;i<100 && !shown();i++)await new Promise(resolve=>setTimeout(resolve,1));
  assert.ok(shown());
  const search=v.all().find(n=>n.tag==='input' && n.type==='search');
  search.value='marker';
  await v.get('Search').onclick();
  assert.equal(messages().length,1);
  await v.get('Inspect').onclick();
  await v.get('notice').onclick();
  assert.ok(v.get('synthetic-preview-only'));
  await v.get('Events').onclick();
  assert.equal(messages().length,0);
  assert.ok(payloads(v).some(n=>n.tag==='pre' && JSON.parse(n.textContent).kind==='agent.read.ok'));
  assert.ok(v.get('synthetic-preview-only') && !v.get('View saved message'));
  await eventRows(v).find(n=>n.tag==='button' && rowText(n).includes('agent.read.ok')).onclick();
  v.get('View saved message').onclick();
  await new Promise(done=>setImmediate(done));
  assert.equal(messages().length,1);
  assert.equal(payloads(v).length,0);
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
  assert.doesNotMatch(v.strings(),/History limit|Set a message limit/);
  await v.get('Delete').onclick();
  assert.ok(v.get('Delete message'));
  v.get('Keep').onclick();
  assert.ok(!v.get('Clear history') && !v.get('Clear all history'));
  assert.equal(v.all().find(n=>n.className==='hist-feed').scrollTop,undefined);
  assert.equal(messages().length,7);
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
    await rendered.openDetails();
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
  const v=await view(data,args=>args.op==='conversation_history'?emptyHistory():new Promise(done=>resolve=done));
  const channel=v.channel();
  const panel=v.page();
  assert.equal(channel.tag,'button');
  assert.equal(panel.hidden,true);
  await channel.onclick();
  assert.equal(panel.hidden,false);
  assert.deepEqual(v.calls.slice(2),[readHistory]);
  const pending=v.get('Permissions').onclick();
  assert.deepEqual(v.calls.at(-1),{op:'access_detail',selector});
  let stopped=false;
  panel.onkeydown({key:'Escape',preventDefault(){stopped=true;}});
  assert.equal(stopped,true);
  assert.equal(panel.hidden,true);
  assert.equal(channel.focused,true);
  assert.equal(panel.children.length,0);
  assert.equal(channel['aria-expanded'],undefined);
  await v.channel(1).onclick();
  assert.deepEqual(v.calls.at(-1),{...readHistory,selector:'another-row'});
  resolve(Response.json({row:{id:'first',direct:true,peer:'demo',host:'inert.example',fingerprint:'mock',
    connection:{state:'active'},sharing:{policy:'do not leak'}},host:false,subscribed:true}));
  await pending;
  assert.doesNotMatch(v.strings(),/do not leak|Revoke access|inert.example/);
  assert.equal(v.calls.length,5);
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

const site='https://test.apricot.chatgpt.site',pin='d'.repeat(64),audience='peer-local';
async function settingsPage({scope='post',durable=true,override,fail}={}) {
  const snapshotData=withHistory(), now=snapshotData.asOf;
  const grant={id:audience,status:'active',site,fingerprint:pin,scope,exp:durable?null:now+3600000};
  Object.assign(snapshotData.channels[0],{durable,scope,expiresAt:grant.exp});
  const row={id:'local-room',title,direct:{site,fingerprint:pin},members:[grant],mode:'all',
    connection:durable?{title,scope,state:'active',channel:'channel-0'}:undefined};
  const incoming={instructions:peerDefault,defaultInstructions:peerDefault,source:'default',revision:'none',updatedAt:null};
  const local={room:row.id,channel:durable?'channel-0':null,peer:audience,site,fingerprint:pin,
    scope,title,durable,expiresAt:grant.exp,instructions:'Suggest quiet outings.',source:'owner_chat',revision:'r-initial',
    updatedAt:now-3600000,canShare:durable,sharing:{active:false,policy:'',revision:'none',expiresAt:null},
    defaultInstructions:peerDefault,incoming,...override};
  function localResponse(){
    return Response.json({...local,effectiveInstructions:local.instructions||local.defaultInstructions});
  }
  let writes=0;
  const v=await view(snapshotData,async args=>{
    const error=fail?.(args);
    if(error)return error;
    const changed=()=>({revision:'v-'+(++writes),source:'owner_site',updatedAt:Date.now()});
    switch(args.op) {
      case 'conversation_history':return emptyHistory();
      case 'access_detail': return Response.json({row,host:true,subscribed:true});
      case 'incoming_settings':return Response.json(incoming);
      case 'set_incoming':return Response.json(Object.assign(incoming,changed(),
        {instructions:args.instructions||peerDefault}));
      case 'connection_settings':return localResponse();
      case 'set_connection_instructions':
        Object.assign(local,changed(),{instructions:args.instructions});
        return localResponse();
      case 'set_sharing': {
        local.sharing={policy:args.policy,active:!!args.policy,expiresAt:args.expiresAt,...changed()};
        return Response.json({revision:local.sharing.revision});
      }
      default: throw Error('Unexpected operation '+args.op);
    }
  });
  const edit=label=>v.all().find(x=>x.tag==='textarea' && x['aria-label']===label);
  return {...v,local,edit,permissions:async()=>{
    await v.channel().onclick();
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
  assert.ok(v.get(peerDefault));
  assert.equal(trigger['aria-expanded'],'true');
  assert.ok(!v.get('Reset to default'));
  v.get('Edit instructions').onclick();
  const field=v.edit('Instructions');
  assert.equal(field.value,peerDefault);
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
  assert.ok(v.get(peerDefault));
  assert.ok(!v.get('Reset to default'));
  v.get('Edit instructions').onclick();
  const abandoned=v.edit('Instructions'),stale=v.get('Save instructions');
  await trigger.onclick();
  assert.equal(abandoned.value,'');
  assert.ok(!v.get(peerDefault));
  await stale.onclick();
  assert.equal(v.calls.length,5);
});

test('Permissions opens directly on the editable default without writing any preferences or grants',async()=>{
  const v=await settingsPage({override:{instructions:'',source:'default'}});
  await v.permissions();
  const nodes=v.all();
  const field=v.edit('Custom instructions');
  assert.equal(nodes.find(n=>n.tag==='h4').textContent,'Custom instructions');
  assert.equal(field.value,peerDefault);
  assert.ok(!field.hidden && !field.disabled && !field.readOnly);
  assert.equal(nodes.filter(n=>n.tag==='textarea').length,1);
  for (const label of [pin,'Revoke access']) {
    assert.ok(nodes.indexOf(field)<nodes.indexOf(v.get(label)),label);
  }
  assert.ok(!v.get('Edit instructions') && !v.get('Reset to default'));
  assert.doesNotMatch(v.strings(),/PNG|file needs your own decision/i);
  for(const bad of ['   ','x'.repeat(501)]){
    field.value=bad;
    field.oninput();
    await v.get('Save instructions')?.onclick();
  }
  assert.equal(v.calls.length,5);
  assert.equal(v.local.instructions,'');
  const draft='<img src=x> Alert me for every update.';
  field.value=draft;
  field.oninput();
  const save=v.get('Save instructions');
  assert.ok(!save.hidden && !save.disabled);
  await Promise.all([save.onclick(),save.onclick()]);
  assert.deepEqual(v.calls.slice(5),[{op:'set_connection_instructions',selector,peer:audience,
    fingerprint:pin,revision:'r-initial',instructions:draft}]);
  assert.equal(v.edit('Custom instructions').value,draft);
  assert.ok(!v.all().some(n=>n.tag==='img'));
  assert.equal(v.local.sharing.active,false);
});

test('leaving Permissions discards a draft and invalidates its save control',async()=>{
  for(const action of ['details','hide','switch']){
    const v=await settingsPage();
    await v.permissions();
    const field=v.edit('Custom instructions');
    field.value='Unsaved private instructions';
    field.oninput();
    const save=v.get('Save instructions');
    if(action==='details')await v.get('Details').onclick();
    if(action==='hide'){v.doc.hidden=true;v.hooks.visibilitychange();}
    if(action==='switch')v.get('All connections').onclick();
    assert.equal(field.value,'');
    assert.ok(!v.edit('Custom instructions'));
    await save.onclick();
    assert.equal(v.calls.length,5);
    assert.equal(v.local.instructions,'Suggest quiet outings.');
  }
});

test('peer guidance changes only the pinned local context, independently of sharing and the Site-wide rule',async()=>{
  for(const scope of ['post','negotiate','read'])for(const durable of scope==='read'?[false]:[true,false]){
    const v=await settingsPage({scope,durable});
    await v.permissions();
    assert.deepEqual(v.calls.slice(2),[readHistory,{op:'access_detail',selector},{op:'connection_settings',selector}]);
    assert.ok(v.get('Custom instructions'));
    assert.doesNotMatch(v.strings(),/Active here · until revoked|Messaging · Until revoked/i);
    if(scope==='read')assert.match(v.strings(),/notifications only/i);
    assert.ok(!v.get('Add rule') && !v.get('Approved sharing'));
    assert.ok(!v.get(peerDefault));
    const field=v.edit('Custom instructions');
    assert.equal(field.value,'Suggest quiet outings.');
    assert.equal(field.maxLength,500);
    assert.ok(!v.get('Edit instructions'));
    assert.ok(!v.all().some(n=>n.tag==='button' && n.textContent==='Save instructions' && !n.hidden));
    field.value='Avoid noisy venues.';
    field.oninput();
    await v.get('Save instructions').onclick();
    const target={op:'set_connection_instructions',selector,peer:audience,fingerprint:pin};
    assert.deepEqual(v.calls.at(-1),{...target,revision:'r-initial',instructions:'Avoid noisy venues.'});
    assert.equal(v.edit('Custom instructions').value,'Avoid noisy venues.');
    await v.get('Reset to default').onclick();
    assert.deepEqual(v.calls.at(-1),{...target,revision:'v-1',instructions:''});
    assert.equal(v.edit('Custom instructions').value,peerDefault);
    assert.ok(!v.get('Reset to default'));
    assert.equal(v.calls.length,7);
  }
});

function activeShare(){
  return {active:true,policy:'Only available meeting times. <script>never run</script>',
    expiresAt:Date.now()+3600000,revision:'r-sharing'};
}

test('existing sharing is visible below instructions and only revocable for this exact approved peer',async()=>{
  const sharing=activeShare();
  const v=await settingsPage({override:{sharing}});
  await v.permissions();
  assert.equal(v.get(sharing.policy).tag,'p');
  assert.equal(v.all().filter(n=>n.textContent===sharing.policy).length,1);
  assert.ok(!v.all().some(n=>n.tag==='script' || n.type==='datetime-local'));
  assert.equal(v.all().filter(n=>n.tag==='textarea').length,1);
  assert.ok(v.all().indexOf(v.edit('Custom instructions'))<v.all().indexOf(v.get('Approved sharing')));
  assert.match(v.strings(),/Expires /);
  assert.doesNotMatch(v.strings(),/Add rule|Edit rule|Review sharing|Approve sharing|What may your Dot share/);
  const field=v.edit('Custom instructions');
  field.value='Ask before proposing changes.';
  field.oninput();
  await v.get('Save instructions').onclick();
  assert.equal(v.local.sharing,sharing);
  assert.deepEqual(v.calls.slice(5),[{op:'set_connection_instructions',selector,peer:audience,
    fingerprint:pin,revision:'r-initial',instructions:'Ask before proposing changes.'}]);
  assert.ok(v.get(sharing.policy));
  v.get('Revoke sharing').onclick();
  const stale=v.get('Confirm removal');
  const modal=v.all().find(n=>n.tag==='dialog' && n.open);
  assert.equal(modal?.role,'alertdialog');
  v.get('Cancel').onclick();
  assert.equal(modal.open,false);
  await stale.onclick();
  assert.equal(v.calls.length,6);
  v.get('Revoke sharing').onclick();
  const confirm=v.get('Confirm removal');
  await Promise.all([confirm.onclick(),confirm.onclick()]);
  const target={op:'set_sharing',selector,peer:audience,fingerprint:pin,channel:'channel-0'};
  assert.deepEqual(v.calls.slice(6),[{...target,revision:'r-sharing',policy:'',expiresAt:null},
    {op:'connection_settings',selector}]);
  assert.ok(!v.get('Add rule') && !v.get('Approved sharing') && !v.get('Revoke sharing'));
  assert.ok(!v.get(sharing.policy));
  assert.equal(v.edit('Custom instructions').value,'Ask before proposing changes.');
});

test('revoking a sharing rule keeps an unsaved instruction draft only while its source revision is current',async()=>{
  for(const concurrent of [true,false]){
    const sharing=activeShare();
    const v=await settingsPage({override:{sharing}});
    await v.permissions();
    const input=v.edit('Custom instructions');
    input.value='Tell me about schedule changes.';
    input.oninput();
    if(concurrent)Object.assign(v.local,{revision:'newer',instructions:'My latest preference.'});
    v.get('Revoke sharing').onclick();
    await v.get('Confirm removal').onclick();
    assert.equal(v.edit('Custom instructions').value,concurrent?'My latest preference.':'Tell me about schedule changes.');
    assert.equal(input.value,'');
    assert.equal(v.local.sharing.active,false);
    assert.equal(v.local.instructions,concurrent?'My latest preference.':'Suggest quiet outings.');
    assert.deepEqual(v.calls.slice(5).map(a=>a.op),['set_sharing','connection_settings']);
  }
});

test('expired, unbound or inactive rules stay hidden and settings failures leave revocation usable',async()=>{
  const policy='Only share opening hours.';
  for(const override of [{active:true,expiresAt:Date.now()-60000},{active:false,expiresAt:null}]){
    const v=await settingsPage({override:{sharing:{revision:'opaque',policy,...override}}});
    await v.permissions();
    assert.ok(!v.get(policy));
    assert.ok(!v.get('Revoke sharing'));
    assert.ok(!v.get('Add rule') && !v.get('Approved sharing'));
  }
  for (const mismatch of [{channel:'wrong'},{fingerprint:'b'.repeat(64)},{title:'different'},{scope:'read'},null]) {
    const v=await settingsPage({override:mismatch,fail:args=>!mismatch && args.op==='connection_settings' &&
      Response.json({error:'unavailable'},{status:409})});
    await v.permissions();
    assert.match(v.strings(),/Instructions unavailable/);
    assert.ok(!v.get('Add rule'));
    assert.ok(!v.get('Edit instructions') && !v.get('Save instructions') && !v.edit('Custom instructions'));
    assert.ok(v.get('Revoke access'));
  }
  const v=await settingsPage({fail:args=>args.op==='set_connection_instructions' &&
    Response.json({error:'changed'},{status:409})});
  await v.permissions();
  const clear=v.get('Reset to default');
  await clear.onclick();
  await clear.onclick();
  assert.match(v.strings(),/Change unconfirmed/);
  assert.ok(v.get('Revoke access'));
  assert.equal(v.calls.length,6);
});

test('switching connections, leaving Permissions and hiding invalidate sharing revocations and stale responses',async()=>{
  for (const action of ['switch','details','hide']) {
    const sharing=activeShare();
    const v=await settingsPage({override:{sharing}});
    await v.permissions();
    v.get('Revoke sharing').onclick();
    const actionButton=v.get('Confirm removal');
    if(action==='switch'){
      v.get('All connections').onclick();
      await v.channel(1).onclick();
    }
    if(action==='details')await v.get('Details').onclick();
    if(action==='hide'){v.doc.hidden=true;v.hooks.visibilitychange();}
    await actionButton.onclick();
    assert.equal(v.calls.length,5);
    assert.ok(!v.get(sharing.policy));
  }
  let finish;
  const v=await settingsPage({fail:args=>args.op==='connection_settings' && new Promise(done=>finish=done)});
  await v.channel().onclick();
  const pending=v.get('Permissions').onclick();
  await new Promise(done=>setImmediate(done));
  await v.get('Details').onclick();
  finish(Response.json(v.local));
  await pending;
  assert.ok(!v.get('Suggest quiet outings.') && !v.edit('Custom instructions'));
});

test('older events skips overlapping pages even after opening the most recent line',async()=>{
  const {data,archive,items,ref,detail}=packetFixture();
  const next={...items[0],ref:archive+'.'+uid(),kind:'peer.read',at:items[0].at-900};
  const pages=[{items,next:40},{items,next:20},{items:[next],next:null}];
  const v=await view(data,a=>Response.json(a.op==='protocol_detail'?detail:pages.shift()));
  await v.channel().onclick();
  await eventButton(v,'Delivery accepted').onclick();
  assert.deepEqual(v.calls.at(-1),{op:'protocol_detail',ref});
  await v.get('Older events').onclick();
  assert.equal(eventRows(v).length,3);
  assert.ok(eventButton(v,'peer.read'));
  assert.ok(!v.get('signed-data'));
  assert.ok(v.get('Older events').hidden);
  assert.deepEqual(v.calls.slice(-2).map(c=>c.before),[40,20]);
});
