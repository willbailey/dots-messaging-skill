// The list is metadata only. Fetch one private packet on deliberate disclosure.
export async function activityDashboard({call, add, list, status, when, historyBrowser, attachmentControl, identityPanel}) {
  const heading = document.querySelector('h1');
  const intro = document.querySelector('main > p');
  const main = document.querySelector('main');
  main.className = 'overview';
  heading.textContent = 'Connections';
  intro.textContent = 'Private to you. Protocol records can include message text.';
  const names = {active:'Active', pending:'Pending', paused:'Paused', closed:'Closed',
    expired:'Expired', revoked:'Revoked', unverified:'Unverified'};
  const access = {read:'Read only', post:'Messaging', negotiate:'Messaging & negotiation'};
  const transports = {
    legacy:['Legacy', 'One Site orders this conversation.'],
    available:['Upgrade available', 'Switches automatically when both Sites are ready.'],
    upgrading:['Upgrading', 'Confirming the switch.'],
    p2p:['Peer-to-peer', ''],
  };
  const icons = {connection:'●', permission:'✓', notification:'◎', delivery:'↗', attachment:'↓', protocol:'{}'};
  const iso = ms => new Date(ms).toISOString();
  const validTime = ms => Number.isSafeInteger(ms) && ms > 0 && ms <= 8640000000000000;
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
  let generation = 0, timer, openDetail = null, cleanupHistory, cleanupIdentity;
  function clearHistory() {
    if (typeof cleanupHistory === 'function') cleanupHistory();
    cleanupHistory = null;
  }
  function closeDetail() {
    if (!openDetail) return;
    const {button, panel} = openDetail;
    openDetail = null;
    button.setAttribute('aria-expanded','false');
    button.textContent = 'View protocol';
    panel.replaceChildren();
    panel.hidden = true;
  }
  function forget() {
    generation++;
    if (typeof cleanupIdentity === 'function') cleanupIdentity();
    cleanupIdentity = null;
    clearHistory();
    closeDetail();
    clearTimeout(timer);
    updated.replaceChildren();
    jump.hidden = true;
    jump.onclick = null;
    list.replaceChildren();
    refresh.disabled = false;
    status.textContent = 'Snapshot cleared. Refresh to check your access and current activity.';
  }
  function renderDetail(panel, record) {
    const {kind,direction,at,digest,format,packet,data,saved} = record;
    const exact = format === 'exact';
    if ((!exact && format !== 'redacted') || typeof kind !== 'string' ||
        !['incoming','outgoing'].includes(direction) || !Number.isSafeInteger(at) ||
        typeof digest !== 'string' || !/^[0-9a-f]{64}$/i.test(digest)) throw Error('Invalid detail');
    if (exact && (typeof packet?.body !== 'string' || typeof packet.sig !== 'string'))
      throw Error('Missing signed packet');
    const fields = exact ? JSON.parse(packet.body) : record.header ? {...record.header,data} : data;
    const block = (parent, label, text) => {
      add(parent,'small',label);
      const pre = add(parent,'pre',text);
      pre.setAttribute('dir','ltr');
      pre.setAttribute('tabindex','0');
      pre.setAttribute('aria-label',label);
    };
    panel.replaceChildren();
    const head = add(panel,'div','','wire-head');
    add(head,'strong',direction === 'incoming' ? 'Incoming' : 'Outgoing');
    add(head,'bdi',kind);
    stamp(panel,at,true);
    if (kind === 'agent.read' || kind === 'agent.read.ok') {
      const incoming = direction === 'incoming';
      const explanation = kind === 'agent.read'
        ? (incoming ? 'The peer Dot acknowledged reading this message.' : 'Your Dot acknowledged reading this message.')
        : (incoming ? 'The peer Site accepted your Dot’s read receipt.' : 'Your Site accepted the peer Dot’s read receipt.');
      add(panel,'p',explanation + ' Human viewing and file inspection remain unknown.','hint');
    }
    if (typeof saved?.text === 'string') {
      add(panel,'small','Saved message');
      const message = add(panel,'div','','wire-message');
      add(message,'bdi',saved.text);
      const file = saved.attachment;
      if (typeof file?.name === 'string' && Number.isSafeInteger(file.size) && file.size >= 0) {
        const fileInfo = add(message,'div','','wire-file');
        add(fileInfo,'bdi',file.name);
        add(fileInfo,'span',' · ' + file.size.toLocaleString() + ' bytes');
      }
    }
    if (!exact) add(panel,'p','Redacted for privacy. Only recognized fields were kept. The original body and signature are unavailable.','wire-warning');
    if (fields && typeof fields === 'object') {
      block(panel, exact ? 'Formatted body' : 'Retained fields', JSON.stringify(fields,null,2));
    }
    if (exact) {
      const raw = add(panel,'details');
      add(raw,'summary','Raw signed packet');
      block(raw,'Original body',packet.body);
      block(raw,'Signature',packet.sig);
    }
    block(panel,'SHA-256 of the original body',digest);
  }
  const quantity = n => n.toLocaleString() + (n === 1 ? ' message' : ' messages');
  const capacityLabel = n => n === null ? 'No message limit' : 'Keep the latest ' + quantity(n);
  const validCapacity = n => n === null || (Number.isSafeInteger(n) && n >= 1 && n <= 100000);

  function capacityControl(parent,{selector,capacity},valid) {
    if (!validCapacity(capacity)) return;
    const wrap = add(parent,'div','','capacity');
    const toggle = add(wrap,'button','History limit · ' + capacityLabel(capacity),'secondary capacity-toggle');
    const editor = add(wrap,'div','','capacity-editor');
    editor.id = 'history-limit-editor';
    toggle.setAttribute('aria-controls',editor.id);
    const label = add(editor,'label','','capacity-check');
    const capped = add(label,'input');
    capped.type = 'checkbox';
    add(label,'span','Set a message limit');
    const field = add(editor,'label','Messages to keep','capacity-field');
    const input = add(field,'input');
    input.type = 'text';
    input.inputMode = 'numeric';
    input.autocomplete = 'off';
    input.placeholder = '1–100,000';
    add(editor,'p','Sent and received messages share this limit. When it fills, each new message replaces the oldest. No time expiry. Storage quotas still apply.','hint');
    const review = add(editor,'button','Review change','secondary');
    const note = add(editor,'div','','capacity-note');
    note.setAttribute('role','status');
    const confirm = add(editor,'div','','capacity-confirm');
    let pending = false, epoch = 0;

    function resetReview() {
      epoch++;
      note.replaceChildren();
      confirm.replaceChildren();
      field.hidden = !capped.checked;
      review.disabled = review.hidden = false;
    }
    function expand(open) {
      editor.hidden = !open;
      toggle.setAttribute('aria-expanded',String(open));
      capped.checked = capacity !== null;
      input.value = capacity === null ? '' : String(capacity);
      resetReview();
    }
    expand(false);
    toggle.onclick = () => { if (valid() && !pending) expand(editor.hidden); };
    capped.onchange = input.oninput = () => {
      if (valid() && !pending) resetReview();
    };
    function proposed() {
      if (!capped.checked) return null;
      const raw = input.value.trim();
      return /^[1-9][0-9]{0,5}$/.test(raw) ? Number(raw) : NaN;
    }
    function changed() {
      epoch++;
      confirm.replaceChildren();
      note.replaceChildren();
      add(note,'p','Change unconfirmed. Your history or access may have changed. Refresh and review the limit again.','capacity-warning');
      review.hidden = true;
    }
    review.onclick = async () => {
      if (!valid() || pending || editor.hidden || review.disabled || review.hidden) return;
      resetReview();
      const next = proposed(), attempt = epoch;
      if (!validCapacity(next)) {
        add(note,'p','Enter a whole number from 1 to 100,000.','capacity-warning');
        return;
      }
      if (next === capacity) {
        add(note,'p','This is already your current setting.','hint');
        return;
      }
      const current = () => valid() && epoch === attempt && proposed() === next;
      review.disabled = true;
      add(note,'p','Checking saved history…','hint');
      try {
        const result = await call('history_limit',{selector,capacity:next});
        if (!current()) return;
        const {count,evict,revision,enabled} = result;
        if (result.capacity !== capacity || result.proposed !== next || !Number.isSafeInteger(count) || count < 0 ||
            evict !== (next === null ? 0 : Math.max(0,count-next)) ||
            typeof revision !== 'string' || !revision || typeof enabled !== 'boolean') throw Error('Stale preview');
        note.replaceChildren();
        review.hidden = true;
        add(note,'strong',capacityLabel(next));
        add(note,'p',quantity(count) + ' saved.' + (enabled ? '' : ' Saving will stay paused.'),'hint');
        if (evict) {
          add(note,'p','This permanently deletes the oldest ' + quantity(evict) +
            ' and their linked protocol records from this Site. Independently saved originals are kept.','capacity-warning');
        } else {
          add(note,'p','This change keeps all currently saved messages.','hint');
        }
        const apply = add(confirm,'button',evict ? 'Delete ' + quantity(evict) + ' and save' : 'Save limit',evict ? 'danger' : '');
        const cancel = add(confirm,'button','Cancel','secondary');
        cancel.onclick = () => { if (current() && !pending) expand(false); };
        apply.onclick = async () => {
          if (pending || !current()) return;
          pending = true;
          apply.disabled = cancel.disabled = input.disabled = capped.disabled = toggle.disabled = true;
          closeDetail();
          try {
            const updated = await call('set_history_limit',{selector,capacity:next,revision,confirmEviction:evict>0});
            if (!current()) return;
            if (updated.capacity !== next || updated.evicted !== evict || updated.enabled !== enabled ||
                updated.count !== count-evict) throw Error('Unconfirmed update');
            await load(selector,'History limit saved.' + (evict ? ' Removed ' + quantity(evict) + '.' : ''));
          } catch {
            if (current()) {
              changed();
              pending = false;
              input.disabled = capped.disabled = toggle.disabled = false;
            }
          }
        };
      } catch {
        if (current()) changed();
      }
    };
  }
  function draw({asOf, channels, events, identity}, restore) {
    const serial = generation;
    let view = 0;
    updated.textContent = 'As of ';
    stamp(updated, asOf);
    if (identity && typeof identityPanel === 'function') {
      const parent = add(list,'div','','owner-profile');
      const valid = () => serial === generation && !document.hidden;
      cleanupIdentity = identityPanel({parent,call,add,valid,identity,when,
        refresh:() => { if (valid()) return load(); }});
    }
    const grid = add(list, 'div', '', 'columns');
    const left = add(grid, 'section', '', 'channels');
    const right = add(grid, 'section', '', 'timeline');
    const h = add(left, 'h2', 'Direct channels');
    add(h, 'span', String(channels.length), 'total');
    if (channels.length) add(left,'p','Choose a channel to see its history and events.','hint');
    const board = add(left, 'div', '', 'cards');
    const controls = add(right, 'div', '', 'feed-head');
    const feedTitle = add(controls, 'h2', 'Event log');
    jump.hidden = false;
    jump.onclick = () => {right.scrollIntoView({block:'start'}); kinds.focus({preventScroll:true});};
    const clear = add(controls, 'button', 'Show all', 'clear');
    const kinds = add(right,'select','','filter-events');
    kinds.setAttribute('aria-label','Filter events');
    const categories = [['','All events'],['protocol','Protocol'],['delivery','Deliveries'],['permission','Permissions'],
      ['connection','Connections'],['notification','Notifications'],['attachment','Attachments']];
    for (const [value,label] of categories) add(kinds,'option',label).value = value;
    const hint = add(right,'p','Events before the upgrade and local changes show a summary only.','hint');
    kinds.value = '';
    kinds.onchange = () => show(chosen);
    const scope = add(right,'p','','filter');
    const historyTools = add(right,'div','','history-tools');
    const archive = add(right,'button','Saved packets','archive secondary');
    const feed = add(right, 'ol', '', 'events');
    feed.setAttribute('aria-live','polite');
    const older = add(right,'button','Older','archive secondary');
    const foot = add(right, 'p', 'Acceptance confirms delivery to an endpoint. It doesn’t prove a Dot woke up. A Dot read receipt covers one message. Human viewing and file inspection remain unknown.', 'hint');
    const back = add(right,'button','↑ Connections','secondary jump');
    const buttons = [];
    let chosen = null;
    back.onclick = () => {left.scrollIntoView({block:'start'}); (buttons[chosen] || buttons[0] || jump).focus({preventScroll:true});};
    const topic = (c, i) => c.topic || (c.status === 'unverified' ? 'Unverified invitation' :
      c.status === 'revoked' ? 'Revoked connection' : 'Channel') + ' ' + (i + 1);
    function show(index, page = null, initialMessage) {
      if (serial !== generation || document.hidden) return;
      const frame = ++view;
      clearHistory();
      historyTools.replaceChildren();
      closeDetail();
      chosen = index;
      buttons.forEach((btn,i) => btn.setAttribute('aria-pressed',String(index === i)));
      clear.hidden = index === null && !kinds.value;
      scope.hidden = index === null;
      scope.textContent = index === null ? '' : topic(channels[index], index);
      const ref = channels[index]?.archive;
      const saved = page !== null;
      const selector = channels[index]?.history?.selector;
      if (!saved && typeof selector === 'string' && selector) {
        const valid = () => serial === generation && frame === view && !document.hidden;
        const parent = add(historyTools,'div');
        capacityControl(historyTools,channels[index].history,valid);
        if (typeof historyBrowser === 'function') {
          cleanupHistory = historyBrowser({parent,selector,call,add,when,valid,initialMessage,attachmentControl,
            peerLabel:channels[index].origin?.replace(/^https:\/\//,''),
            refresh:() => { if (valid()) return load(selector); },openPacket:renderDetail});
        }
      }
      feedTitle.textContent = saved ? 'Saved packets' : 'Event log';
      archive.hidden = typeof ref !== 'string' || !ref;
      archive.textContent = saved ? 'Back to recent' : 'Saved packets';
      archive.onclick = archive.hidden ? null : saved ? () => show(index) : () => browse();
      older.hidden = !page?.next;
      older.onclick = older.hidden ? null : () => browse(page.next);
      kinds.hidden = hint.hidden = saved;
      feed.replaceChildren();
      async function browse(before) {
        if (serial !== generation || frame !== view || document.hidden) return;
        show(index,{items:[],message:'Checking saved packets…'});
        const pending = view;
        const valid = () => serial === generation && pending === view && !document.hidden;
        try {
          const args = {archive:ref};
          if (before !== undefined) args.before = before;
          const result = await call('protocol_page',args);
          if (!valid()) return;
          if (!Array.isArray(result.items) || (result.next !== null &&
              (!Number.isSafeInteger(result.next) || result.next <= 0 || (before !== undefined && result.next >= before))) ||
              !result.items.every(row => typeof row.ref === 'string' && row.ref &&
                typeof row.kind === 'string' && ['incoming','outgoing'].includes(row.direction) &&
                Number.isSafeInteger(row.at) && Math.abs(row.at) <= 8640000000000000))
            throw Error('Invalid packet list');
          show(index,result);
          if (before !== undefined) archive.scrollIntoView?.({block:'nearest'});
        } catch {
          if (valid()) show(index,{items:[],message:'Saved packets unavailable. Refresh to check access.'});
        }
      }
      const entries = saved ? page.items.map(item => ({
        kind:'protocol', channel:index, at:item.at, protocol:item.ref,
        label:(item.direction === 'incoming' ? 'Incoming' : 'Outgoing') + ' · ' + item.kind
      })) : events;
      let count = 0, hasDelivery = channels.some(c => c.status === 'active' && (c.delivery || c.agentRead));
      for (const entry of entries) {
        if (index !== null && entry.channel !== index) continue;
        const channel = entry.channel === null ? null : channels[entry.channel];
        if (entry.channel !== null && !channel) continue;
        const kind = Object.hasOwn(icons,entry.kind) ? entry.kind : 'connection';
        const inspectable = typeof entry.protocol === 'string' && entry.protocol.length > 0;
        if (!saved && kinds.value && kind !== kinds.value && !(kinds.value === 'protocol' && inspectable)) continue;
        if (kind === 'delivery') hasDelivery = true;
        const li = add(feed,'li');
        const mark = add(li,'span',icons[kind],'event-icon ' + kind);
        mark.setAttribute('aria-hidden','true');
        const desc = add(li,'div','','event-caption');
        add(desc,'strong',entry.label);
        const meta = add(desc,'div','','meta');
        add(meta, 'bdi', channel ? topic(channel,entry.channel) : 'Your Site');
        stamp(meta,entry.at);
        if (inspectable) {
          const button = add(desc,'button','View protocol','inspect secondary');
          const panel = add(li,'div','','wire');
          panel.hidden = true;
          panel.setAttribute('aria-live','off');
          panel.id = 'wire-' + count;
          button.setAttribute('aria-expanded','false');
          button.setAttribute('aria-controls',panel.id);
          button.onclick = async () => {
            if (generation !== serial || frame !== view || document.hidden) return;
            const collapse = openDetail?.button === button;
            closeDetail();
            if (collapse) return;
            const request = {button,panel};
            openDetail = request;
            button.textContent = 'Hide protocol';
            button.setAttribute('aria-expanded','true');
            panel.hidden = false;
            add(panel,'p','Checking access…');
            const valid = () => openDetail === request && generation === serial && frame === view && !document.hidden;
            try {
              const detail = await call('protocol_detail',{ref:entry.protocol});
              if (valid()) {
                renderDetail(panel,detail);
                const id=detail.saved?.message;
                if (channel?.history?.selector && typeof historyBrowser==='function' &&
                    typeof id==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)) {
                  const jump = add(panel,'button','View saved message','secondary archive');
                  jump.onclick = () => { if (valid()) show(entry.channel,null,id); };
                }
              }
            } catch {
              if (!valid()) return;
              panel.replaceChildren();
              add(panel,'p','Protocol details unavailable. Refresh to check access. The record may have expired or been deleted.','hint');
            }
          };
        }
        count++;
      }
      foot.hidden = saved || !hasDelivery;
      if (!count) add(feed,'li',saved ? page.message || 'No saved packets for this channel.' : 'No recent events in this view.','empty');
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
        if (detail) add(mode,'span',detail);
      }
      if (c.origin && ['active','pending','paused'].includes(state)) {
        const software = c.peerSoftware;
        if (typeof software?.version === 'string' && software.version.length <= 20 &&
            /^(?:0|[1-9][0-9]{0,5})(?:\.(?:0|[1-9][0-9]{0,5})){2}$/.test(software.version) &&
            validTime(software.at) && software.at <= asOf) {
          const version = add(btn,'span','','peer-report');
          add(version,'span','Peer reports v' + software.version);
          stamp(version,software.at);
        } else add(btn,'span','Peer version unknown','grant');
        if (state === 'active' && c.durable === true)
          add(btn,'span','Send Dot read receipts · ' + (c.readReceipts === true ? 'On' : 'Off'),'grant');
      }
      if (c.history?.selector && validCapacity(c.history.capacity)) {
        add(btn,'span','History · ' + capacityLabel(c.history.capacity),'grant');
        if (c.history.storageLimited) add(btn,'span','Storage limit reached. Check available space.','grant stopped');
      }
      const summary = add(btn,'span','','summary');
      const delivery = state === 'active' && c.delivery;
      add(summary,'span',delivery ? (delivery.outcome === 'accepted' ? 'Delivery accepted' : 'Delivery stopped') :
        c.lastActivityAt ? 'Last activity' : 'No recent activity',delivery && delivery.outcome === 'stopped' ? 'stopped' : '');
      if (delivery || c.lastActivityAt) stamp(summary,delivery ? delivery.at : c.lastActivityAt);
      // The latest receipt may refer to a different message than the latest delivery.
      const receipt = c.agentRead;
      if (state === 'active' && c.durable === true && c.origin && validTime(receipt?.at) && receipt.at <= asOf &&
          ['incoming','outgoing'].includes(receipt.direction)) {
        const read = add(btn,'span','','peer-report');
        add(read,'span',receipt.direction === 'incoming' ? 'Last read receipt from peer Dot' : 'Last read receipt sent by your Dot');
        stamp(read,receipt.at);
      }
      btn.onclick = () => {
        show(chosen === i ? null : i);
        if (chosen !== null && window.matchMedia('(max-width: 48rem)').matches) {
          right.scrollIntoView({block:'start'});
          clear.focus({preventScroll:true});
        }
      };
    }
    const index = restore ? channels.findIndex(c=>c.history?.selector===restore) : -1;
    show(index < 0 ? null : index);
  }
  async function load(restore,notice='') {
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
      draw(data,restore);
      status.textContent = notice;
      timer = setTimeout(forget, ttl);
    } catch {
      if (serial !== generation) return;
      forget();
      status.textContent = 'Activity unavailable. Check your sign-in and device clock, then refresh.';
    } finally {
      if (serial === generation) refresh.disabled = false;
    }
  }
  refresh.onclick = () => load();
  window.addEventListener('pagehide',forget);
  window.addEventListener('pageshow',e => { if (e.persisted) load(); });
  document.addEventListener('visibilitychange',() => document.hidden ? forget() : load());
  if (!document.hidden) await load();
  else forget();
}

export const dashboardStyles = `
header{flex-wrap:wrap;gap:.6rem;color:#171717;letter-spacing:-.025em}
header b{display:flex;align-items:center;justify-content:center;width:2rem;height:2rem;padding:0;background:#171717;color:#fff;border-radius:50%;letter-spacing:.04em}
nav{display:flex;margin-left:auto;gap:.3rem}
nav a{display:inline-block;color:#4b4b4b;font-size:.9rem;line-height:1.4;text-decoration:none;letter-spacing:0;font-weight:600;padding:.65rem .9rem;border-radius:.8rem}
nav a:hover,nav [aria-current]{background:#f2f2f2;color:#272727}
main.overview{max-width:69rem;margin:1.5rem auto}
.overview h1{font-size:clamp(1.9rem,4vw,2.55rem);letter-spacing:-.05em;margin:clamp(1.5rem,4vw,2.5rem) 0 .25rem}
.owner-profile{margin:0 0 1.5rem}
.overview #status:empty{display:none}
.overview p{margin:.4rem 0}
.toolbar{display:flex;gap:.6rem;align-items:center;justify-content:space-between;margin:.7rem 0 1rem;padding-bottom:.65rem;border-bottom:1px solid #e2e2e2}
.toolbar span{font-size:.86rem;color:#4b4b4b}
.overview button{margin:0;width:auto}
.overview .refresh,.overview .clear{padding:.55rem .9rem;font-size:.9rem;min-height:2.75rem}
.overview .refresh:before{content:"↻";font-size:1.1rem;margin-right:.45rem}
.overview .columns{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.04fr);gap:clamp(2rem,5vw,4rem);align-items:start}
.columns section{margin:0;min-width:0;color:#171717}
.overview h2{font-size:1.32rem;display:flex;gap:.6rem;align-items:center;letter-spacing:-.035em;margin:0;min-height:2.8rem}
.total{border-radius:1rem;background:#f2f2f2;padding:.2rem .55rem;font-size:.84rem}
.cards,.events{display:grid;gap:.75rem;margin:.75rem 0;padding:0;list-style:none;min-width:0;grid-template-columns:minmax(0,1fr)}
.overview .channel,.blank{padding:1.1rem 1.2rem 1rem;display:block;text-align:left;background:white;color:#272727;border:1px solid #e2e2e2;border-radius:1rem;font-weight:400;min-width:0;overflow-wrap:anywhere;}
.overview .channel:not(:disabled):hover,.overview .channel[aria-pressed=true],.overview .channel[aria-pressed=true]:hover{background:#f8f8f8;border-color:#5b5b5b}
.overview .channel[aria-pressed=true]{box-shadow:inset 0 0 0 1px #5b5b5b}
.row,.summary,.peer-report,.feed-head{display:flex;justify-content:space-between;align-items:center;gap:.5rem}
.row{align-items:baseline;flex-wrap:wrap}
.topic{font-size:1.12rem;line-height:1.35;letter-spacing:-.025em;font-weight:690;min-width:0}
.signal{font-size:.76rem;font-weight:650;border-radius:2rem;padding:.18rem .65rem;color:#4b4b4b;background:#f2f2f2}
.signal.active{background:#222;color:white}
.signal.pending,.signal.unverified{background:white;box-shadow:inset 0 0 0 1px #aaa}
.signal.revoked,.stopped{font-weight:700;color:#222}
.signal:before{content:"";display:inline-block;margin:0 .38rem .08rem 0;background:currentColor;border-radius:50%;width:.4rem;height:.4rem}
.transport{display:flex;align-items:center;flex-wrap:wrap;gap:.25rem .55rem;margin-top:.7rem;font-size:.8rem;color:#4b4b4b}
.mode{font-size:.8rem;line-height:1.45;color:#333}
.origin,.grant{display:block;font-size:.855rem;color:#4b4b4b;margin-top:.35rem}
.origin{font: .83rem/1.4 ui-monospace,monospace;letter-spacing:-.025em;direction:ltr}
.summary,.peer-report{flex-wrap:wrap;margin-top:.35rem;color:#4b4b4b;font-size:.82rem;gap:.15rem .45rem}
.summary{border-top:1px solid #eee;margin-top:.7rem;padding-top:.5rem}
.peer-report time{white-space:nowrap}
time{font-variant-numeric:tabular-nums}
.timeline,.channels{scroll-margin:1.2rem}
.overview .jump{display:none}
.overview .filter-events{font-size:1rem;margin:.4rem 0 .9rem;border-color:#c3c3c3}

.timeline .clear,.timeline .clear:not(:disabled):hover{color:#272727;background:transparent;text-decoration:underline}
.timeline .filter{overflow-wrap:anywhere;unicode-bidi:plaintext}
.capacity{margin:.6rem 0}
.overview .capacity-toggle{text-align:left;display:flex;width:100%;align-items:center;justify-content:space-between;gap:.5rem}
.capacity-toggle:after{content:"+";font-size:1.1rem;line-height:1}
.capacity-toggle[aria-expanded=true]:after{content:"−"}
.capacity-editor{padding:.85rem 1rem;border-radius:.85rem;background:#fff;border:1px solid #e2e2e2;margin-top:.45rem;overflow-wrap:anywhere}
.capacity .capacity-check{display:flex;gap:.55rem;align-items:center;min-height:2.75rem;cursor:pointer}
.capacity-editor .capacity-field{font-size:.89rem}
.capacity-field input{display:block;height:2.8rem;max-width:100%;width:12rem;border:1px solid #888888;border-radius:.7rem;padding:.5rem .65rem;color:#272727;font:inherit;font-size:1rem}
.capacity-editor button,.overview .capacity-toggle{font-size:.9rem;min-height:2.75rem;padding:.55rem .85rem}
.capacity-editor .capacity-warning{color:#171717;background:#f6f6f6;border-left:3px solid;padding:.65rem .8rem;font-weight:600;font-size:.92rem}
.capacity-note:not(:empty){margin-top:.75rem}
.capacity-confirm{display:flex;flex-wrap:wrap;gap:.5rem}
.capacity .secondary:disabled{background:#f2f2f2;color:#4b4b4b}
.events{gap:0;border:1px solid #e2e2e2;border-radius:1rem;background:white}
.events li{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:start;gap:.6rem .92rem;padding:1rem 1.2rem;min-width:0;overflow-wrap:anywhere}
.events .empty{display:block}
.event-caption{min-width:0}
.events li+li{border-top:1px solid #f2f2f2}
.events strong{display:block;font-size:.97rem;font-weight:650;letter-spacing:-.015em}
.meta{font-size:.825rem;color:#4b4b4b;display:flex;gap:.15rem .6rem;flex-wrap:wrap;margin-top:.15rem}
.meta bdi{font-weight:500;overflow-wrap:anywhere}
.event-icon{flex:none;display:grid;place-items:center;width:2.1rem;height:2.1rem;margin-top:.08rem;border-radius:50%;background:#f2f2f2;color:#272727;font-size:1rem;font-weight:600}
.delivery{font-size:1.25rem}
.protocol{font:600 .89rem ui-monospace,monospace}
.overview .archive,.overview .inspect{font-size:.89rem;min-height:2.75rem;padding:.45rem .85rem}
.overview .archive{margin:.65rem 0}
.overview .inspect{margin:.4rem 0 -.25rem;padding:.35rem .65rem .35rem 0;border-color:transparent;color:#4b4b4b}
.inspect:before{display:inline-block;content:"+";font-weight:700;width:1.2rem;margin-right:.35rem;border-radius:.35rem;background:#f2f2f2}
.inspect[aria-expanded=true]:before{content:"−"}
.wire{grid-column:1 / -1;min-width:0;padding:1rem;border-radius:.85rem;background:#f8f8f8;border:1px solid #e2e2e2}
.wire-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:.25rem .7rem}
.wire-head bdi{font:.87rem/1.45 ui-monospace,monospace;color:#272727}
.wire time,.wire-file{font-size:.83rem;color:#4b4b4b}
.wire-message{padding:.8rem .9rem;margin-top:.25rem;white-space:pre-wrap;background:white;border-radius:.7rem}
.wire-file{margin-top:.5rem}
.wire .wire-warning{color:#4b4b4b;font-size:.89rem;margin:.75rem 0}
.wire pre{max-height:21rem;max-height:min(40dvh,21rem);overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;unicode-bidi:isolate;margin:.35rem 0 0;font:.825rem/1.55 ui-monospace,monospace;padding:.7rem .8rem;background:#fff;border:1px solid #f2f2f2;color:#272727;border-radius:.6rem;user-select:text}
.wire details{margin-top:.75rem;padding-top:.5rem}
.wire summary{min-height:2.75rem;line-height:2.75rem;color:#4b4b4b}
.hint,.empty{font-size:.85rem;color:#5b5b5b}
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
nav{margin:0;width:100%;border-bottom:1px solid #e2e2e2;padding:.5rem 0}
nav a{flex:1;text-align:center;padding:.7rem .2rem}
main.overview{padding:.8rem}
.overview h1{margin-top:1.35rem}
.overview .refresh{padding:.55rem}
.events li{gap:.65rem}
.wire{padding:.75rem}
}
`;
