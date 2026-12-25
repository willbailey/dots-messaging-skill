import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as settle} from 'node:timers/promises';
import {client} from '../dot-messaging/assets/site/src/ui.mjs';

// Run the exact /client.js module body. A second browser window can change
// the active account while the original tab remains visible on screen.
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const run = new AsyncFunction('document','window','location','navigator','fetch','setTimeout','clearTimeout',client);
const origin = 'https://owner.synthetic.chatgpt.site';
const avatar = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const revision = 'e13037ec-bf72-4bea-840a-932238d16a72';
const snapshot = topic => ({
  asOf:Date.now(), events:[],
  channels:[{topic,origin:'https://peer.synthetic.chatgpt.site',status:'active',history:{selector:'sample'}}],
  identity:{name:'Synthetic Dot',avatar,invite:{active:true,revision,singleUse:false,pending:false}},
});
const history = {enabled:true,count:1,next:null,items:[
  {at:Date.now(),direction:'incoming',message:'1297326e-4f68-4f4c-b65e-1b963c6a23d2',text:'Synthetic message'},
]};

function page() {
  const document = new EventTarget(), window = new EventTarget();
  const roots = {}, icons = new Set(), calls = [], copied = [];
  let focused = true;
  document.hidden = false;
  document.hasFocus = () => focused;
  const walk = node => [node,...node.children.flatMap(walk)];
  const all = () => Object.values(roots).flatMap(walk);
  document.createElement = tag => ({
    tag, children:[], textContent:'',
    append(...nodes){ this.children.push(...nodes); },
    replaceChildren(...nodes){ this.children=nodes; },
    setAttribute(k,v){ this[k]=v; },
    querySelector(selector){
      if(selector==='.dot-face img') return walk(this).find(n=>n.tag==='img');
      return null;
    },
    focus(){}, insertBefore(){},
  });
  document.querySelector = key => roots[key] ??= document.createElement(key);
  document.head = {append(icon){ icons.add(icon); icon.remove=()=>icons.delete(icon); }};
  window.matchMedia = () => ({matches:false});
  const responses = {
    session:()=>Response.json({owner:true,canEnroll:false}),
    activity:()=>Response.json(snapshot('Original topic')),
    conversation_history:()=>Response.json(history),
  };
  function fetch(path, options){
    assert.equal(path,'/api');
    assert.equal(options.cache,'no-store');
    assert.equal(options.credentials,'same-origin');
    const {op}=JSON.parse(options.body);
    calls.push(op);
    return responses[op]();
  }
  const clipboard = {writeText:async value=>copied.push(value)};
  return {
    calls, copied, responses, icons, document,
    mount:()=>run(document,window,{origin},{clipboard},fetch,()=>1,()=>{}),
    button:text=>all().find(n=>n.textContent===text),
    open:()=>all().find(n=>n.className==='channel').onclick(),
    blur(){ focused=false; window.dispatchEvent(new Event('blur')); },
    focus(){ focused=true; window.dispatchEvent(new Event('focus')); },
    hide(hidden){ document.hidden=hidden; document.dispatchEvent(new Event('visibilitychange')); },
    cleared(){
      assert.equal(icons.size,0);
      assert.equal(roots['#list'].children.length,0);
      assert.ok(!all().some(n=>n.src || n.value || /Synthetic|topic/.test(n.textContent)));
    },
  };
}

test('visible window blur clears the open conversation and icon immediately, visitor focus cannot restore them',async()=>{
  const view=page();
  await view.mount();
  const staleCopy=view.button('Copy invitation');
  await view.open();
  assert.ok(view.button('Synthetic message'));
  assert.equal(view.icons.size,1);
  view.blur();
  assert.equal(view.document.hidden,false);
  view.cleared();
  view.responses.activity=()=>Response.json({error:'owner_required'},{status:403});
  view.focus();
  await settle();
  await staleCopy.onclick();
  assert.deepEqual(view.calls,['session','activity','conversation_history','activity']);
  view.cleared();
});

test('late owner activity cannot replace the fresh snapshot after a second focus',async()=>{
  const view=page();
  await view.mount();
  const pending=Promise.withResolvers();
  view.responses.activity=()=>pending.promise;
  view.blur();
  view.focus();
  await settle();
  view.cleared();
  view.blur();
  view.responses.activity=()=>Response.json(snapshot('Current topic'));
  view.focus();
  await settle();
  assert.ok(view.button('Current topic'));
  pending.resolve(Response.json(snapshot('Late topic')));
  await settle();
  assert.ok(view.button('Current topic'));
  assert.ok(!view.button('Late topic') && !view.button('Original topic'));
  assert.equal(view.icons.size,1);
  assert.deepEqual(view.calls,['session','activity','activity','activity']);
});

test('an owner response arriving while blurred never appears in a still-visible tab',async()=>{
  const view=page(), pending=Promise.withResolvers();
  view.responses.activity=()=>pending.promise;
  const mounted=view.mount();
  await settle();
  assert.deepEqual(view.calls,['session','activity']);
  view.blur();
  pending.resolve(Response.json(snapshot('Late topic')));
  await mounted;
  assert.equal(view.document.hidden,false);
  view.cleared();
  view.responses.activity=()=>Response.json({error:'owner_required'},{status:403});
  view.focus();
  await settle();
  assert.deepEqual(view.calls,['session','activity','activity']);
  view.cleared();
});

test('late private reads and invitation copy are discarded after an account switch',async()=>{
  const view=page();
  await view.mount();
  const message=Promise.withResolvers(), invitation=Promise.withResolvers();
  view.responses.conversation_history=()=>message.promise;
  view.responses.invite_link=()=>invitation.promise;
  const copying=view.button('Copy invitation').onclick();
  const reading=view.open();
  view.blur();
  view.responses.activity=()=>Response.json({error:'owner_required'},{status:403});
  view.focus();
  await settle();
  message.resolve(Response.json(history));
  invitation.resolve(Response.json({revision,url:origin+'/invite#'+'a'.repeat(43)+'.'+'b'.repeat(64)}));
  await Promise.all([reading,copying]);
  assert.deepEqual(view.calls,['session','activity','invite_link','conversation_history','activity']);
  assert.deepEqual(view.copied,[]);
  view.cleared();
});

test('blur during the initial session request delays private activity until focus returns',async()=>{
  const view=page(), session=Promise.withResolvers();
  view.responses.session=()=>session.promise;
  const ready=view.mount();
  assert.deepEqual(view.calls,['session']);
  view.blur();
  session.resolve(Response.json({owner:true,canEnroll:false}));
  await ready;
  assert.deepEqual(view.calls,['session']);
  view.cleared();
  view.focus();
  await settle();
  assert.ok(view.button('Original topic'));
  assert.deepEqual(view.calls,['session','activity']);
});

test('focus while hidden cannot reload activity until the page becomes visible',async()=>{
  const view=page();
  await view.mount();
  view.blur();
  view.hide(true);
  view.focus();
  await settle();
  view.cleared();
  assert.deepEqual(view.calls,['session','activity']);
  view.hide(false);
  await settle();
  assert.ok(view.button('Original topic'));
  assert.deepEqual(view.calls,['session','activity','activity']);
});

test('a stale denial cannot clear a later independently authorized foreground view',async()=>{
  const view=page(), stale=Promise.withResolvers();
  view.responses.activity=()=>stale.promise;
  const mounting=view.mount();
  await settle();
  view.blur();
  view.responses.activity=()=>Response.json(snapshot('Current topic'));
  view.focus();
  await settle();
  assert.ok(view.button('Current topic'));
  stale.resolve(Response.json({error:'owner_required'},{status:403}));
  await mounting;
  assert.ok(view.button('Current topic'));
  view.responses.conversation_history=()=>Response.json({error:'owner_required'},{status:403});
  await view.open();
  view.cleared();
});
