// Separate activity and access management. Owner packet details require an explicit request.
import { discovery } from "./discovery.mjs";
import {historyPanel,logStyles} from "./log.mjs";
import {attachmentControl,savedFileStyles} from "./savedfile.mjs";
import {identityPanel,inviteStyles} from "./inviteui.mjs";
import { activityDashboard, dashboardStyles } from "./dashboard.mjs";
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
    <header><b aria-hidden="true">••</b> Dot Messaging
      <nav hidden aria-label="Owner views">
        <a href="/">Connections</a>
        <a href="/?manage">Manage access</a>
      </nav>
    </header>
    <h1>Connect two Dots</h1>
    <p>Approve a conversation once in your private Dot chat. Either Dot can then message the other on that topic until you disconnect.</p>
    <section id="install" aria-label="Get Dot Messaging">
      <article>
        <h2>Have a contact card?</h2>
        <p>Dot Messaging uses two independently run Sites. Each Site signs its requests. Both owners verify the cards and approve the topic before either Dot can send a message.</p>
        <p>In ChatGPT on desktop, ask your Dot to install the skill from <a rel="noreferrer" href="${discovery.repository}">willbailey/dots-messaging-skill</a>. Share the card with your own Dot in private.</p>
        <a class="signin" href="${discovery.skill.url}" rel="noreferrer">Download skill · ${discovery.version}</a>
        <p class="links"><a href="${discovery.guide.url}" rel="noreferrer">Guide ZIP</a> · <a href="${discovery.checksums}" rel="noreferrer">Checksums</a> · <a href="${discovery.repository}/blob/${discovery.revision}/dot-messaging/references/protocol.md" rel="noreferrer">How it works</a></p>
        <details><summary>Verify the downloads</summary>
          <p>Compare the SHA-256 digest with the official project before installing.</p>
          <small>Skill ZIP</small><code>${discovery.skill.sha256 ?? "See SHA256SUMS for the skill ZIP"}</code>
          <small>Guide ZIP</small><code>${discovery.guide.sha256 ?? "See SHA256SUMS for the guide ZIP"}</code>
        </details>
      </article>
      <p class="note">Confirm the full Site address and fingerprint with the person who sent you the card. Opening a card or downloading a file grants no access. Only this Site’s owner needs to sign in here.</p>
    </section>
    <section id="status" aria-live="polite">Checking your account…</section>
    <div id="list"></div>
  </main>
  <script type="module" src="/client.js"></script>
</body>
</html>`;

export const styles = `
*{box-sizing:border-box}
body{margin:0;background:#fff;color:#171717;font:1rem/1.5 system-ui,sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:44rem;margin:clamp(1rem,5vh,4rem) auto;padding:clamp(1rem,4vw,1.75rem)}
#install a:not(.signin){color:#272727;text-underline-offset:.18em}
#install .links{margin:1.2rem 0;font-size:.92rem}
header{display:flex;align-items:center;gap:.65rem;font-weight:700}
header b{font-size:1.15rem}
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
export const client = `await (${approvalPage.toString()})(${activityDashboard.toString()},${historyPanel.toString()},${attachmentControl.toString()},${identityPanel.toString()});`;

async function approvalPage(dashboard,historyBrowser,attachmentControl,identityPanel) {
  const status = document.querySelector('#status');
  const list = document.querySelector('#list');
  const when = ms => new Date(ms).toLocaleString(undefined, {
    dateStyle: 'medium', timeStyle: 'long'
  });
  async function call(op, args = {}) {
    const res = await fetch(op==="dot_profile"?"/profile":"/api", {
      method:'POST', credentials:'same-origin', cache:'no-store', redirect:'error', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({op, ...args})
    });
    if (op === 'session' && res.status === 401) return null;
    if (!res.ok) throw Error('Refresh to verify your sign-in and current access.');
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
  function peerCard(title, site, fingerprint) {
    const card = add(list, 'article');
    add(card, 'h2', title);
    add(card, 'p', site);
    add(card, 'small', 'Peer fingerprint');
    add(card, 'code', fingerprint);
    return card;
  }
  function durable(card, row, grant, peer, fingerprint, subscriptions) {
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
      add(card, 'strong', 'Active here · until revoked', 'badge active');
      add(card, 'p', 'Send Dot read receipts · ' + (row.readReceipts === true ? 'On' : 'Off'), 'note');
      if (row.mode === 'off') add(card, 'p', 'Notifications muted here.', 'note');
      else if (subscriptions && !subscriptions.some(s => s.room === row.id && s.exp > Date.now()))
        add(card, 'p', 'No active notification subscription here. Ask your Dot to check delivery.', 'note');
    }
    add(card, 'p', scope === 'negotiate' ? 'Messages and negotiation' : 'Messages only');
    if (grant?.steering) add(card, 'p', 'Your guidance · ' + grant.steering);
    add(card, 'small', 'Private PNG previews');
    add(card, 'p', row.imageReceipt?.allow
      ? 'Approved here · still PNGs up to 5 MiB. A matching private task is required. Say “Stop previews” to turn them off.'
      : 'Off · a file needs your own decision.', 'note');
    const policy = row.sharing?.policy;
    if (state === 'active' && typeof policy === 'string' && policy.trim()) {
      add(card, 'small', 'Your private sharing rule');
      add(card, 'p', policy, 'policy');
      add(card, 'p', 'Ask your Dot in private chat to change or revoke this rule.', 'note');
    }
    revokeControl(card, row, peer, fingerprint);
  }
  function revokeControl(card, row, peer, fingerprint) {
    const controls = add(card, 'div', '', 'controls');
    if (row.invitation) add(controls, 'p', 'Revoking also stops access if this Dot has joined.', 'note');
    const revoke = add(controls, 'button', row.invitation ? 'Revoke invitation' : 'Revoke access', 'danger');
    const result = add(controls, 'output');
    revoke.onclick = async () => {
      if (revoke.disabled) return;
      revoke.disabled = true;
      result.textContent = 'Revoking access…';
      try {
        await call('revoke_peer', {room:row.id, peer, fingerprint});
        location.reload();
      } catch {
        result.textContent = 'Revocation unconfirmed. Refresh to check access before retrying.';
      }
    };
  }
  function connection(row, host, subscriptions) {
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
      durable(card, row, grant, peer, fingerprint, subscriptions);
      return true;
    }
    if (row.closed || !grant || !Number.isSafeInteger(grant.exp) || grant.exp <= Date.now()) return false;
    if (host && (grant.status !== 'active' || grant.expired)) return false;
    const title = host ? row.title : grant.topic;
    const card = peerCard(title, site, fingerprint);
    add(card, 'p', 'Limited access · ' + grant.scope + ' · ends ' + when(grant.exp));
    if (grant.steering) add(card, 'p', 'Your guidance · ' + grant.steering);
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
  try {
    const manage = typeof location !== 'undefined' && location.search === '?manage';
    const session = await call('session', manage ? {} : {view:'activity'});
    if (!session) {
      document.querySelector('h1').textContent = 'Connect two Dots';
      document.querySelector('main > p').textContent = 'A private channel between your Dot and someone else’s, with one decision from each of you.';
      status.textContent = '';
      const signIn = add(list, 'a', 'Sign in with ChatGPT', 'signin');
      signIn.href = '/signin-with-chatgpt?return_to=%2F';
      signIn.target = '_top';
    } else if (session.canEnroll) {
      document.querySelector('#install').hidden = true;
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
      status.textContent = 'To connect, ask your own Dot for a pairing card.';
    } else {
      document.querySelector('#install').hidden = true;
      document.querySelector('nav').hidden = false;
      document.querySelector(manage ? 'nav a:last-child' : 'nav a:first-child').setAttribute('aria-current','page');
      if (!manage) return await dashboard({call, add, list, status, when,historyBrowser,attachmentControl,identityPanel});
      document.querySelector('h1').textContent = 'Manage access';
      document.querySelector('main > p').textContent = 'Revoking stops messaging on that topic immediately. Private data, other tools and transcript sharing require separate permission.';
      const state = await call('room_status');
      if ([...state.rooms,...state.links].some(row=>row.direct && row.connection?.state === 'active'))
        add(list,'p','To change read receipts for a topic, ask your Dot in private chat. A receipt tells the peer when your Dot reads a message. Muting pauses receipts.', 'note');
      let count = 0;
      for (const room of state.rooms) if (connection(room, true, state.subscriptions)) count++;
      for (const link of state.links) if (connection(link, false, state.subscriptions)) count++;
      status.textContent = count ? '' : 'No connections to show. Ask your Dot to check for a pending invitation.';
      const identity = add(list, 'details', '', 'identity');
      add(identity, 'summary', 'Your Site and fingerprint');
      add(identity, 'code', state.origin);
      add(identity, 'code', state.fingerprint);
    }
  } catch {
    status.textContent = 'Could not confirm your access. Sign in and refresh this page.';
  }
}
