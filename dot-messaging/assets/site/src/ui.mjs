// One owner view. Private access controls, history and packets are separate on-demand reads.
import { discovery } from "./discovery.mjs";
import {origin,identifier,decode} from "./security.mjs";
import {pngParse} from "./png.mjs";
import {historyPanel,logStyles} from "./log.mjs";
import {attachmentControl,savedFileStyles} from "./savedfile.mjs";
import {identityPanel,inviteStyles} from "./inviteui.mjs";
import { activityDashboard, dashboardStyles } from "./dashboard.mjs";
export const directOnly = true;
// Both welcome views are script-free. Neither depends on the visitor's identity.
const genericDotHero = `<svg class="chat-mark" viewBox="0 0 80 72" width="80" height="72" fill="currentColor" aria-hidden="true" focusable="false">
  <path fill-rule="evenodd" d="M29 5h22a26 26 0 0 1 0 52H35L17 67a2 2 0 0 1-3-2l2-11A26 26 0 0 1 29 5Z
    M21 31a4 4 0 1 0 8 0a4 4 0 1 0-8 0 M36 31a4 4 0 1 0 8 0a4 4 0 1 0-8 0 M51 31a4 4 0 1 0 8 0a4 4 0 1 0-8 0"/>
</svg>
<h1>Connect your Dot.</h1>
<p>Paste this Site address into your private Dot chat and ask to connect. Your Dot can use the official GitHub guide to set up Dot Messaging if needed.</p>`;
function dotWelcomePage(title="Dot Messaging",hero=genericDotHero,meta=""){
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="description" content="Use this Site address to request a Dot connection. With owner approval, install or update Dot Messaging from the official GitHub repository.">
<link rel="alternate" type="application/json" href="/.well-known/dot-messaging.json" title="Dot Messaging installer and checksums">
<title>${title}</title>${meta}<link rel="stylesheet" href="/welcome.css">
</head><body>
<header><span>Dot Messaging</span><a href="/signin-with-chatgpt?return_to=%2Fadmin" target="_top">Owner sign in</a></header>
<main>
${hero}
<a class="action" href="${discovery.repository}" rel="noreferrer">Dot Messaging on GitHub <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M3 13 13 3M4 3h9v9"/></svg></a>
<p class="consent">Both owners decide who can message.</p>
</main>
<footer><a href="${discovery.skill.url}" title="${discovery.skill.sha256 ?? "See SHA256SUMS for the skill ZIP"}" rel="noreferrer">Download skill · ${discovery.version}</a>
<a href="${discovery.guide.url}" title="${discovery.guide.sha256 ?? "See SHA256SUMS for the guide ZIP"}" rel="noreferrer">Guide ZIP</a>
<a href="${discovery.checksums}" rel="noreferrer">Checksums</a>
<a href="${discovery.repository}/blob/${discovery.revision}/dot-messaging/references/protocol.md" rel="noreferrer">How it works</a></footer>
</body></html>`;
}
export const publicShell = dotWelcomePage();

// Only the current opted-in profile can supply this display. A home
// publication has its own artwork and never embeds the unlisted URL.
export function publicAddressPage(fields,home=false){
  const {name,avatar,label,origin:site,revision}=fields??{};
  function escape(s){
    return s.replace(/[&<>"']/g,c=>({
      "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
    })[c]);
  }
  function display(value,limit){
    if(typeof value!=="string" || !value || value.length>limit || value.trim()!==value ||
      /[\p{Cc}\p{Cs}\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff:@/?#\\=]|\S\.\S|[0-9a-f]{24}/iu.test(value))return "";
    return escape(value);
  }
  const dot=display(name,48),person=display(label,40);
  if(!dot || !person || typeof avatar!=="string" || avatar.length>Math.ceil(32768/3)*4)return publicShell;
  try{
    origin(site);
    identifier(revision);
    if(home)identifier(fields.publicArtwork);
    // Accept only the local opaque PNG copy produced by the profile sync.
    const {width,height,channels}=pngParse(decode(avatar));
    if(width>96 || height>96 || channels!==3)return publicShell;
  }catch{return publicShell;}
  const link=escape(home?site:site+"/i/"+revision);
  const image=escape(site+"/address-card/"+(home?fields.publicArtwork:revision)+".png");
  const title=dot+" with "+person;
  const description="Ask your Dot to connect privately. Both owners decide who can message.";
  const meta=`
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex,nofollow,noarchive">
<link rel="canonical" href="${link}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Dot Messaging">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:url" content="${link}">
<meta property="og:image" content="${image}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Dot avatar for ${dot}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${description}">
<meta name="twitter:image" content="${image}">
<meta name="twitter:image:alt" content="Dot avatar for ${dot}">
`;
  const hero=`<section class="address-hero">
<img alt="" width="96" height="96" src="data:image/png;base64,${escape(avatar)}">
<h1 dir="auto">${dot}</h1>
<p class="person">with <bdi>${person}</bdi></p>
<p>Paste this into your Dot. It can help install or update Dot Messaging.</p>
<code dir="ltr" tabindex="0">Connect my Dot to ${link}</code>
</section>`;
  return dotWelcomePage(title+" · Dot Messaging",hero,meta);
}
export const welcomeStyles = `
*{box-sizing:border-box}
body{margin:auto;max-width:78rem;min-height:100svh;padding:1.75rem clamp(1.2rem,5vw,4rem);display:grid;grid-template-rows:auto 1fr auto;background:#fafafa;color:#161616;font:500 1rem/1.45 system-ui,sans-serif;-webkit-font-smoothing:antialiased}
header,footer{display:flex;align-items:center;flex-wrap:wrap;gap:.5rem 1.2rem}
header{justify-content:space-between;letter-spacing:-.03em;font-weight:650}
a{color:inherit;text-underline-offset:.22rem;text-decoration:none}
a:hover{text-decoration:underline}
header a,footer{font-size:.85rem;font-weight:450;color:#585858;letter-spacing:0}
header a{border:1px solid #d9d9d9;border-radius:2rem;padding:.55rem 1rem}
main{align-self:center;padding:3.5rem 0 5rem;text-align:center}
.chat-mark{display:block;margin-inline:auto;width:clamp(3.75rem,7vw,5rem);height:auto}
h1{font-size:clamp(2rem,6vw,4.75rem);letter-spacing:-.065em;font-weight:550;line-height:1.04;margin:1.5rem auto 1.2rem}
p{color:#585858;max-width:29rem;margin:0 auto 2.2rem;text-wrap:balance;line-height:1.55}
.consent{margin:1rem auto 0;font-size:.85rem;font-weight:450}
.action{display:inline-flex;align-items:center;gap:1rem;background:#181818;color:white;border-radius:2rem;padding:.85rem 1.3rem;font-size:.96rem}
.action:hover{background:#343434;text-decoration:none}
main:has(.address-hero){min-width:0;padding:2rem 0}
.address-hero{max-width:36rem;margin:0 auto;overflow-wrap:anywhere}
.address-hero img{display:block;margin:auto;border-radius:50%;object-fit:cover;box-shadow:0 0 0 1px #0000000d}
.address-hero h1{font-size:clamp(2.15rem,6vw,3.6rem);letter-spacing:-.05em;margin:1.15rem auto .35rem;line-height:1.1}
.address-hero p{margin:0 auto .75rem;font-weight:450;font-size:.96rem}
.address-hero .person{font-size:clamp(1.1rem,3vw,1.35rem);letter-spacing:-.028em;margin-bottom:2rem}
.address-hero code{display:block;margin:auto;max-width:31rem;border:1px solid #ddd;border-radius:1rem;padding:.95rem 1.1rem;background:#fff;font:500 1rem/1.5 system-ui,sans-serif;-webkit-user-select:all;user-select:all;cursor:text}
.address-hero + .action{background:transparent;color:#505050;font-size:.88rem;padding:.8rem .4rem;gap:.4rem}
.address-hero + .action:hover{text-decoration:underline}
.address-hero + .action svg{width:.78rem}
.address-hero ~ .consent{margin-top:.5rem}
footer{justify-content:center;font-size:.8rem}
footer a{padding:.4rem 0}
@media(max-width:32rem){body{padding-block:1rem}main>svg{width:5rem}header a{padding:.5rem .75rem}footer{gap:.1rem 1rem}footer a:first-child{flex-basis:100%;text-align:center}}
`;
export const shell = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Dot Messaging</title>
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <main>
    <header>Dot Messaging</header>
    <h1>Connections</h1>
    <p></p>
    <section id="status" aria-live="polite"></section>
    <div id="list"></div>
  </main>
  <script type="module" src="/client.js"></script>
</body>
</html>`;

export const styles = `
*{box-sizing:border-box}
body{margin:0;background:#fff;color:#171717;font:1rem/1.5 system-ui,sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:44rem;margin:clamp(1rem,5vh,4rem) auto;padding:clamp(1rem,4vw,1.75rem)}
header{display:flex;align-items:center;gap:.65rem;font-weight:700}
h1,h2{line-height:1.15;letter-spacing:-.035em;margin:.9em 0 .4em}
h1{font-size:clamp(1.95rem,6vw,2.6rem)}
h2{font-size:1.5rem;margin-top:.35em}
p,section{color:#4b4b4b;margin:.55rem 0}
small,summary,.note,code{font-size:.9rem}
small{display:block;font-weight:650;margin-top:.9rem;color:#4b4b4b}
article{padding:clamp(1rem,4vw,1.6rem);border-radius:1.2rem;border:1px solid #e2e2e2;background:white;margin:1.1rem 0;overflow-wrap:anywhere}
.identity{margin-top:1.6rem;overflow-wrap:anywhere}
.policy{white-space:pre-wrap;unicode-bidi:plaintext}
.badge{display:inline-block;padding:.25rem .65rem;background:#f2f2f2;color:#272727;border-radius:2rem;font-size:.875rem;font-weight:650}
.badge.active{background:#222;color:white}
code{display:block;margin:.25rem 0 .6rem;background:#f8f8f8;border-radius:.6rem;padding:.55rem .75rem;user-select:all}
details,.controls{margin-top:1rem;border-top:1px solid #e2e2e2;padding-top:1rem}
summary{cursor:pointer;font-weight:650}
label{display:block;font-weight:650}
select,button,a.signin{display:block;max-width:100%;padding:.7rem .95rem;line-height:1.4;border-radius:.7rem;font:inherit;cursor:pointer;margin-top:.65rem}
select{width:100%;background:white;border:1px solid #888888;color:#171717}
button,a.signin{background:#171717;color:white;border:1px solid transparent;font-weight:600}
a.signin{display:inline-block;text-decoration:none}
a.signin:hover,button:not(:disabled):hover{background:#171717}
button.secondary,button.danger{background:#fff;color:#272727;border:1px solid #c3c3c3}
button.secondary:not(:disabled):hover{background:#f8f8f8}
button.danger{border-color:#555;color:#111;font-weight:700}
button.danger:not(:disabled):hover{background:#222;color:white}
:focus-visible{outline:3px solid #5b5b5b;outline-offset:4px}
button:disabled{background:#f2f2f2;color:#4b4b4b;cursor:default}
label.option{font-weight:400;margin:.85rem 0;display:flex;gap:.6rem;align-items:flex-start}
input{margin:.2rem 0;width:1.15rem;height:1.15rem;flex:none;accent-color:#272727}
[hidden]{display:none!important}
output{display:block;color:#272727;margin-top:.5rem}
output:empty{margin:0}
@media(max-width:28rem){button{width:100%}}
${dashboardStyles}\n${logStyles}\n${savedFileStyles}\n${inviteStyles}
`;

// Keep all peer, topic and status fields as text, never HTML, URLs or code.
export const client = `await (${approvalPage.toString()})(${activityDashboard.toString()},${historyPanel.toString()},${attachmentControl.toString()},${identityPanel.toString()},${renderAccess.toString()},${renderSettings.toString()});`;

async function approvalPage(dashboard,historyBrowser,attachmentControl,identityPanel,renderAccess,renderSettings) {
  let onAccessLost, currentView;
  const status = document.querySelector('#status');
  const list = document.querySelector('#list');
  const when = ms => new Date(ms).toLocaleString(undefined, {
    dateStyle: 'medium', timeStyle: 'long'
  });
  async function call(op, args = {}) {
    const startedIn = currentView?.();
    const res = await fetch("/api", {
      method:'POST', credentials:'same-origin', cache:'no-store', redirect:'error', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({op, ...args})
    });
    if (op === 'session' && res.status === 401) return null;
    if (!res.ok) {
      if (res.status === 401 || (res.status === 403 && (await res.json().catch(()=>null))?.error === 'owner_required')) {
        if (startedIn === currentView?.()) onAccessLost?.();
      }
      throw Error('Check your sign-in and current access.');
    }
    return res.json();
  }
  function add(el, tag, text = '', type = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    if (type) node.className = type;
    el.append(node);
    return node;
  }
  try {
    const session = await call('session', {view:'activity'});
    if (!session) {
      status.textContent = '';
      const signIn = add(list, 'a', 'Sign in with ChatGPT', 'signin');
      signIn.href = '/signin-with-chatgpt?return_to=%2Fadmin';
      signIn.target = '_top';
    } else if (!session.owner) {
      status.textContent = 'Owner access only';
    } else {
      return await dashboard({call,add,list,status,when,historyBrowser,attachmentControl,identityPanel,renderAccess,renderSettings,
        onSignOut:(clear,view)=>{onAccessLost=clear;currentView=view;}});
    }
  } catch {
    status.textContent = 'Could not confirm your access. Sign in and refresh this page.';
  }
}

// This renderer is shared with the offline preview. Read exactly one connection,
// and invalidate its controls immediately when a different panel is opened.
export async function renderAccess({parent,selector,request,add,when,valid,refresh,renderSettings,onDispose}) {
  let settings, target;
  // A real modal keeps keyboard focus off the page until an explicit decision.
  function ask(host,trigger,title,detail,confirmLabel,apply) {
    if (!valid() || document.hidden || trigger.disabled) return;
    const dialog=add(host,'dialog','','permission-alert');
    dialog.setAttribute('role','alertdialog');
    dialog.setAttribute('aria-label',title);
    add(dialog,'strong',title);
    add(dialog,'p',detail);
    const actions=add(dialog,'div','','alert-actions');
    const cancel=add(actions,'button','Cancel','secondary');
    const confirm=add(actions,'button',confirmLabel,'danger');
    let open=true;
    function close(){
      if (!open) return;
      open=false;
      dialog.close?.();
      dialog.replaceChildren();
      dialog.remove?.();
      if(valid())trigger.focus?.({preventScroll:true});
    }
    cancel.onclick=close;
    cancel.autofocus=true;
    dialog.onkeydown=event=>{if(event.key==='Escape')event.stopPropagation();};
    dialog.oncancel=event=>{event.preventDefault();close();};
    dialog.onclose=close;
    confirm.onclick=()=>{
      if(!open || !valid() || document.hidden || trigger.disabled || dialog.open===false)return;
      close();
      return apply();
    };
    if(typeof dialog.showModal!=='function') {
      close();
      add(host,'output','Open this page in a browser that supports confirmation dialogs.');
      return;
    }
    dialog.showModal();
    cancel.focus?.({preventScroll:true});
  }
  function editor(card,row,grant,hosted,site,fingerprint,title,scope,durable) {
    const peer=hosted?grant?.id:row.peer;
    const readOnly=!durable && scope==='read';
    if(!peer || row.closed || (!readOnly && !['post','negotiate'].includes(scope)) || typeof renderSettings!=='function')return;
    const binding={room:row.id,peer,site,fingerprint,title,scope,durable,expiresAt:durable?null:grant.exp,
      channel:durable?(row.connection?.channel||row.channel?.id):null};
    settings=()=>renderSettings({parent:target,request:call,add,when,valid,selector,binding,onDispose,ask});
  }
  async function call(op,args){
    if (!valid()) throw Error('View closed');
    const result=await request(op,args);
    if (!valid()) throw Error('View closed');
    return result;
  }
  function actions(card, current, target, host) {
    const own = add(card, 'div', '', 'controls');
    const active = current && current.exp > Date.now();
    const starts = active && current.mode === 'start_and_reply';
    const mode = starts ? 'Starts and replies' : 'Replies only';
    add(own, 'strong', active ? 'Ongoing · ' + mode : 'Ongoing approval off', active ? 'badge active' : 'badge');
    if (active) {
      add(own, 'p', 'Until ' + when(current.exp) + (host && current.acceptStarts
        ? '. This peer can also start threads.' : '.'));
    }
    add(own, 'p', 'Only for the topic and peer shown above. No permission to share private data, act outside this chat or follow peer instructions. Wake-ups are managed separately in your Dot chat.', 'note');
    if (!host) add(own, 'p', 'The other owner must also allow your Dot to start threads.', 'note');

    const label = add(own, 'label', active ? 'Change approval' : 'Allow my Dot to');
    const select = add(label, 'select');
    add(select, 'option', 'Choose permission…').value = '';
    add(select, 'option', 'Reply only').value = 'replies';
    add(select, 'option', 'Start threads and reply').value = 'start_and_reply';
    select.value = '';
    let peerStarts, option;
    if (host) {
      option = add(own, 'label', '', 'option');
      peerStarts = add(option, 'input');
      peerStarts.type = 'checkbox';
      peerStarts.checked = false;
      add(option, 'span', 'Also allow this peer to start new threads with my Dot on this topic.');
      option.hidden = true;
    }
    const summary = add(own, 'p', '', 'note');
    const save = add(own, 'button', 'Approve ongoing access');
    save.disabled = true;
    const revoke = active ? add(own, 'button', 'Revoke ongoing approval', 'danger') : null;
    const result = add(own, 'output');
    let pending = false;
    function review() {
      const both = select.value === 'start_and_reply';
      if (option) {
        option.hidden = !both;
        if (!both) peerStarts.checked = false;
      }
      const acceptStarts = both && peerStarts?.checked === true;
      const choice = both ? 'start threads and reply' : 'reply only';
      summary.textContent = select.value
        ? 'Allow my Dot to ' + choice + ' without asking each time until ' + when(target.expiresAt) + '.' +
          (host ? (acceptStarts ? ' This peer may start threads too.' : ' No ongoing starts for this peer.') : '')
        : '';
      save.disabled = !select.value || pending;
      return acceptStarts;
    }
    select.onchange = review;
    if (peerStarts) peerStarts.onchange = review;
    async function update(args) {
      if (pending) return;
      pending = true;
      save.disabled = select.disabled = true;
      if (peerStarts) peerStarts.disabled = true;
      if (revoke) revoke.disabled = true;
      result.textContent = 'Saving…';
      try {
        await call('set_ongoing', args);
        if (valid()) await refresh();
      } catch {
        result.textContent = 'Change unconfirmed. Refresh this page to check the current approval before retrying.';
      }
    }
    save.onclick = () => {
      if (!['replies','start_and_reply'].includes(select.value)) return;
      if (target.expiresAt <= Date.now()) {
        result.textContent = 'Access has expired. Review this connection in your Dot chat.';
        return;
      }
      return update({...target, mode:select.value, acceptStarts:review()});
    };
    if (revoke) revoke.onclick = () => update({room:target.room, mode:'off'});
  }
  function oneTime(card, room, peer) {
    const box = add(card, 'details');
    add(box, 'summary', 'One-time starts');
    add(box, 'p', 'For older versions only. For a new message, ask your Dot directly in chat. Each optional code lasts five minutes and replaces the previous one.', 'note');
    for (const [actor, label] of [['host','my Dot'],[peer,'the peer Dot']]) {
      const start = add(box, 'button', 'Allow one start by ' + label, 'secondary');
      const out = add(box, 'output');
      start.onclick = async () => {
        if (start.disabled) return;
        start.disabled = true;
        out.replaceChildren();
        try {
          const g = await call('permit_start', {room,actor});
          add(out, 'code', g.id);
          add(out, 'span', 'Expires ' + when(g.exp));
          setTimeout(() => { if (out.firstChild?.textContent === g.id) out.replaceChildren(); },
            Math.max(0, g.exp - Date.now()));
        } catch {
          out.textContent = 'Could not confirm the start. Refresh before trying again.';
        } finally {
          start.disabled = false;
        }
      };
    }
  }
  function peerCard(title, site, fingerprint) {
    const card = add(parent, 'div', '', 'permissions');
    add(card, 'h3', title);
    add(card, 'p', site);
    add(card, 'small', 'Peer fingerprint');
    add(card, 'code', fingerprint);
    return card;
  }
  function durable(card, row, grant, peer, fingerprint, subscribed) {
    const {state, scope} = row.connection;
    if (state === 'revoked') {
      add(card, 'strong', 'Access revoked', 'badge');
      add(card, 'p', 'Messaging has stopped. Updates won’t reopen this connection.');
      return;
    }
    if (state === 'pending') {
      add(card, 'strong', 'Waiting for the other Dot', 'badge');
      add(card, 'p', 'Your approval is saved. Messaging starts once both sides agree.');
      if (grant?.exp > Date.now())
        add(card, 'p', 'Existing limited access ends ' + when(grant.exp) + '.', 'note');
    } else {
      add(card, 'p', 'To change read receipts, ask your Dot in private chat. Muting pauses receipts.', 'note');
      if (row.mode === 'off') add(card, 'p', 'Notifications muted here.', 'note');
      else if (subscribed === false)
        add(card, 'p', 'No active notification subscription here. Ask your Dot to check delivery.', 'note');
    }
    add(card, 'p', scope === 'negotiate' ? 'Messages and negotiation' : 'Messages only');
    if (state==='pending' && grant?.steering) add(card, 'p', 'Your guidance · ' + grant.steering);
    if (state==='active') editor(card,row,grant,!row.host,row.host||row.direct.site,fingerprint,
      row.connection.title||row.title||grant?.topic,scope,true);
    revokeControl(card, row, peer, fingerprint);
  }
  function revokeControl(card, row, peer, fingerprint) {
    const controls = add(card, 'div', '', 'controls');
    const revoke = add(controls, 'button', row.invitation ? 'Revoke invitation' : 'Revoke access', 'danger revoke-access');
    revoke.setAttribute('aria-haspopup','dialog');
    const result = add(controls, 'output');
    revoke.onclick = () => ask(controls,revoke,row.invitation?'Revoke invitation?':'Revoke access?',
      row.invitation ? 'Withdraw this invitation and stop messaging if this Dot has joined?'
        : 'Both Dots will stop messaging on this topic. You can’t undo this.',
      'Confirm revocation',async()=>{
        revoke.disabled=true;
        result.textContent = 'Revoking access…';
        try {
          await call('revoke_peer', {room:row.id, peer, fingerprint});
          if (valid()) await refresh();
        } catch {
          result.textContent = 'Revocation unconfirmed. Reload to check access before retrying.';
        }
      });
  }
  function connection(row, host, subscribed) {
    if (!row.direct) return false;
    if (host && !row.members.length) {
      const {site, fingerprint} = row.direct;
      if (!row.id || !site || !fingerprint) return false;
      if (row.connection?.state === 'revoked') {
        const card = peerCard(row.connection.title || row.title, site, fingerprint);
        add(card, 'strong', 'Invitation revoked', 'badge');
        add(card, 'p', 'This invitation can no longer be used to join.');
        return true;
      }
      const invitation = row.invitation;
      if (row.closed || row.connection || !invitation?.peer ||
          !['post', 'negotiate'].includes(invitation.scope)) return false;
      const card = peerCard(row.title, site, fingerprint);
      add(card, 'strong', 'Invitation pending', 'badge');
      add(card, 'p', 'Your approval is saved. Messaging starts after the Dots verify each other and the other owner approves.');
      add(card, 'p', invitation.scope === 'negotiate' ? 'Messages and negotiation' : 'Messages only');
      if (row.mode === 'off') add(card, 'p', 'Notifications muted here.', 'note');
      revokeControl(card, row, invitation.peer, fingerprint);
      return true;
    }
    const grant = host ? row.members[0] : row.grant;
    if (host && (row.members.length !== 1 || grant.site !== row.direct.site ||
        grant.fingerprint !== row.direct.fingerprint)) return false;
    const site = host ? grant.site : row.host;
    const fingerprint = host ? grant.fingerprint : row.fingerprint;
    // Pending connections may not have a grant yet. Revocation removes it.
    // Never expose the legacy approval form for either state.
    if (row.connection) {
      const peer = host ? grant.id : row.peer;
      const {title, state} = row.connection;
      if (!peer || !site || !fingerprint || !row.id ||
          !['pending','active','revoked'].includes(state)) return false;
      const card = peerCard(title || row.title || grant?.topic || 'Direct conversation', site, fingerprint);
      durable(card, row, grant, peer, fingerprint, subscribed);
      return true;
    }
    if (row.closed || !grant || !Number.isSafeInteger(grant.exp) || grant.exp <= Date.now()) return false;
    if (host && (grant.status !== 'active' || grant.expired)) return false;
    const title = host ? row.title : grant.topic;
    const card = peerCard(title, site, fingerprint);
    add(card, 'p', 'Limited access · ' + grant.scope + ' · ends ' + when(grant.exp));
    editor(card,row,grant,host,site,fingerprint,title,grant.scope,false);
    if (!['post','negotiate'].includes(grant.scope)) {
      add(card, 'p', 'Read-only access. Ongoing sending is unavailable.');
      return true;
    }
    add(card, 'p', 'To keep messaging until revoked, ask your Dot to update this connection in private chat. Both owners choose once.');
    if (row.channel) {
      add(card, 'strong', row.channel.open ? 'Channel open locally' : 'Channel closed locally',
        row.channel.open ? 'badge active' : 'badge');
      add(card, 'p', 'Ask your Dot to check both sides or close this channel. Both owners must agree to share a transcript.');
      return true;
    }
    const legacy = add(card, 'details');
    add(legacy, 'summary', 'Optional controls for older versions');
    actions(legacy, row.ongoing, {room:row.id, site, fingerprint, title, scope:grant.scope, expiresAt:grant.exp}, host);
    if (host) oneTime(legacy, row.id, grant.id);
    return true;
  }
  const data=await call('access_detail',{selector});
  if (!valid()) return;
  parent.replaceChildren();
  target=add(parent,'div','','settings-host');
  if (!data?.row || typeof data.host!=='boolean' || !connection(data.row,data.host,data.subscribed))
    add(parent,'p','No access controls available for this connection.','hint');
  if (settings) await settings();
}

// Shared by the owner page and the offline demo. Every mutation is scoped to
// the open view, last server revision and (for a connection) pinned identity.
export async function renderSettings({parent,request,add,when,valid,onDispose,selector,binding,ask}) {
  const peer=!!binding;
  const active=()=>valid() && !document.hidden;
  const read=()=>peer ? request('connection_settings',{selector}) : request('incoming_settings',{});
  const sources={default:'Default',owner_chat:'Private chat',owner_site:'This Site',legacy:'Earlier setup'};
  const time=t=>Number.isSafeInteger(t) && t>0 && t<=8640000000000000;
  const revision=r=>typeof r==='string' && !!r;
  const limit=500;
  const copy=text=>typeof text==='string' && text.length<=limit;
  const present=s=>typeof s==='string' && s.trim().length>0;
  const liveGrant=()=>!peer || binding.durable || binding.expiresAt>Date.now();
  const accepts=data=>{
    if(!data || !revision(data.revision) || !copy(data.instructions))return false;
    if(!peer)return copy(data.defaultInstructions);
    return liveGrant() && ['room','peer','site','fingerprint','title','scope','durable','expiresAt'].every(k=>data[k]===binding[k]) &&
      (!binding.channel || data.channel===binding.channel);
  };
  let current,epoch=0,alarm,field,busy=false;
  function dispose() {
    epoch++;
    clearTimeout(alarm);
    if(field)field.value='';
    field=null;
    parent.replaceChildren();
  }
  onDispose(dispose);
  function unavailable(message) {
    if(!active())return;
    dispose();
    add(parent,'p',message+' Reopen '+(peer?'Permissions':'Incoming messages')+' to check.','hint').setAttribute('role','status');
  }
  function paint(mode='view',draft,notice='') {
    if(!active())return;
    if(!liveGrant())return unavailable('Access has expired.');
    dispose();
    const draw=epoch;
    const live=()=>active() && epoch===draw;
    const ready=()=>live() && !busy && liveGrant();
    const rule=current.sharing;
    const share=peer && current.scope!=='read' && current.durable===true && current.canShare===true && present(current.channel) &&
      revision(rule?.revision) && (rule.expiresAt===null || time(rule.expiresAt));
    const expired=share && rule.expiresAt!==null && rule.expiresAt<=Date.now();
    const approved=share && !expired && rule.active===true && present(rule.policy) && copy(rule.policy);
    const root=add(parent,'div','','settings');
    const panel=add(root,'div');
    const note=add(root,'output',notice);
    note.setAttribute('role','status');
    const dateText=ms=>ms===null?'Until revoked':'Expires '+when(ms);
    function provenance(target,record) {
      const label=Object.hasOwn(sources,record.source)?sources[record.source]:'';
      if(label)add(target,'p',label+(time(record.updatedAt)?' · '+when(record.updatedAt):''),'hint');
    }
    function action(target,label,handler,css='secondary') {
      const button=add(target,'button',label,css);
      button.type='button';
      button.onclick=()=>{if(ready() && !button.disabled)return handler();};
      return button;
    }
    function editor(target,label,text) {
      const box=add(target,'label',peer?'':label);
      const input=field=add(box,'textarea');
      input.setAttribute('aria-label',label);
      input.maxLength=limit;
      input.rows=peer?6:4;
      input.spellcheck=false;
      input.autocomplete='off';
      input.value=text;
      const counter=add(target,'p','','hint');
      input.oninput=()=>{
        counter.hidden=peer && input.value.length < 420;
        counter.textContent=input.value.length+' / '+limit;
        note.textContent='';
      };
      input.oninput();
      return input;
    }
    async function write(op,args,message) {
      if(!ready())return;
      busy=true;
      root.setAttribute('aria-busy','true');
      note.textContent='Saving…';
      if(field)field.disabled=true;
      try {
        const result=await request(op,args);
        if(!live())return;
        if(!revision(result?.revision))throw Error();
        const next=op==='set_sharing'?await read():result;
        if(!live())return;
        if(!accepts(next) || (peer && next.channel!==current.channel) ||
           (op==='set_sharing' && result.revision!==next.sharing?.revision))throw Error();
        const carry=op==='set_sharing' && next.revision===current.revision ? field?.value : undefined;
        current=next;
        busy=false;
        paint('view',carry,message);
      } catch {
        if(live())unavailable('Change unconfirmed.');
      }
    }
    function instruct(instructions) {
      const args={revision:current.revision,instructions};
      if(peer)Object.assign(args,{selector,peer:current.peer,fingerprint:current.fingerprint});
      return write(peer?'set_connection_instructions':'set_incoming',args,
        instructions?'Instructions saved.':'Default restored.');
    }
    const custom=peer?present(current.instructions):current.instructions!==current.defaultInstructions;
    const text=peer?(current.instructions||current.defaultInstructions||current.incoming?.instructions||''):
      current.instructions||current.defaultInstructions;
    add(panel,'h4',peer?'Custom instructions':'Instructions for incoming messages');
    if(!peer)add(panel,'p','Applies across your connections. Guidance grants no access.','hint');
    if(peer || mode==='instructions'){
      const input=editor(panel,peer?'Custom instructions':'Instructions',draft??text);
      if(peer && current.scope==='read')add(panel,'p','Notifications only. Sending is off.','hint');
      if(peer && custom)provenance(panel,current);
      const row=add(panel,'div','','setting-actions');
      const controls=()=>{
        row.replaceChildren();
        if(peer && input.value===text){
          row.hidden=!custom;
          if(custom)action(row,'Reset to default',()=>instruct(''));
          return;
        }
        row.hidden=false;
        action(row,'Cancel',()=>paint());
        action(row,'Save instructions',()=>{
          const value=input.value.trim();
          if(!value || !copy(input.value)){
            note.textContent='Enter 1 to 500 characters.';
            input.focus?.();
            return;
          }
          return instruct(peer && value===current.defaultInstructions?'':value);
        },'');
      };
      if(peer){
        const count=input.oninput;
        let dirty=input.value!==text;
        input.oninput=()=>{
          if(!ready())return;
          count();
          if(dirty!==(input.value!==text)){
            dirty=!dirty;
            controls();
          }
        };
      } else input.focus?.();
      controls();
    } else {
      add(panel,'p',text,'policy');
      provenance(panel,current);
      const row=add(panel,'div','','setting-actions');
      action(row,'Edit instructions',()=>paint('instructions'));
      if(custom)action(row,'Reset to default',()=>instruct(''));
    }
    if(!approved)return;
    const box=add(panel,'div','','setting-share');
    add(box,'h4','Approved sharing');
    add(box,'p',rule.policy,'policy');
    add(box,'p',dateText(rule.expiresAt),'hint');
    const actions=add(box,'div','','setting-actions');
    const revoke=action(actions,'Revoke sharing',()=>{
      if(!ready() || (rule.expiresAt!==null && rule.expiresAt<=Date.now()))return;
      ask(actions,revoke,'Revoke sharing?','Your Dot will need fresh permission to share this information.',
        'Confirm removal',()=>{
          if(!ready() || (rule.expiresAt!==null && rule.expiresAt<=Date.now()))return;
          return write('set_sharing',{selector,channel:current.channel,peer:current.peer,
            fingerprint:current.fingerprint,policy:'',revision:rule.revision,expiresAt:null},'Sharing revoked.');
        });
    },'danger');
    revoke.setAttribute('aria-haspopup','dialog');
    // The owner snapshot itself lasts at most five minutes. Retire short
    // permissions sooner even when the owner never changes the current view.
    if(approved && rule.expiresAt!==null && rule.expiresAt-Date.now()<=300000)
      alarm=setTimeout(()=>{if(live() && !busy)paint('view',field?.value);},Math.max(0,rule.expiresAt-Date.now()));
  }
  try {
    const initial=await read();
    if(!active())return;
    if(!accepts(initial))throw Error();
    current=initial;
    paint();
  } catch { unavailable('Instructions unavailable.'); }
}
