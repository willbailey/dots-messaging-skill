import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {historyPanel,logStyles} from '../dot-messaging/assets/site/src/log.mjs';

const now=Date.parse('2025-05-04T17:28:00Z'), selector='synthetic-selector';
const first={message:randomUUID(),direction:'incoming',at:now-60000,text:'<img src=x onerror="bad()">',
  attachment:{name:'<em>map.pdf</em>',sha256:'a'.repeat(64),size:1543}};
const second={message:randomUUID(),direction:'outgoing',at:now,text:'See you there'};
const result={items:[second,first],next:null,count:2,capacity:null,enabled:true};
const fixture=(api,options={})=>{
  let authed=true;
  const calls=[],renders=[],controls=[],releases=[],refreshes=[],scrolls=[];
  const add=(parent,tag,text='',className='')=>{
    const result={tag,textContent:text,className,children:[],setAttribute(k,v){this[k]=v;},
      scrollIntoView(opts){scrolls.push([this,opts]);},replaceChildren(){this.children=[];},set innerHTML(v){assert.fail('HTML injection');}};
    parent?.children.push(result);
    return result;
  };
  const root=add(null,'section');
  // Execute exactly as a standalone browser function, with no module globals.
  const panel=Function('document','return ('+historyPanel.toString()+')')({createElement:tag=>add(null,tag)});
  const cleanup=panel({parent:root,selector,peerLabel:'Synthetic peer',valid:()=>authed,add,
    when:ms=>new Date(ms).toISOString(),refresh:()=>refreshes.push(true),
    call:async(op,args)=>{calls.push({op,...args});return api(op,args);},
    openPacket:(el,record)=>{renders.push(record);add(el,'pre',record.body);},
    attachmentControl:props=>{controls.push(props);return ()=>releases.push(props.item.message);},...options});
  const tree=el=>el.hidden?[]:[el,...el.children.flatMap(tree)];
  const all=()=>tree(root);
  const get=(label,index=0)=>all().filter(n=>n.textContent===label)[index];
  const click=(label,index=0)=>{const el=get(label,index);assert.ok(el?.onclick,label);return el.onclick();};
  return {all,get,click,calls,controls,releases,renders,cleanup,refreshes,scrolls,lock:()=>authed=false,
    strings:()=>all().map(n=>n.textContent).join(' '),input:()=>all().find(n=>n.tag==='input')};
};
const settle=()=>new Promise(r=>setImmediate(r));

test('chat history stays private until opened, uses chronological bubbles and inert metadata, clears file resources',async()=>{
  const v=fixture(()=>result);
  assert.equal(v.calls.length,0);
  await v.click('View history');
  assert.deepEqual(v.calls,[{op:'conversation_history',selector,limit:20}]);
  assert.deepEqual(v.all().filter(el=>el.className==='hist-body').map(el=>el.textContent),[first.text,second.text]);
  assert.ok(v.get('Your Dot') && v.get('Synthetic peer') && v.get('Sent') && v.get('Received'));
  assert.equal(v.all().find(el=>el.tag==='time').dateTime,new Date(first.at).toISOString());
  assert.equal(v.get(first.attachment.name).tag,'bdi');
  assert.equal(v.get(first.text).tag,'bdi');
  assert.ok(!v.all().some(el=>['a','img','script','iframe'].includes(el.tag)));
  assert.equal(v.controls.length,1);
  assert.equal(v.controls[0].selector,selector);
  assert.ok(v.controls[0].valid());
  const old=v.get('Delete');
  v.click('Hide history');
  assert.deepEqual(v.releases,[first.message]);
  assert.ok(!v.controls[0].valid());
  assert.ok(!v.get(first.text));
  await old.onclick();
  assert.equal(v.calls.length,1);
  v.cleanup();
  assert.equal(v.strings().trim(),'');
  assert.match(logStyles,/hist-bubble/);
});

test('chat queues at most two local image renders and drops work for a closed history page',async()=>{
  const items=Array.from({length:8},()=>({...first,message:randomUUID()}));
  const v=fixture(()=>({...result,items,count:items.length}));
  await v.click('View history');
  const active=[];
  let started=0;
  for(const c of v.controls) c.schedule(()=>new Promise(resolve=>{started++;active.push(resolve);}));
  assert.equal(started,2);
  active.shift()();
  await settle();
  assert.equal(started,3);
  v.click('Hide history');
  for(const finish of active)finish();
  await settle();
  assert.equal(started,3);
  v.cleanup();
});

test('the conversation uses document scrolling with no clipped feed or bulk erase controls',async()=>{
  let opened;
  const v=fixture((op,{before})=>({...result,next:before?null:89}),{onOpen:task=>{opened=task;}});
  await opened;
  const css=logStyles.match(/\.hist-feed\{([^}]*)\}/)?.[1];
  assert.ok(css);
  assert.doesNotMatch(css,/height:|overflow|scroll-padding/);
  const feed=v.all().find(n=>n.className==='hist-feed');
  assert.equal(feed.tabindex,undefined);
  assert.ok(!('scrollTop' in feed));
  assert.deepEqual(v.scrolls,[],'opening keeps the page header in view');
  await v.click('Older messages');
  await v.click('Newer');
  v.input().value='map';
  await v.click('Search');
  await v.click('Reset search');
  assert.deepEqual(v.scrolls.map(([el,position])=>[el.className,position.block]),
    Array.from({length:4},()=>['hist-search','nearest']));
  assert.ok(!v.get('Clear history') && !v.get('Clear all history'));
  assert.ok(!v.calls.some(({op})=>op!=='conversation_history'));
  const exact=fixture(()=>({...result,items:[first]}),{initialMessage:first.message,onOpen:task=>{opened=task;}});
  await opened;
  assert.equal(exact.scrolls[0][0].textContent,'Saved message');
  assert.ok(exact.get(first.text) && !exact.get(second.text));
});

test('only a recorded Dot read adds a timestamp to the original message, in the correct direction',async()=>{
  const local=now+5000,peer=now+7000;
  const v=fixture(()=>({...result,items:[{...second,agentReadAt:peer},{...first,agentReadAt:local}]}));
  await v.click('View history');
  const stamps=v.all().filter(n=>n.className==='hist-line hist-read');
  assert.deepEqual(stamps.map(n=>n.children[0].textContent),['Receipt sent','Read by peer Dot']);
  assert.deepEqual(stamps.map(n=>n.children[1].dateTime),[local,peer].map(ms=>new Date(ms).toISOString()));
  assert.doesNotMatch(v.strings(),/seen by|opened by|file inspected/i);
  assert.deepEqual(v.calls,[{op:'conversation_history',selector,limit:20}]);
  for(const agentReadAt of [undefined,null,0,'yesterday',Infinity,Number.MAX_SAFE_INTEGER]){
    const bad=fixture(()=>({...result,items:[{...second,agentReadAt},first]}));
    await bad.click('View history');
    assert.ok(bad.get('Sent') && bad.get('Received'));
    assert.doesNotMatch(bad.strings(),/acknowledged reading|read receipt|unread/i);
  }
});

test('bounded search follows sparse pages, can go back, and never exposes old results on a failed read',async()=>{
  const v=fixture((op,{before,query})=>{
    assert.equal(op,'conversation_history');
    if(!query) return result;
    if(query==='error') throw Error('internal server error');
    return before?{...result,items:[first]}:{...result,items:[],next:785};
  });
  await v.click('View history');
  v.input().value='  map  ';
  await v.input().onkeydown({key:'Enter',preventDefault(){}});
  assert.deepEqual(v.calls.at(-1),{op:'conversation_history',selector,limit:20,query:'map'});
  assert.match(v.strings(),/Continue to older messages/);
  await v.click('Older messages');
  assert.equal(v.calls.at(-1).before,785);
  assert.ok(v.get(first.text));
  await v.click('Newer');
  assert.equal(v.calls.at(-1).before,undefined);
  assert.ok(!v.get(first.text));
  await v.click('Reset search');
  assert.ok(v.get(first.text) && v.get(second.text));
  v.input().value='error';
  await v.click('Search');
  assert.match(v.strings(),/Refresh to check access/);
  assert.ok(!v.get(first.text) && !v.strings().includes('internal server error'));
});

test('linked record opens precisely its message and fetches related packets only on demand',async()=>{
  const v=fixture((op,{message,before})=>{
    if(op==='conversation_history') return message?{...result,items:[first]}:result;
    if(op==='message_protocol') return {items:[{at:now,direction:'incoming',ref:before?'p2':'p1',
      kind:before?'notice':'read.ok'}],next:before?null:20};
    if(op==='protocol_detail') return {body:'<b>inert</b>'};
    assert.fail(op);
  },{initialMessage:first.message});
  await settle();
  assert.deepEqual(v.calls,[{op:'conversation_history',selector,message:first.message}]);
  assert.ok(v.get(first.text) && !v.get(second.text) && !v.get('Clear history'));
  await v.click('Inspect');
  assert.deepEqual(v.calls.at(-1),{op:'message_protocol',selector,message:first.message});
  assert.ok(v.get(first.attachment.sha256));
  assert.equal(v.renders.length,0);
  await v.click('Older packets');
  assert.equal(v.calls.at(-1).before,20);
  await v.click('notice');
  assert.deepEqual(v.calls.at(-1),{op:'protocol_detail',ref:'p2'});
  assert.ok(v.get('<b>inert</b>'));
  await v.click('Close details');
  assert.ok(!v.get('<b>inert</b>'));
  await v.click('Back to conversation');
  assert.ok(v.get(second.text));
  const mismatch=fixture(()=>result,{initialMessage:first.message});
  await settle();
  assert.ok(!mismatch.get(second.text));
});

test('single-message deletion previews exact scope, cancels cleanly, prevents double submits and refreshes without re-reading text',async()=>{
  let complete;
  const v=fixture((op,{message})=>{
    if(op==='conversation_history')return result;
    if(op==='history_purge')return {revision:'one',count:1,packets:2};
    if(op==='delete_history')return new Promise(r=>complete=r);
    assert.fail(op);
  });
  await v.click('View history');
  await v.click('Delete');
  assert.deepEqual(v.calls.at(-1),{op:'history_purge',selector,message:first.message});
  assert.match(v.strings(),/1 message and 2 protocol records/);
  const cancelled=v.get('Delete message');
  await v.click('Keep');
  await cancelled.onclick();
  assert.equal(v.calls.length,2);
  assert.ok(!v.get('Clear history'));
  await v.click('Delete');
  assert.deepEqual(v.calls.at(-1),{op:'history_purge',selector,message:first.message});
  assert.match(v.strings(),/1 message and 2 protocol records/);
  assert.match(v.strings(),/Separately saved files/);
  const submit=v.get('Delete message');
  const pending=submit.onclick();
  assert.ok(!v.get(first.text));
  await submit.onclick();
  assert.deepEqual(v.calls.at(-1),{op:'delete_history',selector,message:first.message,revision:'one',confirm:true});
  assert.equal(v.calls.length,4);
  complete({deleted:true,enabled:true});
  await pending;
  assert.equal(v.refreshes.length,1);
  assert.equal(v.calls.length,4);
});

test('a single purge never expands to a whole connection and changed revisions require a fresh decision',async()=>{
  const expanded=fixture(op=>op==='conversation_history'?result:{revision:'bad',count:2,packets:8});
  await expanded.click('View history');
  await expanded.click('Delete');
  assert.ok(!expanded.get('Delete message'));
  assert.equal(expanded.calls.length,2);
  const v=fixture(op=>{
    if(op==='conversation_history') return result;
    if(op==='history_purge') return {revision:'expected',count:1,packets:0};
    throw Error('history_changed');
  });
  await v.click('View history');
  await v.click('Delete',1);
  const submit=v.get('Delete message');
  await submit.onclick();
  await submit.onclick();
  assert.equal(v.calls.length,3);
  assert.deepEqual(v.calls[2],{op:'delete_history',selector,message:second.message,revision:'expected',confirm:true});
  assert.ok(!v.get(second.text));
  assert.match(v.strings(),/Deletion unconfirmed/);
});

test('late message and packet results are discarded, stale confirmation never acts after loss of access',async()=>{
  let resolve;
  const wait=()=>new Promise(r=>resolve=r);
  const a=fixture(wait);
  const opening=a.click('View history');
  a.cleanup();
  resolve(result);
  await opening;
  assert.ok(!a.get(first.text));
  const b=fixture(op=>op==='conversation_history'?result:op==='history_purge'?{revision:'r',count:1,packets:1}:
    op==='message_protocol'?{items:[{kind:'notice',at:now,direction:'incoming',ref:'p'}],next:null}:wait());
  await b.click('View history');
  await b.click('Inspect');
  const fetching=b.click('notice');
  await b.click('Delete',1);
  resolve({body:'private response'});
  await fetching;
  assert.equal(b.renders.length,0);
  b.lock();
  await b.click('Delete message');
  assert.equal(b.calls.at(-1).op,'history_purge');
});
