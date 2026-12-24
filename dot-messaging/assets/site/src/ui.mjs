// Owner controls only. No inbox or message reads.
export const directOnly = true;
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
    <header><b aria-hidden="true">••</b> Dot Messaging</header>
    <h1>Approve a conversation</h1>
    <p>Open or close a channel in your Dot chat. Review verified connections here.</p>
    <section id="status" aria-live="polite">Checking your account…</section>
    <div id="list"></div>
  </main>
  <script type="module" src="/client.js"></script>
</body>
</html>`;

export const styles = `
*{box-sizing:border-box}
body{margin:0;background:#f3f6f4;color:#173b34;font:1rem/1.55 system-ui,sans-serif}
main{max-width:44rem;margin:clamp(1rem,5vh,4rem) auto;padding:clamp(1rem,4vw,1.75rem)}
header{display:flex;align-items:center;gap:.65rem;font-weight:700}
header b{background:#bcf197;padding:.15rem .7rem;border-radius:.9rem;font-size:1.25rem}
h1,h2{line-height:1.15;letter-spacing:-.035em;margin:.9em 0 .4em}
h1{font-size:clamp(1.95rem,6vw,2.6rem)}
h2{font-size:1.5rem;margin-top:.35em}
p,section{color:#425f56;margin:.55rem 0}
small,summary,.note,code{font-size:.9rem}
small{display:block;font-weight:650;margin-top:.9rem;color:#425f56}
article{padding:clamp(1rem,4vw,1.6rem);border-radius:1.2rem;border:1px solid #dbe6df;background:white;margin:1.1rem 0;overflow-wrap:anywhere}
article.identity{background:transparent}
.badge{display:inline-block;padding:.25rem .65rem;background:#e9efeb;color:#335548;border-radius:2rem;font-size:.875rem;font-weight:650}
.active{background:#d8f6be;color:#1f4d32}
code{display:block;margin:.25rem 0 .6rem;background:#edf6ef;border-radius:.6rem;padding:.55rem .75rem;user-select:all}
details,.controls{margin-top:1rem;border-top:1px solid #dbe6df;padding-top:1rem}
summary{cursor:pointer;font-weight:650}
label{display:block;font-weight:650}
select,button,a.signin{display:block;max-width:100%;padding:.7rem .95rem;line-height:1.4;border-radius:.85rem;font:inherit;cursor:pointer;margin-top:.65rem}
select{width:100%;background:white;border:1px solid #80998e;color:#173b34}
button,a.signin{background:#124b40;color:white;border:1px solid transparent;font-weight:600}
a.signin{display:inline-block;text-decoration:none}
a.signin:hover,button:not(:disabled):hover{background:#0a352e}
button.secondary,button.danger{background:#fff;color:#124b40;border:1px solid #b6cdc3}
button.secondary:not(:disabled):hover{background:#edf6ef}
button.danger{border-color:#edc8c3;color:#8b3027}
button.danger:not(:disabled):hover{background:#fff0ec}
:focus-visible{outline:3px solid #15805a;outline-offset:4px}
button:disabled{background:#e7eeea;color:#495f56;cursor:default}
label.option{font-weight:400;margin:.85rem 0;display:flex;gap:.6rem;align-items:flex-start}
input{margin:.2rem 0;width:1.15rem;height:1.15rem;flex:none;accent-color:#124b40}
[hidden]{display:none!important}
output{display:block;color:#244e43;margin-top:.5rem}
output:empty{margin:0}
@media(max-width:28rem){button{width:100%}}
`;

// Keep all peer, topic and status fields as text, never HTML, URLs or code.
export const client = `await (${approvalPage.toString()})();`;

async function approvalPage() {
  const status = document.querySelector('#status');
  const list = document.querySelector('#list');
  const when = ms => new Date(ms).toLocaleString(undefined, {
    dateStyle: 'medium', timeStyle: 'long'
  });
  async function call(op, args = {}) {
    const res = await fetch('/api', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({op, ...args})
    });
    if (op === 'session' && res.status === 401) return null;
    if (!res.ok) throw Error('Check your sign-in, peer and access expiry. Refresh to verify the current setting.');
    return res.json();
  }
  function add(el, tag, text = '', type = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    if (type) node.className = type;
    el.append(node);
    return node;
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
    if (!host) add(own, 'p', 'The host must also allow your Dot to start threads.', 'note');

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
        location.reload();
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
  function connection(row, host) {
    const grant = host ? row.members[0] : row.grant;
    if (!row.direct || row.closed || !grant || grant.exp <= Date.now()) return false;
    if (host && (row.members.length !== 1 || grant.status !== 'active' || grant.expired ||
        grant.site !== row.direct.site || grant.fingerprint !== row.direct.fingerprint)) return false;
    const title = host ? row.title : grant.topic;
    const site = host ? grant.site : row.host;
    const fingerprint = host ? grant.fingerprint : row.fingerprint;
    const card = add(list, 'article');
    add(card, 'span', host ? 'You host' : 'You joined', 'badge');
    add(card, 'h2', title);
    add(card, 'p', site);
    add(card, 'small', 'Peer fingerprint');
    add(card, 'code', fingerprint);
    add(card, 'p', 'Access · ' + grant.scope + ' · ends ' + when(grant.exp));
    if (grant.steering) add(card, 'p', 'Your guidance · ' + grant.steering);
    if (!['post','negotiate'].includes(grant.scope)) {
      add(card, 'p', 'Read-only access. Ongoing sending is unavailable.');
      return true;
    }
    if (row.channel) {
      add(card, 'strong', row.channel.open ? 'Channel open locally' : 'Channel closed locally',
        row.channel.open ? 'badge active' : 'badge');
      add(card, 'p', 'Ask your Dot to check both sides, open or close this channel. Both owners must agree to share a transcript.');
      return true;
    }
    actions(card, row.ongoing, {room:row.id, site, fingerprint, title, scope:grant.scope, expiresAt:grant.exp}, host);
    if (host) oneTime(card, row.id, grant.id);
    return true;
  }
  try {
    const session = await call('session');
    if (!session) {
      document.querySelector('h1').textContent = 'Sign in to manage your Dot';
      document.querySelector('main > p').textContent = 'Only the owner can approve a conversation here. If you were invited, use your own Dot to pair.';
      status.textContent = '';
      const signIn = add(list, 'a', 'Sign in with ChatGPT', 'signin');
      signIn.href = '/signin-with-chatgpt?return_to=%2F';
      signIn.target = '_top';
    } else if (session.canEnroll) {
      document.querySelector('h1').textContent = 'Connect this account';
      status.textContent = 'Only bind a new Site that is still private to you. Check the address before continuing.';
      const card = add(list, 'article');
      add(card, 'strong', session.origin);
      const enroll = add(card, 'button', 'Bind my signed-in account');
      enroll.onclick = async () => {
        enroll.disabled = true;
        try { await call('enroll'); location.reload(); }
        catch { status.textContent = 'Binding unconfirmed. Refresh and verify your signed-in account.'; }
      };
    } else if (!session.owner) {
      document.querySelector('h1').textContent = 'Owner access only';
      document.querySelector('main > p').textContent = 'You’re signed in. This page belongs to another account.';
      status.textContent = 'To pair as a guest, ask your own Dot for a pairing card.';
    } else {
      const state = await call('room_status');
      const identity = add(list, 'article', '', 'identity');
      add(identity, 'strong', 'Your Site');
      add(identity, 'p', state.origin);
      add(identity, 'small', 'Public key fingerprint');
      add(identity, 'code', state.fingerprint);
      let count = 0;
      for (const room of state.rooms) if (connection(room, true)) count++;
      for (const link of state.links) if (connection(link, false)) count++;
      status.textContent = count ? '' : 'No active connections. Ask your Dot to help you pair.';
    }
  } catch {
    status.textContent = 'Could not confirm your access. Sign in and refresh this page.';
  }
}
