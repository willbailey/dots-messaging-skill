// This view receives only the ownerActivity projection. It never requests chat or management records.
export async function activityDashboard({call, add, list, status, when}) {
  const heading = document.querySelector('h1');
  const intro = document.querySelector('main > p');
  const main = document.querySelector('main');
  main.className = 'overview';
  heading.textContent = 'Connections';
  intro.textContent = 'Only you can see this overview. Message contents stay private.';
  const names = {active:'Active', pending:'Pending', paused:'Paused', closed:'Closed',
    expired:'Expired', revoked:'Revoked', unverified:'Unverified'};
  const access = {read:'Read only', post:'Messaging', negotiate:'Messaging & negotiation'};
  const transports = {
    legacy:['Legacy', 'One Site orders this conversation.'],
    available:['Upgrade available', 'Switches automatically when both Sites are ready.'],
    upgrading:['Upgrading', 'Your Sites are confirming the switch.'],
    p2p:['Peer-to-peer', 'Each Site orders its own messages.'],
  };
  const icons = {connection:'●', permission:'✓', notification:'◎', delivery:'↗', attachment:'↓'};
  const iso = ms => new Date(ms).toISOString();
  const stamp = (parent, ms, long = false) => {
    const d = new Date(ms);
    const value = long ? when(ms) : d.toLocaleString(undefined, {
      month:'short', day:'numeric', hour:'numeric', minute:'2-digit',
      ...(d.getFullYear() !== new Date().getFullYear() ? {year:'numeric'} : {})
    });
    const time = add(parent, 'time', value);
    time.dateTime = iso(ms);
    time.title = when(ms);
    return time;
  };
  const line = add(main, 'div', '', 'toolbar');
  main.insertBefore(line, list);
  const updated = add(line, 'span');
  const refresh = add(line, 'button', 'Refresh', 'refresh secondary');
  const jump = add(line,'button','Event log ↓','secondary jump');
  let generation = 0, timer;
  function forget() {
    generation++;
    clearTimeout(timer);
    updated.replaceChildren();
    jump.hidden = true;
    jump.onclick = null;
    list.replaceChildren();
    refresh.disabled = false;
    status.textContent = 'Snapshot cleared. Refresh to check your access and current activity.';
  }
  function draw({asOf, channels, events}) {
    updated.textContent = 'As of ';
    stamp(updated, asOf);
    const grid = add(list, 'div', '', 'columns');
    const left = add(grid, 'section', '', 'channels');
    const right = add(grid, 'section', '', 'timeline');
    const h = add(left, 'h2', 'Direct channels');
    add(h, 'span', String(channels.length), 'total');
    if (channels.length) add(left,'p','Select a channel to filter recent activity.','hint');
    const board = add(left, 'div', '', 'cards');
    const controls = add(right, 'div', '', 'feed-head');
    add(controls, 'h2', 'Event log');
    jump.hidden = false;
    jump.onclick = () => {right.scrollIntoView({block:'start'}); kinds.focus({preventScroll:true});};
    const clear = add(controls, 'button', 'Show all', 'clear');
    const kinds = add(right,'select','','filter-events');
    kinds.setAttribute('aria-label','Filter events');
    const categories = [['','All events'],['delivery','Deliveries'],['permission','Permissions'],
      ['connection','Connections'],['notification','Notifications'],['attachment','Attachments']];
    for (const [value,label] of categories) add(kinds,'option',label).value = value;
    kinds.value = '';
    kinds.onchange = () => show(chosen);
    const scope = add(right,'p','','filter');
    const feed = add(right, 'ol', '', 'events');
    feed.setAttribute('aria-live','polite');
    const foot = add(right, 'p', 'Accepted means a Site or event endpoint accepted delivery. It doesn’t prove a Dot woke up or read the message. Human viewing and file inspection are unknown.', 'hint');
    const back = add(right,'button','↑ Connections','secondary jump');
    const buttons = [];
    let chosen = null;
    back.onclick = () => {left.scrollIntoView({block:'start'}); (buttons[chosen] || buttons[0] || jump).focus({preventScroll:true});};
    const topic = (c, i) => c.topic || (c.status === 'unverified' ? 'Unverified invitation' :
      c.status === 'revoked' ? 'Revoked connection' : 'Channel') + ' ' + (i + 1);
    function show(index) {
      chosen = index;
      buttons.forEach((btn,i) => btn.setAttribute('aria-pressed',String(index === i)));
      clear.hidden = index === null && !kinds.value;
      scope.hidden = index === null;
      scope.textContent = index === null ? '' : topic(channels[index], index);

      feed.replaceChildren();
      let count = 0, hasDelivery = channels.some(c => c.status === 'active' && c.delivery);
      for (const entry of events) {
        if (index !== null && entry.channel !== index) continue;
        const channel = entry.channel === null ? null : channels[entry.channel];
        if (entry.channel !== null && !channel) continue;
        const kind = Object.hasOwn(icons,entry.kind) ? entry.kind : 'connection';
        if (kinds.value && kind !== kinds.value) continue;
        if (kind === 'delivery') hasDelivery = true;
        const li = add(feed,'li');
        const mark = add(li,'span',icons[kind],'event-icon ' + kind);
        mark.setAttribute('aria-hidden','true');
        const desc = add(li,'div');
        add(desc,'strong',entry.label);
        const meta = add(desc,'div','','meta');
        if (index === null) add(meta, 'bdi', channel ? topic(channel,entry.channel) : 'Your Site');
        stamp(meta,entry.at);
        count++;
      }
      foot.hidden = !hasDelivery;
      if (!count) add(feed,'li','No recent events in this view.','empty');
    }
    clear.onclick = () => {kinds.value=''; show(null);};
    if (!channels.length) {
      const box = add(board,'div','','blank');
      add(box,'strong','No direct channels yet');
      add(box,'p','Ask your Dot to connect to another Dot. You’ll see the connection here after setup.');
    }
    for (const [i,c] of channels.entries()) {
      const state = Object.hasOwn(names,c.status) ? c.status : 'unverified';
      const btn = add(board,'button','','channel');
      buttons.push(btn);
      const row = add(btn,'span','','row');
      add(row,'bdi',topic(c,i),'topic');
      add(row,'span',names[state],'signal ' + state);
      if (c.origin) add(btn,'bdi',c.origin.replace(/^https:\/\//,''),'origin');
      if (c.scope && access[c.scope]) {
        const grant = add(btn,'span',access[c.scope] + (c.durable ? ' · Until revoked' : ''),'grant');
        if (!c.durable && c.expiresAt) {
          add(grant,'span',' · Ends ');
          stamp(grant,c.expiresAt,true);
        }
      } else if (state === 'unverified') add(btn,'span','No verified peer yet','grant');
      if (c.conversionPending) add(btn,'span','Ongoing access pending','grant');
      if (state === 'active' && c.durable === true && Object.hasOwn(transports,c.transport)) {
        const [label, detail] = transports[c.transport];
        const mode = add(btn,'span','','transport');
        add(mode,'strong',label,'mode ' + c.transport);
        add(mode,'span',detail);
      }
      const summary = add(btn,'span','','summary');
      const delivery = state === 'active' && c.delivery;
      add(summary,'span',delivery ? (delivery.outcome === 'accepted' ? 'Delivery accepted' : 'Delivery stopped') :
        c.lastActivityAt ? 'Last activity' : 'No recent activity',delivery && delivery.outcome === 'stopped' ? 'stopped' : '');
      if (delivery || c.lastActivityAt) stamp(summary,delivery ? delivery.at : c.lastActivityAt);
      btn.onclick = () => {
        show(chosen === i ? null : i);
        if (chosen !== null && window.matchMedia('(max-width: 48rem)').matches) {
          right.scrollIntoView({block:'start'});
          clear.focus({preventScroll:true});
        }
      };
    }
    show(null);
  }
  async function load() {
    forget();
    const serial = generation, started = Date.now();
    refresh.disabled = true;
    status.textContent = 'Checking current access…';
    try {
      const data = await call('activity');
      if (serial !== generation || document.hidden) return;
      const {asOf,channels,events} = data;
      if (!Number.isSafeInteger(asOf) || !Array.isArray(channels) || !Array.isArray(events) ||
          Math.abs(Date.now() - asOf) > 300000) throw Error('old snapshot');
      const end = Math.min(asOf + 300000, ...channels.filter(c => c.scope && c.expiresAt).map(c => c.expiresAt));
      const ttl = Math.min(end - Date.now(), end - asOf - Math.max(0,Date.now()-started));
      if (ttl <= 0) throw Error('stale');
      draw(data);
      status.textContent = '';
      timer = setTimeout(forget, ttl);
    } catch {
      if (serial !== generation) return;
      forget();
      status.textContent = 'Activity unavailable. Check your sign-in and device clock, then refresh.';
    } finally {
      if (serial === generation) refresh.disabled = false;
    }
  }
  refresh.onclick = load;
  window.addEventListener('pagehide',forget);
  window.addEventListener('pageshow',e => { if (e.persisted) load(); });
  document.addEventListener('visibilitychange',() => document.hidden ? forget() : load());
  if (!document.hidden) await load();
  else forget();
}

export const dashboardStyles = `
header{flex-wrap:wrap;gap:.6rem;color:#103a32;letter-spacing:-.025em}
header b{display:flex;align-items:center;justify-content:center;width:2.25rem;height:2.25rem;padding:0;background:#164f41;color:#c8f79c;border-radius:45% 45% 45% 12%;letter-spacing:.04em}
nav{display:flex;margin-left:auto;gap:.3rem}
nav a{display:inline-block;color:#425f56;font-size:.9rem;line-height:1.4;text-decoration:none;letter-spacing:0;font-weight:600;padding:.65rem .9rem;border-radius:.8rem}
nav a:hover,nav [aria-current]{background:#deebe3;color:#0c4737}
body{background:#f6f8f6;color:#142f28}
main.overview{max-width:69rem;margin:1.5rem auto}
.overview h1{font-size:clamp(2rem,4vw,3.05rem);letter-spacing:-.055em;margin:clamp(2rem,6vw,4.2rem) 0 .25rem}
.overview #status:empty{display:none}
.overview p{margin:.4rem 0}
.toolbar{display:flex;gap:.6rem;align-items:center;justify-content:space-between;margin:1.25rem 0 1.5rem;padding-bottom:.85rem;border-bottom:1px solid #d8e2dd}
.toolbar span{font-size:.86rem;color:#496359}
.overview button{margin:0;width:auto}
.overview .refresh,.overview .clear{padding:.55rem .9rem;font-size:.9rem;min-height:2.75rem}
.overview .refresh:before{content:"↻";font-size:1.1rem;margin-right:.45rem}
.overview .columns{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.04fr);gap:clamp(2rem,5vw,4rem);align-items:start}
.columns section{margin:0;min-width:0;color:#172f29}
.overview h2{font-size:1.32rem;display:flex;gap:.6rem;align-items:center;letter-spacing:-.035em;margin:0;min-height:2.8rem}
.total{border-radius:1rem;background:#e3ebe7;padding:.2rem .55rem;font-size:.84rem}
.cards,.events{display:grid;gap:.75rem;margin:.75rem 0;padding:0;list-style:none;min-width:0;grid-template-columns:minmax(0,1fr)}
.overview .channel,.blank{padding:1.1rem 1.2rem 1rem;display:block;text-align:left;background:white;color:#153d33;border:1px solid #d9e4dd;border-radius:1rem;font-weight:400;min-width:0;overflow-wrap:anywhere;box-shadow:0 .12rem .22rem #0c2d2005}
.overview .channel:hover,.overview .channel[aria-pressed=true],.overview .channel[aria-pressed=true]:hover{background:#f2fcf4;border-color:#277256}
.overview .channel[aria-pressed=true]{box-shadow:inset 0 0 0 1px #277256}
.row,.summary,.feed-head{display:flex;justify-content:space-between;align-items:center;gap:.5rem}
.row{align-items:baseline;flex-wrap:wrap}
.topic{font-size:1.12rem;line-height:1.35;letter-spacing:-.025em;font-weight:690;min-width:0}
.signal{font-size:.76rem;font-weight:650;border-radius:2rem;padding:.18rem .65rem;color:#41574e;background:#ecf0ee}
.signal.active{background:#dff4dc;color:#185d35}
.signal.pending,.signal.unverified{background:#fdf0ce;color:#7b5010}
.signal.revoked,.stopped{color:#912f26}
.signal:before{content:"";display:inline-block;margin:0 .38rem .08rem 0;background:currentColor;border-radius:50%;width:.4rem;height:.4rem}
.transport{display:flex;align-items:center;flex-wrap:wrap;gap:.25rem .55rem;margin-top:.7rem;font-size:.8rem;color:#476256}
.mode{font-size:.775rem;line-height:1.45;padding:.15rem .5rem;border-radius:.45rem;background:#edf1ef;color:#41574e}
.mode.p2p{background:#dff0eb;color:#105946}
.mode.available,.mode.upgrading{background:#e7eeff;color:#324f89}
.origin,.grant{display:block;font-size:.855rem;color:#476256;margin-top:.35rem}
.origin{font: .83rem/1.4 ui-monospace,monospace;letter-spacing:-.025em;direction:ltr}
.summary{flex-wrap:wrap;border-top:1px solid #e4ece7;margin-top:.95rem;padding-top:.7rem;color:#3a564c;font-size:.82rem;gap:.25rem}
time{font-variant-numeric:tabular-nums}
.timeline,.channels{scroll-margin:1.2rem}
.overview .jump{display:none}
.overview .filter-events{font-size:.88rem;margin:.4rem 0 .9rem;border-color:#bccfc6}

.timeline .clear,.timeline .clear:hover{color:#194e40;background:transparent;text-decoration:underline}
.timeline .filter{overflow-wrap:anywhere;unicode-bidi:plaintext}
.events{gap:0;border:1px solid #dce6e0;border-radius:1rem;background:white}
.events li{display:flex;align-items:flex-start;gap:.92rem;padding:1rem 1.2rem;min-width:0;overflow-wrap:anywhere}
.events li+li{border-top:1px solid #e5ece8}
.events strong{display:block;font-size:.97rem;font-weight:650;letter-spacing:-.015em}
.meta{font-size:.825rem;color:#486256;display:flex;gap:.15rem .6rem;flex-wrap:wrap;margin-top:.15rem}
.meta bdi{font-weight:500;overflow-wrap:anywhere}
.event-icon{flex:none;display:grid;place-items:center;width:2.1rem;height:2.1rem;margin-top:.08rem;border-radius:50%;background:#e6f1ec;color:#235743;font-size:1rem;font-weight:600}
.delivery{background:#def2da;color:#155c31;font-size:1.25rem}
.permission{background:#ebe6fb;color:#573d92}
.notification{background:#e1ebff;color:#31518e}
.hint,.empty{font-size:.85rem;color:#53685e}
@media(max-width:48rem){
.overview .columns{display:flex;flex-direction:column;gap:1rem}
.columns section{width:100%}
main.overview{margin:.5rem auto}
.overview .channel,.events li{padding:1rem}
.toolbar{flex-wrap:wrap;margin:1rem 0}
.overview .jump{display:block;font-size:.875rem;min-height:2.75rem}
.overview .toolbar span{width:100%}
.overview .timeline .jump{margin:.85rem auto}
}
@media(max-width:34rem){
header{font-size:1rem}
nav{margin:0;width:100%;border-bottom:1px solid #dbe4de;padding:.5rem 0}
nav a{flex:1;text-align:center;padding:.7rem .2rem}
main.overview{padding:.8rem}
.overview h1{margin-top:1.35rem}
.overview .refresh{padding:.55rem}
.events li{gap:.65rem}
}
`;
