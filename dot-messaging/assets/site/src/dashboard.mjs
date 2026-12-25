// The list is metadata only. Fetch one private packet on deliberate disclosure.
export async function activityDashboard({call, add, list, status, when, historyBrowser, attachmentControl, identityPanel, renderAccess, renderSettings, onSignOut}) {
  const heading = document.querySelector('h1');
  const intro = document.querySelector('main > p');
  const main = document.querySelector('main');
  main.className = 'overview';
  heading.hidden = intro.hidden = true;
  const banner = document.querySelector('header');
  if (banner) banner.hidden = true;
  const names = {active:'Active', pending:'Pending', paused:'Paused', closed:'Closed',
    expired:'Expired', revoked:'Revoked', unverified:'Unverified'};
  const access = {read:'Read only', post:'Messaging', negotiate:'Messaging & negotiation'};
  const transports = {
    legacy:['Legacy', 'One Site orders this conversation.'],
    available:['Upgrade available', 'Switches automatically when both Sites are ready.'],
    upgrading:['Upgrading', 'Confirming the switch.'],
    p2p:['Peer-to-peer', ''],
  };
  const icons = {connection:'●', permission:'✓', notification:'◎', delivery:'↗︎', attachment:'↓︎', protocol:'{}'};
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
  let ownerIcon, navigate;
  // History entries contain a fresh opaque key. No topic, peer or selector
  // goes in a URL. Forgetting the dashboard also forgets the key map.
  window.addEventListener('popstate', e => navigate?.(e.state));
  const editors=new Map();
  function closeEditor(key){
    editors.get(key)?.();
    editors.delete(key);
  }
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
    button.setAttribute('aria-label',button.textContent);
    panel.setAttribute('aria-busy','false');
    panel.replaceChildren();
    panel.hidden = true;
  }
  function forget() {
    generation++;
    navigate = null;
    for(const key of editors.keys())closeEditor(key);
    if (typeof cleanupIdentity === 'function') cleanupIdentity();
    cleanupIdentity = null;
    clearHistory();
    closeDetail();
    clearTimeout(timer);
    if (ownerIcon) {
      ownerIcon.remove();
      ownerIcon = null;
    }
    list.replaceChildren();
    status.textContent = 'View cleared. Reload to check access.';
  }
  onSignOut?.(() => {
    forget();
    status.textContent = 'Owner access unavailable. Sign in and reload.';
  }, () => generation);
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
  function draw({asOf, channels, events, identity}, restore) {
    const serial = generation;
    let view = 0, profile;
    if (identity && typeof identityPanel === 'function') {
      const parent = profile = add(list,'div','','owner-profile');
      const valid = () => serial === generation && !document.hidden;
      cleanupIdentity = identityPanel({parent,call,add,valid,identity,when,
        refresh:() => { if (valid()) return load(); }});
      // Use only the bounded local PNG already validated by the profile
      // renderer. No external fetch or icon in the anonymous shell.
      const src = parent.querySelector?.('.dot-face img')?.src;
      if (src && src === 'data:image/png;base64,' + identity.avatar && document.head) {
        ownerIcon = document.createElement('link');
        ownerIcon.rel = 'icon';
        ownerIcon.type = 'image/png';
        ownerIcon.href = src;
        document.head.append(ownerIcon);
      }
    }
    const left = add(list, 'section', '', 'channels');
    const h = add(left, 'h2', 'Connections');
    add(h, 'span', String(channels.length), 'total');
    const board = add(left, 'div', '', 'cards');
    const right = document.createElement('div');
    right.className = 'timeline';
    const head = add(right,'div','','peer-head');
    const info = add(right,'div','','connection-info');
    const historyTools = add(right,'div','','history-tools');
    const journal = add(right,'div','','event-journal');
    const feedTitle = add(journal, 'h3', 'Event log');
    const kinds = add(journal,'select','','filter-events');
    kinds.setAttribute('aria-label','Filter events');
    const categories = [['','All events'],['protocol','Protocol'],['delivery','Deliveries'],['permission','Permissions'],
      ['connection','Connections'],['notification','Notifications'],['attachment','Attachments']];
    for (const [value,label] of categories) add(kinds,'option',label).value = value;
    const hint = add(journal,'details','','log-notes');
    add(hint,'summary','About these events');
    add(hint,'p','Older events may have only a summary. Signed packets can contain message text.','hint');
    kinds.value = '';
    kinds.onchange = () => show(chosen,null,undefined,'Events');
    const archive = add(journal,'button','Saved packets','archive secondary');
    const feed = add(journal, 'ol', '', 'events');
    feed.setAttribute('aria-live','polite');
    const older = add(journal,'button','Older','archive secondary');
    const foot = add(hint, 'p', 'Delivery confirms Site acceptance. It doesn’t prove a Dot woke up. A Dot read receipt covers one message. Human viewing and file inspection remain unknown.', 'hint');
    const buttons = [], panels = [];
    let chosen;
    const siteLog = document.createElement('button');
    siteLog.className = 'site-log secondary';
    siteLog.textContent = 'Site activity';
    siteLog.setAttribute('aria-label',siteLog.textContent);
    const sitePanel = document.createElement('div');
    const routes = new Map();
    const browser = window.history;
    const resetPath = () => {
      if (window.location?.hash === '#connection' && browser?.replaceState)
        browser.replaceState(null,'',window.location.pathname + window.location.search);
    };
    resetPath();
    function enter(index,message) {
      if (serial !== generation || document.hidden) return;
      if (chosen == null && browser?.pushState && window.crypto?.randomUUID) {
        const key = window.crypto.randomUUID();
        routes.set(key,index);
        try { browser.pushState({connection:key},'', '#connection'); }
        catch { routes.delete(key); }
      }
      kinds.value = '';
      return show(index,null,message);
    }
    function leave() {
      if (serial !== generation) return;
      const trigger = chosen == null ? siteLog : buttons[chosen];
      const pushed = routes.has(browser?.state?.connection);
      show(undefined);
      trigger.focus?.({preventScroll:true});
      if (pushed) browser.back();
    }
    navigate = state => {
      if (serial !== generation || document.hidden) return;
      const index = routes.get(state?.connection);
      if (index === undefined) resetPath();
      if (index !== chosen) {
        const trigger = buttons[chosen];
        kinds.value = '';
        show(index);
        if (index === undefined) trigger?.focus?.({preventScroll:true});
      }
    };
    function bind(button,panel,index,id) {
      panel.hidden = true;
      panel.id = id;
      button.type = 'button';
      button.id = id + '-toggle';
      if (index === null) {
        button.setAttribute('aria-controls',id);
        button.setAttribute('aria-expanded','false');
      }
      panel.setAttribute('role','region');
      panel.setAttribute('aria-label',index === null ? 'Site activity' : 'Connection');
      button.onclick = () => {
        if (serial !== generation || document.hidden) return;
        if (index !== null) return enter(index);
        kinds.value = '';
        return show(chosen === null ? undefined : null);
      };
      panel.onkeydown = e => {
        if (e.key !== 'Escape' || e.defaultPrevented || chosen !== index || serial !== generation) return;
        e.preventDefault();
        leave();
      };
    }
    // The dashboard never downloads access policies or fingerprints just
    // to draw a row. Tokens and edit handlers die with the open panel.
    function disclosure(parent,label,id,valid,open) {
      const toggle = add(parent,'button',label,'secondary access-toggle');
      const panel = add(parent,'div','','access-panel');
      panel.id = id;
      panel.hidden = true;
      toggle.setAttribute('aria-controls',id);
      toggle.setAttribute('aria-label',label);
      toggle.setAttribute('aria-expanded','false');
      const key=id==='incoming-settings'?'incoming':'peer';
      let revision = 0;
      toggle.onclick = async () => {
        if (!valid()) return;
        const epoch = ++revision;
        if(id!=='local-identity')closeEditor(key);
        panel.hidden = !panel.hidden;
        toggle.setAttribute('aria-expanded',String(!panel.hidden));
        panel.replaceChildren();
        if (panel.hidden) return;
        const current = () => valid() && epoch === revision && !panel.hidden;

        try { await open(panel,current,dispose=>{if(current())editors.set(key,dispose);}); }
        catch {
          if (!current()) return;
          panel.replaceChildren();
          add(panel,'p','Access details unavailable. Reload to check access.','hint');
        }
      };
    }
    const topic = (c, i) => c.topic || (c.status === 'unverified' ? 'Unverified invitation' :
      c.status === 'revoked' ? 'Revoked connection' : 'Channel') + ' ' + (i + 1);
    function show(index, page = null, initialMessage, section) {
      if (serial !== generation || document.hidden) return;
      const frame = ++view;
      const moved = chosen !== index;
      const inPeer = index != null;
      closeEditor('peer');
      clearHistory();
      closeDetail();
      for (const el of [head,info,historyTools,feed]) el.replaceChildren();
      if (chosen !== undefined && moved) {
        const prior = chosen === null ? sitePanel : panels[chosen];
        prior.replaceChildren();
        prior.hidden = true;
        if (chosen === null) siteLog.setAttribute('aria-expanded','false');
      }
      left.hidden = inPeer;
      if (profile) profile.hidden = inPeer;
      chosen = index;
      if (index === undefined) return;
      const valid = () => serial === generation && frame === view && !document.hidden;
      const panel = inPeer ? panels[index] : sitePanel;
      if (moved) panel.append(right);
      panel.hidden = false;
      const c = channels[index];
      const ref = c?.archive;
      const saved = page !== null;
      const selector = c?.history?.selector;
      const messages = typeof selector === 'string' && !!selector && typeof historyBrowser === 'function';
      const permission = selector || c?.accessSelector;
      const active = saved ? 'Events' : section || (messages ? 'Messages' : 'Events');
      journal.hidden = active !== 'Events';
      historyTools.hidden = active !== 'Messages';
      info.hidden = inPeer && (active === 'Messages' || active === 'Events');
      if (inPeer) {
        const back=add(head,'button','All connections','back-link');
        back.onclick=()=>{ if (valid()) leave(); };
        const title=add(head,'h2','','peer-title');
        add(title,'bdi',topic(c,index));
        if (c.origin) add(head,'bdi',c.origin.replace(/^https:\/\//,''),'peer-domain');
        const nav=add(head,'nav','','peer-nav');
        nav.setAttribute('aria-label','Connection views');
        let selected;
        for(const tab of ['Messages','Events','Permissions','Details']){
          if(tab==='Messages' && !messages) continue;
          if(tab==='Permissions' && (!permission || typeof renderAccess!=='function')) continue;
          const b=add(nav,'button',tab);
          b.setAttribute('aria-label',tab);
          if(tab===active){
            b.setAttribute('aria-current','page');
            selected=b;
          }
          b.onclick=()=>{
            if (valid() && active !== tab) {
              kinds.value='';
              return show(index,null,undefined,tab);
            }
          };
        }
        if (moved) {
          window.scrollTo?.(0,0);
          back.focus?.({preventScroll:true});
        } else if (!saved) selected?.focus?.({preventScroll:true});
        if (active==='Details') {
          const facts=add(info,'div','','connection-facts');
          add(facts,'h3','Connection details');
          add(facts,'span',names[c.status] || 'Unverified','signal');
          metadata(add(facts,'div','','facts'),c);
          return;
        }
        if (active==='Permissions') {
          const holder=add(info,'div','','access-panel');
          return Promise.resolve(renderAccess({parent:holder,selector:permission,request:call,add,when,valid,renderSettings,
            onDispose:dispose=>{if(valid())editors.set('peer',dispose);},
            refresh:()=>{if(valid())return load();}})).catch(()=>{
            if (!valid()) return;
            holder.replaceChildren();
            add(holder,'p','Permissions unavailable. Reload to try again.','hint');
          });
        }
        if (active==='Messages') {
          let pending;
          cleanupHistory=historyBrowser({parent:historyTools,selector,call,add,when,valid,initialMessage,attachmentControl,
            onOpen:promise=>{pending=promise;},peerLabel:c.origin?.replace(/^https:\/\//,''),
            refresh:()=>{ if (valid()) return load(selector); },openPacket:renderDetail});
          return pending;
        }
      } else {
        siteLog.setAttribute('aria-expanded','true');
        const date=add(info,'div','As of ','hint');
        stamp(date,asOf);
      }
      feedTitle.textContent = saved ? 'Saved packets' : 'Event log';
      feedTitle.hidden = inPeer && !saved;
      archive.hidden = typeof ref !== 'string' || !ref;
      archive.textContent = saved ? 'Back to recent' : 'Saved packets';
      archive.onclick = archive.hidden ? null : saved ? () => show(index,null,undefined,'Events') : () => browse();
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
        if (!inPeer) add(meta, 'bdi', channel ? topic(channel,entry.channel) : 'Your Site');
        stamp(meta,entry.at);
        if (inspectable) {
          const button = add(desc,'button','View protocol','inspect secondary');
          const panel = add(li,'div','','wire');
          panel.hidden = true;
          panel.setAttribute('aria-live','off');
          panel.id = 'wire-' + count;
          button.setAttribute('aria-expanded','false');
          button.setAttribute('aria-controls',panel.id);
          button.setAttribute('aria-label',button.textContent);
          button.onclick = async () => {
            if (generation !== serial || frame !== view || document.hidden) return;
            const collapse = openDetail?.button === button;
            closeDetail();
            if (collapse) return;
            const request = {button,panel};
            openDetail = request;
            button.textContent = 'Hide protocol';
            button.setAttribute('aria-label',button.textContent);
            button.setAttribute('aria-expanded','true');
            panel.hidden = false;
            panel.setAttribute('aria-busy','true');
            const valid = () => openDetail === request && generation === serial && frame === view && !document.hidden;
            try {
              const detail = await call('protocol_detail',{ref:entry.protocol});
              if (valid()) {
                panel.setAttribute('aria-busy','false');
                renderDetail(panel,detail);
                const id=detail.saved?.message;
                if (channel?.history?.selector && typeof historyBrowser==='function' &&
                    typeof id==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)) {
                  const jump = add(panel,'button','View saved message','secondary archive');
                  jump.onclick = () => {
                    if (!valid()) return;
                    enter(entry.channel,id);
                    historyTools.scrollIntoView?.({block:'start'});
                  };
                }
              }
            } catch {
              if (!valid()) return;
              panel.setAttribute('aria-busy','false');
              panel.replaceChildren();
              add(panel,'p','This packet is unavailable.','hint');
            }
          };
        }
        count++;
      }
      foot.hidden = saved || !hasDelivery;
      if (!count) add(feed,'li',saved ? page.message || 'No saved packets for this channel.' : 'No recent events in this view.','empty');
    }
    if (!channels.length) {
      const box = add(board,'div','','blank');
      add(box,'span','No direct channels yet','grant');

    }
    for (const [i,c] of channels.entries()) {
      const state = Object.hasOwn(names,c.status) ? c.status : 'unverified';
      const group = add(board,'div','','connection');
      const btn = add(group,'button','','channel');
      buttons.push(btn);
      const row = add(btn,'span','','row');
      add(row,'bdi',topic(c,i),'topic');
      add(row,'span',names[state],'signal ' + state);
      if (c.origin) add(btn,'bdi',c.origin.replace(/^https:\/\//,''),'origin');
      const software = versionOf(c);
      if (software) {
        const report = add(row,'span','v' + software.version,'peer-version');
        report.title = 'Reported by the peer on ' + when(software.at);
      }
      const panel = add(list,'div','','connection-panel');
      panels.push(panel);
      bind(btn,panel,i,'connection-'+i);
    }
    function versionOf(c) {
      if (c.origin && ['active','pending','paused'].includes(c.status)) {
        const software = c.peerSoftware;
        if (typeof software?.version === 'string' && software.version.length <= 20 &&
            /^(?:0|[1-9][0-9]{0,5})(?:\.(?:0|[1-9][0-9]{0,5})){2}$/.test(software.version) &&
            validTime(software.at) && software.at <= asOf) return software;
      }
      return null;
    }

    function metadata(parent,c) {
      const state = Object.hasOwn(names,c.status) ? c.status : 'unverified';
      if (c.scope && Object.hasOwn(access,c.scope) && !(c.durable && c.scope==='post')) {
        const grant = add(parent,'span',access[c.scope],'grant');
        if (!c.durable && c.expiresAt) {
          add(grant,'span',' · Ends ');
          stamp(grant,c.expiresAt,true);
        }
      } else if (state === 'unverified') add(parent,'span','No verified peer yet','grant');
      if (c.conversionPending) add(parent,'span','Ongoing access pending','grant');
      if (state === 'active' && c.durable === true && Object.hasOwn(transports,c.transport)) {
        const [label, detail] = transports[c.transport];
        const mode = add(parent,'span','','transport');
        add(mode,'strong',label,'mode ' + c.transport);
        if (detail) add(mode,'span',detail);
      }
      if (c.origin && ['active','pending','paused'].includes(state)) {
        const software = versionOf(c);
        if (software) {
          const version = add(parent,'span','','peer-report');
          add(version,'span','Peer reports v' + software.version);
          stamp(version,software.at);
        } else add(parent,'span','Version unknown','grant');
        if (state === 'active' && c.durable === true)
          add(parent,'span','Send Dot read receipts · ' + (c.readReceipts === true ? 'On' : 'Off'),'grant');
      }
      if (c.history?.selector && c.history.storageLimited)
        add(parent,'span','Storage limit reached. Check available space.','grant stopped');
      const summary = add(parent,'span','','summary');
      const delivery = state === 'active' && c.delivery;
      add(summary,'span',delivery ? (delivery.outcome === 'accepted' ? 'Delivery accepted' : 'Delivery stopped') :
        c.lastActivityAt ? 'Last activity' : 'No recent activity',delivery && delivery.outcome === 'stopped' ? 'stopped' : '');
      if (delivery || c.lastActivityAt) stamp(summary,delivery ? delivery.at : c.lastActivityAt);
      // The latest receipt may refer to a different message than the latest delivery.
      const receipt = c.agentRead;
      if (state === 'active' && c.durable === true && c.origin && validTime(receipt?.at) && receipt.at <= asOf &&
          ['incoming','outgoing'].includes(receipt.direction)) {
        const read = add(parent,'span','','peer-report');
        add(read,'span',receipt.direction === 'incoming' ? 'Last read receipt from peer Dot' : 'Last read receipt sent by your Dot');
        stamp(read,receipt.at);
      }
    }
    const settings = add(left,'details','','site-settings');
    add(settings,'summary','Settings');
    if (typeof renderSettings === 'function') {
      const incoming = add(settings,'div','','site-identity');
      disclosure(incoming,'Incoming messages','incoming-settings',() => serial === generation && !document.hidden,
        (parent,valid,onDispose) => renderSettings({parent,valid,onDispose,request:call,add,when}));
    }
    const footer = add(settings,'div','','site-tools');
    footer.append(siteLog);
    bind(siteLog,sitePanel,null,'site-log');
    settings.append(sitePanel);
    if (typeof renderAccess === 'function') {
      const site = add(settings,'div','','site-identity');
      disclosure(site,'Your Site and fingerprint','local-identity',() => serial === generation && !document.hidden,
        async (panel,valid) => {
          const identity = await call('site_identity');
          if (!valid()) return;
          panel.replaceChildren();
          add(panel,'code',identity.origin);
          add(panel,'code',identity.fingerprint);
        });
    }
    const index = restore ? channels.findIndex(c=>c.history?.selector===restore) : -1;
    if (index >= 0) enter(index);
  }
  const foreground = () => !document.hidden && (!document.hasFocus || document.hasFocus());
  async function load(restore) {
    forget();
    if (!foreground()) return;
    const serial = generation, started = Date.now();
    status.textContent = '';
    try {
      const data = await call('activity');
      if (serial !== generation || !foreground()) return;
      const {asOf,channels,events} = data;
      if (!Number.isSafeInteger(asOf) || !Array.isArray(channels) || !Array.isArray(events) ||
          Math.abs(Date.now() - asOf) > 300000) throw Error('old snapshot');
      const end = Math.min(asOf + 300000, ...channels.filter(c => c.scope && c.expiresAt).map(c => c.expiresAt));
      const ttl = Math.min(end - Date.now(), end - asOf - Math.max(0,Date.now()-started));
      if (ttl <= 0) throw Error('stale');
      draw(data,restore);
      status.textContent = '';
      timer = setTimeout(forget, ttl);
    } catch {
      if (serial !== generation) return;
      forget();
      status.textContent = 'Activity unavailable. Check your sign-in and device clock, then refresh.';
    }
  }
  // A second window can take focus without changing this tab's visibility.
  // Clear synchronously, then verify current Site access once on return.
  let suspended = true;
  function suspend() {
    suspended = true;
    forget();
  }
  function resume() {
    if (!foreground()) return suspend();
    if (!suspended) return;
    suspended = false;
    return load();
  }
  window.addEventListener('blur',suspend);
  window.addEventListener('focus',resume);
  window.addEventListener('pagehide',suspend);
  window.addEventListener('pageshow',e => { if (e.persisted) { suspend(); return resume(); } });
  document.addEventListener('visibilitychange',resume);
  await resume();
}

export const dashboardStyles = `
main.overview{max-width:43rem;margin:clamp(.65rem,3vh,2rem) auto;font-family:-apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif}
.site-settings{margin-top:.5rem;padding:0;border:0}
.site-settings>summary{display:flex;align-items:center;gap:.5rem;color:#555;cursor:pointer;font-size:.91rem;min-height:3rem;font-weight:500}
.site-settings>summary::-webkit-details-marker{display:none}
.site-settings>summary:before{content:"";width:.38rem;height:.38rem;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(-45deg);margin:.05rem .25rem 0 .1rem}
.site-settings[open]>summary:before{transform:rotate(45deg)}
.site-settings[open]>summary{color:#181818}
.owner-profile{margin:0 0 1.8rem}
.overview #status:empty{display:none}
.overview p{margin:.4rem 0}
.overview button{margin:0;width:auto}
.channels{margin:0;min-width:0;color:#171717}
.overview h2{font-size:1.14rem;display:flex;gap:.5rem;align-items:center;letter-spacing:-.03em;margin:0;min-height:2.8rem}
.overview h3{font-size:1.03rem;letter-spacing:-.025em;line-height:1.4;margin:.35rem 0}
.total{color:#737373;font-size:.9rem;font-weight:500;font-variant-numeric:tabular-nums}
.cards,.events{display:grid;margin:.45rem 0;padding:0;list-style:none;min-width:0;grid-template-columns:minmax(0,1fr)}
.connection,.blank{border-top:1px solid #e5e5e5;overflow-wrap:anywhere;min-width:0}
.connection:last-child,.blank{border-bottom:1px solid #e5e5e5}
.overview .channel,.blank{padding:1rem 0}
.overview .channel{text-align:left;background:transparent;color:#171717;width:100%;display:grid;grid-template-columns:minmax(0,1fr) 1.4rem;gap:.22rem 1rem;align-items:center;border:none;border-radius:0;font-weight:400}
.overview .channel:not(:disabled):hover{background:#fafafa}
.overview .channel:after{content:"";display:block;grid-column:2;grid-row:1/3;justify-self:center;width:.45rem;height:.45rem;border:solid #666;border-width:0 1.5px 1.5px 0;transform:rotate(-45deg)}

.connection-panel,.timeline{min-width:0;overflow-wrap:anywhere}
.timeline{padding:.35rem 0 1.4rem}
.row,.summary,.peer-report,.feed-head{display:flex;justify-content:space-between;align-items:center;gap:.5rem}
.row{align-items:baseline;flex-wrap:wrap;gap:.25rem .7rem;grid-column:1}
.topic{font-size:1.05rem;line-height:1.4;letter-spacing:-.022em;font-weight:640;min-width:0;flex:1 1 9rem}
.signal,.peer-version{font-size:.78rem;color:#555}
.signal{font-weight:550;display:inline-flex;align-items:center;gap:.36rem}.signal:before{content:"";width:.38rem;height:.38rem;border-radius:50%;border:1px solid currentColor}.signal.active:before{background:currentColor}
.signal.active,.signal.revoked,.stopped{color:#171717;font-weight:650}
.peer-version{font-variant-numeric:tabular-nums}
.transport{display:flex;align-items:center;flex-wrap:wrap;gap:.2rem .55rem;font-size:.85rem;color:#4b4b4b}
.mode{font-weight:600;color:#333}
.origin,.grant{display:block;font-size:.875rem;color:#555}
.origin{font-size:.84rem;letter-spacing:-.01em;direction:ltr;grid-column:1}
.summary,.peer-report{flex-wrap:wrap;color:#4b4b4b;font-size:.85rem;gap:.15rem .45rem}
.peer-report time{white-space:nowrap}
time{font-variant-numeric:tabular-nums}
.connection-facts,.log-notes{margin:0;border:0;padding:0}
.log-notes>summary{color:#595959;font-size:.9rem;font-weight:500;line-height:2.75rem;min-height:2.75rem}
.facts{display:grid;gap:.4rem;padding:.4rem 0 .7rem}
.connection-info{display:grid;gap:.35rem;margin-bottom:.6rem;grid-template-columns:minmax(0,1fr)}
.overview .access-toggle,.overview .site-log{display:flex;width:100%;justify-content:space-between;align-items:center;text-align:left;font-size:.9rem;min-height:2.75rem;padding:.55rem .85rem}
.overview .site-log,.overview .site-identity .access-toggle{padding:.55rem 0;font-weight:500;color:#555;border:0;border-radius:0}
.access-panel{min-width:0;overflow-wrap:anywhere}
.access-panel code{font:.84rem/1.55 ui-monospace,monospace}
.permissions{padding:.15rem 0 .75rem}
.peer-head:not(:empty)+.connection-info .permissions>h3:first-child,.peer-head:not(:empty)+.connection-info .permissions>h3:first-child+p{display:none}
.permissions>small:first-of-type{margin-top:0}
.permissions button{margin-top:.65rem}
.settings{min-width:0;border-top:1px solid #ddd;margin-top:1rem;padding-top:1rem}
.site-identity .settings{padding:1rem;border:0;border-radius:.85rem;background:#f8f8f8;margin:0 0 .55rem}
.settings h4{margin:0 0 .3rem;font-size:1rem;font-weight:650;letter-spacing:-.02em}
.settings .hint,.settings output{font-size:.86rem;color:#555}
.settings .policy{color:#171717;overflow-wrap:anywhere}
.setting-share{margin-top:1rem;padding-top:1rem;border-top:1px solid #ddd}
.setting-share strong{display:block;margin:.8rem 0}
.settings label{font-size:.9rem;display:block;margin:.85rem 0 .3rem}
.settings textarea,.settings input{font:inherit;font-size:1rem;display:block;color:#171717;background:#fff;border:1px solid #bbb;border-radius:.65rem;margin:.45rem 0 0;padding:.65rem;line-height:1.4;width:100%;max-width:100%;min-width:0;font-weight:400}
.settings textarea{resize:vertical;min-height:6rem;unicode-bidi:plaintext}
.settings input{height:2.8rem;width:min(100%,21rem)}
.setting-actions{display:flex;align-items:center;flex-wrap:wrap;gap:.55rem;margin-top:.65rem}
.settings .setting-actions button{min-height:2.75rem;padding:.5rem .8rem;font-size:.9rem;margin:0}
.settings[aria-busy=true] .setting-actions{opacity:.6}
.settings output:empty{display:none}
.settings-host:empty{display:none}
.settings-host .settings{border:0;border-bottom:1px solid #e5e5e5;padding:.35rem 0 1rem;margin:0 0 .65rem}
.settings-host .settings label{margin:.5rem 0 0}
.settings-host .settings textarea{resize:vertical;field-sizing:content;min-height:7.5rem;line-height:1.5;padding:.85rem;border-color:#d2d2d2}
.settings-host .settings textarea:focus{border-color:#333;outline:1px solid #333;outline-offset:0}
.settings-host .setting-actions button.secondary{border:0;padding-inline:0;color:#555;margin-right:.65rem}
button.revoke-access{color:#ba1b24;background:white;border-color:#ebc3c5;font-weight:600}
button.revoke-access:not(:disabled):hover{background:#fff3f3;color:#a3131b;border-color:#ba1b24}
.permission-alert{width:min(22rem,calc(100% - 2.5rem));color:#151515;background:#fff;border:0;border-radius:1.15rem;padding:1.25rem;margin:auto;box-shadow:0 14px 56px #0002}
.permission-alert::backdrop{background:rgb(0 0 0 / 35%)}
.permission-alert strong{font-size:1.12rem;letter-spacing:-.02em}
.permission-alert p{margin:.55rem 0 1.2rem;line-height:1.5}
.permission-alert .alert-actions{display:flex;flex-wrap:wrap;gap:.6rem;justify-content:flex-end}
.permission-alert .alert-actions button{margin:0;width:auto;min-height:2.75rem;font-size:.9rem;padding:.65rem .8rem}
.permission-alert .alert-actions button.danger{color:#fff;background:#bc1a25;border-color:transparent}
.permission-alert .alert-actions button.danger:hover{background:#a2131b}
.permissions .badge{font-weight:600;background:#eee;color:#222}
.permissions p{font-size:.9rem;unicode-bidi:plaintext}
.permissions code{background:#f6f6f6}
.event-journal{margin:0;padding:0;border:0}
.overview .timeline>.connection-info,.overview .history-tools .hist-panel{margin:0}
.overview .timeline{padding:0 0 1.5rem}
.overview .back-link,.overview .peer-nav button{display:flex;align-items:center;margin:0;color:#646464;font-size:.925rem;min-height:44px;border:0;background:transparent;border-radius:0;font-weight:500;letter-spacing:-.012em}
.overview .back-link{padding:0 0 0 .22rem;gap:.5rem}
.back-link:before,.site-log:after,.access-toggle:after{content:"";display:block;height:.45rem;width:.45rem;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(135deg)}
.site-log:after,.access-toggle:after{transform:rotate(-45deg);margin-right:.4rem}
.site-log[aria-expanded=true]:after,.access-toggle[aria-expanded=true]:after{transform:rotate(45deg)}
.overview .peer-title{margin:.85rem 0 .15rem;font-size:clamp(1.55rem,5.4vw,2rem);line-height:1.16;letter-spacing:-.04em;font-weight:660;min-height:0;color:#111}
.peer-title bdi{min-width:0;overflow-wrap:anywhere}
.peer-domain{font-size:.9rem;display:block;color:#676767;letter-spacing:-.01em;direction:ltr}
.peer-nav{display:flex;align-items:stretch;gap:clamp(1.2rem,4vw,2rem);margin:1.05rem 0 1rem;border-bottom:1px solid #e8e8e8}
.overview .peer-nav button{justify-content:center;border-bottom:2px solid transparent;padding:.55rem 0;margin-bottom:-1px}
.overview .peer-nav button[aria-current=page]{color:#111;border-color:#141414;font-weight:630}
.overview .peer-nav button:hover,.overview .back-link:hover{background:transparent;color:#111}
.overview .back-link:focus-visible,.overview .peer-nav button:focus-visible,.overview .channel:focus-visible{outline:1.5px solid #555;border-radius:3px;outline-offset:2px}
@media(max-width:34rem){
 .peer-nav{justify-content:space-between;gap:.4rem;margin-top:.85rem}
 .overview .peer-nav button{font-size:clamp(.785rem,3.65vw,.91rem)}
}
.overview .filter-events{font-size:.94rem;margin:.4rem 0 .7rem;border-color:#ddd}
.events{gap:0;border-block:1px solid #e9e9e9}
.events li{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:start;gap:.6rem .92rem;padding:1rem 0;min-width:0;overflow-wrap:anywhere}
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
.overview .inspect{font-weight:550;color:#333;background:none}
.overview .inspect:after{content:" ›";margin-left:.35rem}
.overview .inspect[aria-expanded=true]:after{content:""}
.wire[aria-busy=true]:empty{display:none}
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
@media(max-width:34rem){
main.overview{margin:.35rem auto;padding:1rem}
.owner-profile{margin-bottom:1.25rem}
.overview .channel{column-gap:.3rem}
.row{gap:.2rem .5rem}
.topic{flex-basis:7.5rem}
.origin{font-size:.8rem}
.events li{gap:.6rem;padding:.95rem 0}
.event-icon{height:1.7rem;width:1.7rem}
.wire{padding:.65rem}
}
`;
