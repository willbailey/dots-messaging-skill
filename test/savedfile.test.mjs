import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {attachmentControl,savedFileStyles} from '../dot-messaging/assets/site/src/savedfile.mjs';

const file={state:'retained',preview:true,download:true};
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR42mP8z8BQDwAFggJ/lq3E9wAAAABJRU5ErkJggg==','base64');
const response=bytes=>({sha256:createHash('sha256').update(bytes).digest('hex'),data:bytes.toString('base64')});
const meta={size:png.length,sha256:response(png).sha256,name:'synthetic.png',mime:'image/png'};

function panel(api,{attachment=meta,status=file}={}) {
  const calls=[],links=[],blobs=new Map(), selector='fake-selector',message=randomUUID();
  const add=(parent,tag,textContent='',className='')=>{
    const el={tag,textContent,className,children:[],setAttribute(k,v){this[k]=v;},
      replaceChildren(){this.children=[];},
      set innerHTML(v){assert.fail('Untrusted HTML');},
      click(){assert.equal(tag,'a');links.push({href:this.href,download:this.download,rel:this.rel});},
      remove(){parent.children=parent.children.filter(child=>child!==this);}};
    parent?.children.push(el);
    return el;
  };
  let valid=true;
  const root=add(null,'div');
  const browser=Function('URL','return ('+attachmentControl.toString()+')')({
    createObjectURL(blob){const url='blob:'+randomUUID();blobs.set(url,blob);return url;},
    revokeObjectURL(url){assert.ok(blobs.delete(url));}
  });
  const cleanup=browser({parent:root,item:{message,file:status,attachment},selector,add,
    valid:()=>valid,call:async(op,input)=>{calls.push({op,...input});return api(input);}});
  const tree=el=>[el,...el.children.flatMap(tree)];
  const all=()=>tree(root);
  const click=text=>all().find(el=>el.textContent===text).onclick();
  return {calls,all,click,blobs,links,cleanup,selector,message,lock:()=>valid=false,
    text:()=>all().map(el=>el.textContent).join(' ')};
}

test('a click requests only the selected file and mode, paints a verified Blob and releases every URL',async()=>{
  const v=panel(()=>response(png));
  try {
    assert.equal(v.calls.length,0);
    assert.equal(v.all().some(el=>el.tag==='img'),false);
    await v.click('Preview');
    assert.deepEqual(v.calls,[{op:'saved_file',selector:v.selector,message:v.message,mode:'preview'}]);
    const img=v.all().find(el=>el.tag==='img');
    assert.match(img.src,/^blob:/);
    assert.equal(v.blobs.get(img.src).type,'image/png');
    await v.click('Hide preview');
    assert.equal(v.blobs.size,0);
    assert.equal(v.calls.length,1);
    await v.click('Download');
    assert.equal(v.links.length,1);
    assert.deepEqual(v.calls.at(-1),{op:'saved_file',selector:v.selector,message:v.message,mode:'download'});
    const [{href,download,rel}]=v.links;
    assert.match(href,/^blob:/);
    assert.equal(download,'attachment-synthetic.png');
    assert.equal(rel,'noreferrer');
    assert.equal(v.blobs.get(href).type,'application/octet-stream');
    assert.deepEqual(Buffer.from(await v.blobs.get(href).arrayBuffer()),png);
    assert.ok(!v.all().some(el=>el.tag==='a'));
    await v.click('Preview');
    assert.equal(v.blobs.size,2);
  } finally {v.cleanup();}
  assert.equal(v.blobs.size,0);
  assert.equal(v.text(),'');
  assert.match(savedFileStyles,/saved-file-picture/);
});

test('opaque downloads cannot choose an executable name and invalid responses produce no Blob or peer error',async()=>{
  const raw=Buffer.from('<script>alert(1)</script>');
  const v=panel(()=>response(raw),{attachment:{...meta,name:'../../unsafe.html',size:raw.length,
      sha256:response(raw).sha256,mime:'image/png'}});
  try {
    assert.ok(!v.text().includes('Preview'));
    await v.click('Download');
    assert.match(v.links[0].download,/^attachment-[0-9a-f]{12}\.bin$/);
  } finally {v.cleanup();}
  for(const broken of [()=>response(raw),()=>({...response(png),sha256:'0'.repeat(64)}),
    ()=>{throw Error('sensitive ticket');},()=>({data:'%'})]) {
    const ui=panel(broken);
    try {
      await ui.click('Preview');
      assert.match(ui.text(),/Couldn’t verify/);
      await ui.click('Download');
      assert.doesNotMatch(ui.text(),/sensitive ticket|script/);
      assert.equal(ui.links.length,0);
      assert.equal(ui.blobs.size,0);
    } finally {ui.cleanup();}
  }
});

test('unavailable, oversized and expired files never auto-fetch, double clicks and stale results cannot leak bytes',async()=>{
  for(const state of ['unavailable','expired','large']) {
    const v=panel(()=>assert.fail(),{status:{state,preview:false,download:false}});
    assert.equal(v.all().some(el=>el.tag==='button'),false);
    assert.equal(v.calls.length,0);
    if (state==='large') assert.match(v.text(),/resumable/);
  }
  let respond;
  const ui=panel(()=>new Promise(resolve=>{respond=resolve;}));
  const pending=ui.click('Preview');
  await ui.click('Download');
  assert.equal(ui.calls.length,1);
  ui.lock();
  respond(response(png));
  await pending;
  await ui.click('Download');
  assert.equal(ui.calls.length,1);
  assert.equal(ui.blobs.size,0);
  assert.equal(ui.links.length,0);
  ui.cleanup();
});

test('the browser ceiling cannot be bypassed through a forged click or changed pin on a retained local file',async()=>{
  const {savedFile,savedFileStatus}=await import('../dot-messaging/assets/site/src/files.mjs');
  const now=Date.now(),room=randomUUID(),message=randomUUID(),channel=randomUUID();
  const peerSite='https://synthetic-peer.example',fingerprint='3'.repeat(64),owner='local-owner';
  const attachment={...meta,size:5*1024*1024+1,attachment:randomUUID()};
  const item={room,channel,message,peerSite,fingerprint,direction:'outgoing',at:now,attachment};
  const grant={peerSite,fingerprint,channel,localKey:'local'};
  const kept={...attachment,room,channel,message,grant};
  const s={directOnly:true,owner,key:{kid:'local'},links:[],keptFiles:[kept],
    rooms:[{id:room,closed:true,direct:{site:peerSite,fingerprint}}]};
  const ctx={clock:()=>now,bucket:{get:()=>assert.fail('unexpected fetch')},db:{
    read:async()=>({s}),historyItem:async()=>item,change:()=>assert.fail('unexpected write')
  }};
  const click=()=>savedFile(ctx,{},room,owner,{message,mode:'download'});
  assert.deepEqual(savedFileStatus(ctx,s,item),{state:'large',preview:false,download:false});
  await assert.rejects(click,/use_transfer_helper/);
  grant.fingerprint='4'.repeat(64);
  assert.equal(savedFileStatus(ctx,s,item).state,'unavailable');
  await assert.rejects(click,/changed_grant/);
  grant.fingerprint=fingerprint;
  kept.size=attachment.size=5*1024*1024;
  assert.equal(savedFileStatus(ctx,s,item).state,'retained');
  item.direction='incoming';
  assert.equal(savedFileStatus(ctx,s,item).state,'unavailable');
});
