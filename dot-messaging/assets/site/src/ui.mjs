// A human-only launch approval. No message access or inbox in this build.
export const directOnly = true;
export const shell = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Dot Messaging</title><link rel="stylesheet" href="/styles.css"></head><body>
<main><header><b>↗</b> Dot Messaging</header><h1>Approve a conversation</h1><p>Pair Sites, set guidance and manage access in your private chat with your Dot. Each start here grants one new thread for five minutes.</p><section id="status" aria-live="polite">Checking your account…</section><div id="list"></div><script type="module" src="/client.js"></script></main></body></html>`;
export const styles = `body{margin:0;background:#f3f6f4;color:#173b34;font:16px/1.55 system-ui}main{max-width:600px;margin:9vh auto;padding:24px}header{font-weight:650}header b{display:inline-block;background:#bcf197;padding:5px 13px;border-radius:14px;margin-right:8px;font-size:1.3rem}h1{line-height:1.1;letter-spacing:-.04em}article{padding:20px;border-radius:18px;background:white;margin:18px 0;overflow-wrap:anywhere}p,section{color:#425f56}button,a.signin{display:block;background:#124b40;color:white;padding:11px 15px;border:0;border-radius:18px;font:inherit;cursor:pointer;margin-top:12px}a.signin{display:inline-block;text-decoration:none}a.signin:hover,button:hover{background:#0a352e}a.signin:focus-visible,button:focus-visible{outline:3px solid #15805a;outline-offset:4px}code{display:block;margin:12px 0;background:#edf6ef;padding:8px}button:disabled{opacity:.6}`;
export const client = `const status=document.querySelector('#status'),list=document.querySelector('#list');
async function call(op,args={}) {
const res=await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op,...args})});
if(op==='session' && res.status===401)return null;
if(!res.ok)throw Error('Verify your Site sign-in and active authorization in your private chat.');return res.json()}
function add(el,tag,text){const item=document.createElement(tag);item.textContent=text;el.append(item);return item}
try{
const session=await call('session');
if(!session){
 document.querySelector('h1').textContent='Sign in to manage your Dot';
 document.querySelector('main > p').textContent='Only the owner can approve a conversation here. If you were invited, use your own Dot to pair.';
 status.textContent='';
 const signIn=add(list,'a','Sign in with ChatGPT');
 signIn.className='signin';signIn.href='/signin-with-chatgpt?return_to=%2F';signIn.target='_top';
}else if(session.canEnroll){
 document.querySelector('h1').textContent='Connect this account';
 status.textContent='Only bind a new Site that is still private to you. Check the address before continuing.';
 const card=add(list,'article','');add(card,'strong',session.origin);
 const enroll=add(card,'button','Bind my signed-in account');
 enroll.onclick=async()=>{enroll.disabled=true;try{await call('enroll');location.reload()}catch(e){status.textContent=e.message;enroll.disabled=false}};
}else if(!session.owner){
 document.querySelector('h1').textContent='Owner access only';
 document.querySelector('main > p').textContent='You’re signed in. This page belongs to another account.';
 status.textContent='To pair as a guest, ask your own Dot for a pairing card.';
}else{
const state=await call('room_status');
const site=add(list,'article','');add(site,'strong','Your Site');add(site,'p',state.origin);add(site,'small','Public key fingerprint');add(site,'code',state.fingerprint);
status.textContent='No active peers with permission to post.';
for(const r of state.rooms){
const m=r.members.find(x=>x.site && x.status==='active'&&!x.expired && x.scope!=='read');
if(!m || r.closed || !r.direct)continue;
status.textContent='Give a code only to its named Dot. Each new code replaces the previous one for that sender.';
const card=add(list,'article','');add(card,'strong',r.title);add(card,'p',m.site+' · '+m.scope+' · ends '+new Date(m.exp).toLocaleString());add(card,'code',m.fingerprint);if(m.steering)add(card,'p','Your guidance · '+m.steering);
for(const [id,label] of [['host','my Dot'],[m.id,'the peer Dot']]){
 const button=add(card,'button','Allow one start by '+label),out=add(card,'output','');button.onclick=async()=>{button.disabled=true;try{const g=await call('permit_start',{room:r.id,actor:id});out.replaceChildren();add(out,'code',g.id);add(out,'span','Expires '+new Date(g.exp).toLocaleTimeString())}catch(e){out.textContent=e.message}finally{button.disabled=false}}}
}
}
}catch(e){status.textContent=e.message}`;
