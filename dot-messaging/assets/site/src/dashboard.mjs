// Only a selected connection's Events view reads a bounded page of owner payloads.
// The overview and cross-connection Site activity stay metadata-only.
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
  let ownerIcon, activeKey, liveTimer;
  // The URL is a view hint only. Derive one local, non-authorizing digest per
  // connection after each owner check. Keep selectors and raw IDs out of URLs and history.
  const tabs = ['Messages','Events','Permissions','Details'];
  const hosted = /^\/admin(?:\/|$)/.test(window.location?.pathname);
  async function navigation({channels,consoleSelector}) {
    const routes=new Map(), keys=new Map(), legacy=new Map();
    const api=window.crypto?.subtle;
    if(!window.history?.pushState || !api)return {routes,keys,legacy};
    async function opaque(parts) {
      const bytes=new TextEncoder().encode(JSON.stringify(parts));
      const digest=new Uint8Array(await api.digest('SHA-256',bytes),0,16);
      digest[6]=(digest[6]&15)|64;
      digest[8]=(digest[8]&63)|128;
      const hex=Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('');
      return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
    }
    async function bindRoute(index,selector,available) {
      if(typeof selector!=='string' || !selector)return;
      const key=await opaque(['dashboard-view/2',selector]);
      for(const tab of available){
        // Retain old hash-only history for upgrades and standalone file previews.
        const old=(!hosted || window.location.hash==='#connection')
          ? await opaque(['dashboard-view/1',selector,tab]) : null;
        const path=index==='console'?'/admin/console':'/admin/c/'+key+'/'+tab.toLowerCase();
        const route={index,tab,path,key,old};
        routes.set(path,route);
        keys.set(index+':'+tab,route);
        if(old)legacy.set(old,route);
      }
    }
    const jobs=[bindRoute('console',consoleSelector,['Console'])];
    channels.forEach((c,i)=>{
      const available=tabs.filter(tab=>
        (tab!=='Messages' || (c.history?.selector && typeof historyBrowser==='function')) &&
        (tab!=='Permissions' || typeof renderAccess==='function'));
      jobs.push(bindRoute(i,c.history?.selector || c.accessSelector,available));
    });
    await Promise.all(jobs);
    return {routes,keys,legacy};
  }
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
    const {button,panel,description}=openDetail;
    openDetail = null;
    button.setAttribute('aria-expanded','false');
    button.setAttribute('aria-label','View protocol · '+description);
    panel.setAttribute('aria-busy','false');
    panel.replaceChildren();
    panel.hidden = true;
  }
  function forget(loading=false) {
    generation++;
    clearTimeout(liveTimer);
    activeKey = null;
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
    main.className='overview';
    status.textContent = loading ? '' : 'View cleared. Reload to check access.';
  }
  onSignOut?.(() => {
    forget();
    status.textContent = 'Owner access unavailable. Sign in and reload.';
  }, () => generation);
  function renderDetail(panel, record, terminal=false, inline=false) {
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
    if (terminal) {
      if(exact) {
        if(!inline)block(panel,'Raw signed packet',packet.body);
        if(!inline)block(panel,'Signature',packet.sig);
      } else {
        if(!inline)block(panel,'Retained fields',JSON.stringify(fields,null,2));
      }
      block(panel,'SHA-256 of the original body',digest);
      if(exact){
        const pretty=add(panel,'details');
        add(pretty,'summary','Formatted JSON');
        block(pretty,'Formatted body',JSON.stringify(fields,null,2));
      }
    } else {
      const head=add(panel,'div','','wire-head');
      add(head,'strong',direction === 'incoming' ? 'Incoming' : 'Outgoing');
      add(head,'bdi',kind);
      stamp(panel,at,true);
    }
    if (kind === 'agent.read' || kind === 'agent.read.ok') {
      const incoming = direction === 'incoming';
      const explanation = kind === 'agent.read'
        ? (incoming ? 'The peer Dot acknowledged reading this message.' : 'Your Dot acknowledged reading this message.')
        : (incoming ? 'The peer Site accepted your Dot’s read receipt.' : 'Your Site accepted the peer Dot’s read receipt.');
      add(panel,'p',explanation,'hint');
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
    if(terminal)return;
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
  function draw({asOf, channels, events, identity}, restore, {routes,keys,legacy}, focusKey) {
    const serial = generation;
    let view = 0, profile;
    if (identity && typeof identityPanel === 'function') {
      const parent = profile = add(list,'div','','owner-profile');
      profile.hidden = true;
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
    left.hidden = true;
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
    kinds.value='';
    const live=add(journal,'span','','stream-status');
    const feed=add(journal,'ol','','events');
    const earlierError=add(journal,'p','Couldn’t load earlier events.','hint');
    earlierError.setAttribute('role','status');
    const older=add(journal,'button','Older events','archive secondary');
    const buttons = [], panels = [];
    let chosen;
    const siteLog = document.createElement('button');
    siteLog.className = 'site-log secondary';
    siteLog.textContent = 'Site activity';
    siteLog.setAttribute('aria-label',siteLog.textContent);
    const sitePanel = document.createElement('div');
    const browser = window.history, here = window.location;
    const resetPath = () => {
      if (!here || !browser?.replaceState) return;
      const home=hosted?'/admin':here.pathname+here.search;
      if(here.pathname+here.search===home && !here.hash && browser.state==null)return;
      try { browser.replaceState(null,'',home); } catch {}
    };
    const resolve = state => {
      if(!here || (state!=null && (typeof state!=='object' || Object.keys(state).length!==1 ||
          !Object.hasOwn(state,'connection'))))return;
      if(here.hash==='#connection' && (!hosted || (here.pathname==='/admin' && !here.search)))
        return legacy.get(state?.connection);
      if(!hosted || here.search || here.hash)return;
      const route=routes.get(here.pathname);
      if(route && (state==null || state.connection===route.key))return route;
    };
    const remember = (index, tab, push) => {
      const route=keys.get(index+':'+tab);
      if (!route) return;
      const state={connection:hosted?route.key:route.old};
      try { browser[push?'pushState':'replaceState'](state,'',hosted?route.path:'#connection'); }
      catch { resetPath(); }
    };
    function enter(index,message) {
      if (serial !== generation || document.hidden) return;
      const tab=index==='console'?'Console':keys.has(index+':Messages')?'Messages':'Events';
      remember(index,tab,chosen==null && !resolve(browser?.state));
      kinds.value = '';
      return show(index,undefined,message);
    }
    function leave() {
      if (serial !== generation) return;
      if (browser?.state && browser.length>1 && resolve(browser.state)) return browser.back();
      const trigger = chosen == null ? siteLog : buttons[chosen];
      resetPath();
      show(undefined);
      trigger.focus?.({preventScroll:true});
    }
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
    // Enter a view at its heading. No control was activated by a refresh.
    // The first Tab moves to Back, and Escape still reaches the panel.
    function startView(){
      head.setAttribute('tabindex','-1');
      head.focus?.({preventScroll:true});
    }
    function testConsole(valid){
      journal.hidden=info.hidden=true;
      historyTools.hidden=false;
      const back=add(head,'button','All connections','back-link');
      back.onclick=()=>{if(valid())leave();};
      add(head,'h2','Test console','peer-title');
      add(head,'p','Only you and your Dot · Last 15 minutes','console-context');
      const transcript=add(historyTools,'ol','','console-stream');
      transcript.setAttribute('aria-live','polite');
      const form=add(historyTools,'form','','console-form');
      const field=add(form,'textarea');
      field.setAttribute('aria-label','Test message');
      field.rows=2;field.maxLength=500;field.placeholder='Message your Dot';
      field.autocomplete='off';field.spellcheck=false;
      const send=add(form,'button','Send');send.type='submit';send.disabled=true;
      const note=add(historyTools,'p','','console-note');
      note.setAttribute('role','status');
      let room,ready=false,busy=false,loading=false,prev='',retry=null,readID=0;
      const controls=()=>{send.disabled=!ready || busy || !field.value.trim();field.disabled=busy;};
      function render(page){
        if(!valid())return;
        if(!page?.room || (room && room!==page.room) || typeof page.subscribed!=='boolean' ||
          !Array.isArray(page.messages) || page.messages.length>20)throw Error();
        room=page.room;
        ready=page.subscribed;
        const key=JSON.stringify(page.messages);
        if(key!==prev){
          prev=key;transcript.replaceChildren();
          for(const m of page.messages){
            for(const [author,entry] of [['You',m],['Dot',m.reply]]){
              if(!entry || !validTime(entry.at) || typeof entry.text!=='string')continue;
              const li=add(transcript,'li');
              add(li,'strong',author);
              stamp(li,entry.at);
              add(li,'bdi',entry.text);
            }
          }
        }
        if(!ready)note.textContent='Ask your Dot to enable Test console events.';
        else if(!retry)note.textContent=page.messages.length&&!page.messages.at(-1).reply?'Waiting for your Dot…':'';
        controls();
      }
      function schedule(){
        clearTimeout(liveTimer);
        if(valid() && window.setTimeout)liveTimer=window.setTimeout(refresh,5000);
      }
      async function refresh(){
        if(!valid() || !foreground())return;
        if(loading || busy)return schedule();
        loading=true;
        const id=++readID;
        try{
          const page=await call('console_view');
          if(id===readID && valid())render(page);
        }catch{
          if(valid() && id===readID){
            ready=false;prev='';transcript.replaceChildren();controls();
            note.textContent='Reconnecting…';
          }
        }finally{loading=false;if(valid())schedule();}
      }
      form.onsubmit=async e=>{
        e.preventDefault();
        if(!valid() || busy || !ready || !foreground())return;
        const text=field.value.trim();
        if(!text || text.length>500)return;
        if(retry?.text!==text)retry={text,clientId:window.crypto.randomUUID()};
        busy=true;readID++;controls();note.textContent='Sending…';
        try{
          const page=await call('console_send',retry);
          if(!valid())return;
          render(page);
          retry=null;field.value='';note.textContent=page.messages.at(-1)?.reply?'':'Waiting for your Dot…';
        }catch{
          if(valid())note.textContent='Send unconfirmed. Check the log before retrying.';
        }finally{if(valid()){busy=false;controls();field.focus();schedule();}}
      };
      field.oninput=controls;
      field.onkeydown=e=>{
        if(e.key==='Enter' && !e.shiftKey && !e.isComposing){e.preventDefault();form.requestSubmit();}
      };
      window.scrollTo?.(0,0);
      startView();
      return refresh();
    }
    function show(index, section, initialMessage) {
      if (serial !== generation || document.hidden) return;
      clearTimeout(liveTimer);
      const frame = ++view;
      // Do not retain a previous tab's inline records in the shared controls.
      kinds.onchange=older.onclick=null;
      main.className='overview';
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
      activeKey = keys.get(index+':'+(index==='console'?'Console':'Details'))?.key;
      if (index === undefined) return;
      const valid = () => serial === generation && frame === view && !document.hidden;
      const panel = inPeer ? panels[index] : sitePanel;
      if (moved) panel.append(right);
      panel.hidden = false;
      if(index==='console')return testConsole(valid);
      const c = channels[index];
      let ref = c?.archive;
      const selector = c?.history?.selector;
      const messages = typeof selector === 'string' && !!selector && typeof historyBrowser === 'function';
      const permission = selector || c?.accessSelector;
      const active = section || (messages ? 'Messages' : 'Events');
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
        for(const tab of tabs){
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
              remember(index,tab,false);
              return show(index,tab);
            }
          };
        }
        if (moved) {
          window.scrollTo?.(0,0);
          startView();
        } else selected?.focus?.({preventScroll:true});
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
      live.textContent=inPeer && selector && c.status==='active'?'Live':'';
      feedTitle.hidden = inPeer;
      if(inPeer) main.className='overview terminal-open';
      let paintID=0, pending=false, cursor, failure=false, deferred=false;
      const lines=[], byRef=new Map(), payloads=new Map();
      function retainedPayload(item) {
        const d=item.detail;
        if(!d || d.kind!==item.kind || d.direction!==item.direction || d.at!==item.at ||
            typeof d.digest!=='string' || !/^[a-f0-9]{64}$/i.test(d.digest))return;
        if(d.format==='exact'){
          const body=d.packet?.body;
          if(typeof body!=='string' || body.length>60000 || typeof d.packet.sig!=='string')return;
          try{ if(JSON.parse(body)?.kind!==item.kind)return; }catch{return;}
          return {body,sig:d.packet.sig,redacted:false};
        }
        if(d.format==='redacted' && d.data && typeof d.data==='object'){
          // Never fall back to a raw envelope when only a projection was retained.
          const body=JSON.stringify(d.header?{...d.header,data:d.data}:d.data);
          return {body,redacted:true};
        }
      }
      // Wrap tokens visually, without changing a single byte of copied JSON.
      function wireBody(li,payload) {
        const fields=JSON.parse(payload.body), d=fields?.data??fields;
        const msg=fields.kind==='peer.read.ok'?(d.body??d):
          fields.kind==='read.ok'?d.untrusted?.[0]:d;
        if(typeof msg?.text==='string'){
          const lead=add(li,'div','','packet-lead');
          add(lead,'bdi',msg.text);
          if(typeof msg.attachment?.name==='string')add(lead,'bdi',msg.attachment.name,'packet-file');
        }
        const pre=add(li,'pre','','event-payload');
        pre.setAttribute('dir','ltr');
        pre.setAttribute('aria-label',payload.redacted?'Retained fields':'Raw signed packet');
        // Whitespace and punctuation are copied literally. Never parse HTML,
        // terminal escapes or links, even for verified incoming traffic.
        const tokens=payload.body.match(/"(?:[^"\\]|\\.)*"|[^"]+/g)??[];
        if(tokens.length>512 || tokens.join('')!==payload.body || !pre.ownerDocument)pre.textContent=payload.body;
        else {
          let key='';
          for (let i=0;i<tokens.length;i++) {
            const part=tokens[i];
            if(part[0]!=='"'){add(pre,'span',part,'punct');continue;}
            if(tokens[i+1]?.trimStart().startsWith(':')){
              key=part.slice(1,-1);
              const line=['from','pub','id','data','ref','body','receipt','untrusted','text','binding','attachment','commitment'].includes(key);
              const split=['to','peer','channel','iat','message','seq','digest','textHash','negotiate'].includes(key);
              add(pre,'span',part,line?'wire-key newline':split?'wire-key wrap-key':'wire-key');
            } else {
              const high=key==='text'||key==='kind';
              add(pre,'span',part,high?'wire-lit':part.length>70?'wire-long':'wire-val');
            }
          }
        }
        if(!payload.redacted){
          const proof=add(li,'div','','wire-sig');
          add(proof,'span','sig ');
          add(proof,'code',payload.sig);
        }
      }
      function validatePage(result,before){
        if(!Array.isArray(result?.items) || result.items.length>20 ||
            (result.next!==null && (!Number.isSafeInteger(result.next) || result.next<=0 ||
              (before!==undefined && result.next>=before))) ||
            !result.items.every(item=>typeof item?.ref==='string' && item.ref && item.ref.length<=128 &&
              typeof item.kind==='string' && /^[a-z][a-z.]{0,47}$/.test(item.kind) &&
              ['incoming','outgoing'].includes(item.direction) && validTime(item.at)))
          throw Error('Invalid event list');
      }
      function mergePage(result){
        for(const item of result.items){
          const payload=retainedPayload(item);
          if(payload)payloads.set(item.ref,payload);
          append({at:item.at,channel:index,kind:'protocol',loaded:true,protocol:item.ref,
            direction:item.direction,method:item.kind,label:item.kind});
        }
      }
      function append(entry) {
        if(index!==null && entry.channel!==index) return;
        if(entry.channel!==null && !channels[entry.channel])return;
        if(!entry.protocol){lines.push(entry);return;}
        // A delivery summary and the saved signed request can refer to the
        // same local packet. Keep both labels and only one disclosure.
        const prior=byRef.get(entry.protocol);
        if(prior){
          if(entry.kind==='delivery'){
            prior.label=entry.label;
            prior.kind=entry.kind;
            prior.at=Math.max(prior.at,entry.at);
          }
          if(entry.loaded)prior.loaded=true;
          if(entry.method){prior.method=entry.method;prior.direction=entry.direction;}
          return;
        }
        const line={...entry};
        lines.push(line);
        byRef.set(line.protocol,line);
      }
      for(const entry of events)append(entry);
      const available=typeof ref==='string' && !!ref;
      const matches=entry=>!kinds.value || entry.kind===kinds.value ||
        (kinds.value==='protocol' && !!entry.protocol);
      kinds.onchange=()=>{ if(valid()) paint(); };
      older.onclick=()=>{
        if(!valid() || pending || older.hidden)return;
        closeDetail();
        if(deferred)paint();
        return browse();
      };
      async function browse(){
        if(!valid() || pending)return;
        pending=true;
        failure=false;
        earlierError.hidden=true;
        older.disabled=true;
        feed.setAttribute('aria-busy','true');
        if(cursor===undefined)paint();
        try{
          // Read one bounded page for this archive. Never prefetch from
          // the overview, Site activity or Messages, or call per packet.
          // Recent activity may already cover the first two 20-item pages.
          // A deliberate request for older lines can skip that overlap.
          const start=lines.length+payloads.size;
          for(let page=0;page<3;page++){
            const before=cursor;
            const result=await call('protocol_page',{archive:ref,inline:true,...(before?{before}:{})});
            if(!valid())return;
            validatePage(result,before);
            mergePage(result);
            cursor=result.next;
            if(!before || !cursor || lines.length+payloads.size>start || !result.items.length)break;
          }
        }catch{failure=true;}
        finally{
          pending=false;
          if(valid()){
            // A line can open before metadata arrives. Do not tear down that
            // disclosure or issue a second detail request when merging.
            if(openDetail){
              deferred=true;
              pageControls();
            } else paint();
          }
        }
      }
      function pageControls(){
        const canPage=available && (!kinds.value || kinds.value==='protocol' ||
          (kinds.value==='delivery' && payloads.size>0 && lines.some(e=>e.kind==='delivery' && e.protocol && !e.loaded)));
        feed.setAttribute('aria-busy',String(pending));
        older.hidden=!canPage || (!failure && !cursor);
        older.disabled=pending;
        older.textContent=failure?'Retry':'Older events';
        earlierError.hidden=!failure || !canPage;
      }
      function paint(){
        const revision=++paintID;
        deferred=false;
        closeDetail();
        feed.replaceChildren();
        pageControls();
        let count=0, lastDay;
        for(const entry of lines.sort((a,b)=>b.at-a.at)){
          if(!matches(entry))continue;
          const channel=channels[entry.channel];
          const inspectable=typeof entry.protocol==='string' && !!entry.protocol;
          const payload=payloads.get(entry.protocol);
          // More than a page of recent packet references can exist. Keep
          // the as-yet unloaded part behind Older events rather than
          // presenting packet-less duplicates ahead of the next page.
          if(inspectable && cursor && payloads.size && !payload && !failure && !entry.loaded)continue;
          const date=new Date(entry.at);
          const day=date.toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric'});
          if(lastDay!==day){
            add(feed,'li',day,'event-day');
            lastDay=day;
          }
          const li=add(feed,'li','','event-line');
          if(li.dataset && inspectable)li.dataset.ref=entry.protocol;
          const row=add(li,inspectable?'button':'div','','event-row');
          const time=add(row,'time',[date.getHours(),date.getMinutes(),date.getSeconds()]
            .map(n=>String(n).padStart(2,'0')).join(':'));
          time.dateTime=iso(entry.at);
          time.title=when(entry.at);
          const dir=entry.direction==='incoming'?'IN':entry.direction==='outgoing'?'OUT':'';
          const direction=add(row,'span',dir || (inspectable?'↔':'·'),'event-dir');
          direction.title=dir==='IN'?'Received':dir==='OUT'?'Sent':inspectable?'Protocol':'Summary only';
          const desc=add(row,'span','','event-caption');
          const label=entry.method||entry.label;
          add(desc,'bdi',label);
          if(entry.kind==='delivery' && entry.method)add(desc,'bdi',entry.label,'event-context');
          if(!inPeer)add(desc,'bdi',channel ? topic(channel,entry.channel) : 'Your Site','event-context');
          count++;
          if(!inspectable){
            add(row,'span','Summary','event-note');
            continue;
          }
          if(payload){
            if(payload.redacted)add(li,'span','Fields only','event-redacted');
            wireBody(li,payload);
          }
          const button=row;
          button.type='button';
          const panel=add(li,'div','','wire');
          panel.hidden=true;
          panel.setAttribute('aria-live','off');
          panel.id='wire-'+count;
          const description=[entry.label,entry.method!==entry.label?entry.method:null,dir,time.title].filter(Boolean).join(' · ');
          button.setAttribute('aria-expanded','false');
          button.setAttribute('aria-controls',panel.id);
          button.setAttribute('aria-label','View protocol · '+description);
          button.onclick=async()=>{
            if(!valid() || revision!==paintID)return;
            const collapse=openDetail?.button===button;
            closeDetail();
            if(collapse){if(deferred)paint();return;}
            const request={button,panel,description};
            openDetail=request;
            button.setAttribute('aria-label','Hide protocol · '+description);
            button.setAttribute('aria-expanded','true');
            panel.hidden=false;
            panel.setAttribute('aria-busy','true');
            const current=()=>openDetail===request && valid() && revision===paintID;
            try{
              const detail=await call('protocol_detail',{ref:entry.protocol});
              if(!current())return;
              panel.setAttribute('aria-busy','false');
              renderDetail(panel,detail,true,!!payload);
              const id=detail.saved?.message;
              if(channel?.history?.selector && typeof historyBrowser==='function' &&
                  typeof id==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)){
                const jump=add(panel,'button','View saved message','secondary archive');
                jump.onclick=()=>{
                  if(!current())return;
                  enter(entry.channel,id);
                  historyTools.scrollIntoView?.({block:'start'});
                };
              }
            }catch{
              if(!current())return;
              // Erasure or access loss can invalidate a previously listed record.
              if(payload){
                payloads.delete(entry.protocol);
                li.querySelector?.('.event-payload')?.remove();
                for(const cls of ['.event-redacted','.wire-sig','.packet-lead'])li.querySelector?.(cls)?.remove();
              }
              panel.setAttribute('aria-busy','false');
              panel.replaceChildren();
              add(panel,'p','This packet is unavailable.','hint');
            }
          };
        }
        if(!count && !pending && (!failure || earlierError.hidden))add(feed,'li','No events in this view.','empty');
      }
      // Only a focused, authenticated owner looking at this connection
      // refreshes the view. No background wake, peer request or task write.
      const pick=(xs,id)=>xs.filter(e=>e.channel===id).map(e=>({...e,channel:index}));
      const stampOf=(channel,recent)=>JSON.stringify([channel.archive,channel.history?.generation,channel.status,recent]);
      let seen=stampOf(c??{},pick(events,index));
      let syncing=false;
      function updateLive(delay=5000){
        if(!inPeer || !selector || !valid() || !window.setTimeout)return;
        clearTimeout(liveTimer);
        liveTimer=window.setTimeout(async()=>{
          if(!valid() || !foreground())return;
          if(pending || syncing)return updateLive();
          syncing=true;
          let wait=5000;
          try{
            const fresh=await call('activity');
            if(!valid())return;
            const n=fresh.channels.findIndex(row=>row.history?.selector===selector);
            const target=fresh.channels[n];
            if(!target || !validTime(fresh.asOf) || Math.abs(fresh.asOf-Date.now())>300000 ||
              target.status!==c.status || target.origin!==c.origin || (ref && ref!==target.archive)){
              forget();return;
            }
            const recent=pick(fresh.events,n);
            const next=stampOf(target,recent);
            if(next!==seen && !pending){
              const erased=c.history?.generation!==target.history?.generation;
              const anchor=window.scrollY>journal.offsetTop ? Array.from(feed.children).find(el=>el.dataset?.ref && el.getBoundingClientRect().top>=0) : null;
              const y=anchor?.getBoundingClientRect().top;
              // Reconcile using the opaque owner selector, never the index of
              // another connection if the list was reordered in another tab.
              const previous=erased?[]:lines.filter(e=>e.loaded);
              const retained=erased?null:cursor;
              if(erased){payloads.clear();feed.replaceChildren();closeDetail();}
              ref=target.archive;
              const page=ref?await call('protocol_page',{archive:ref,inline:true}):null;
              if(!valid() || pending)return;
              if(page)validatePage(page);
              const overlaps=page?.items.some(item=>payloads.has(item.ref));
              const maintain=overlaps && previous.length>20 && page.next!==null;
              events=[...events.filter(e=>e.channel!==index),...recent];
              c.archive=ref;
              c.history=target.history;
              lines.length=0;
              byRef.clear();
              if(!maintain)payloads.clear();
              else for(const entry of previous)append({...entry,kind:'protocol',label:entry.method});
              for(const e of recent)append(e);
              if(page)mergePage(page);
              cursor=maintain?retained:page?.next;
              seen=next;
              failure=false;
              paint();
              if(anchor){
                const match=Array.from(feed.children).find(el=>el.dataset?.ref===anchor.dataset.ref);
                if(match)window.scrollBy?.(0,match.getBoundingClientRect().top-y);
              }
            }
            live.textContent='Live';
          }catch{
            if(!valid())return;
            // Never leave stale data presented as a live/private session.
            closeDetail();feed.replaceChildren();payloads.clear();lines.length=0;byRef.clear();
            cursor=null;seen='';paintID++;older.hidden=true;
            live.textContent='Reconnecting';wait=15000;
          }finally{
            syncing=false;
            if(valid())updateLive(wait);
          }
        },delay);
      }
      older.hidden=earlierError.hidden=true;
      if(inPeer && c.status==='active')updateLive();
      if(available)return browse();
      paint();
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
      const signal=add(row,'span',names[state],'signal ' + state);
      signal.title=names[state];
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
    const testLink=buttons.console=add(left,'button','Test console','console-link');
    panels.console=add(list,'div','','connection-panel');
    bind(testLink,panels.console,'console','local-test');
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
    if (index >= 0) return enter(index);
    const target = resolve(browser?.state);
    if (target) {
      // A direct URL has no in-app predecessor. Seed exactly one list entry
      // before the detail so Back works even when arriving from another site.
      if (browser.state==null) {
        resetPath();
        remember(target.index,target.tab,true);
      } else if (hosted && here.hash==='#connection') {
        remember(target.index,target.tab,false);
      }
      show(target.index,target.tab);
    } else {
      resetPath();
      show(undefined);
      const prior=focusKey && Array.from(routes.values()).find(route=>route.key===focusKey);
      if(prior)buttons[prior.index]?.focus?.({preventScroll:true});
    }
  }
  const foreground = () => !document.hidden && (!document.hasFocus || document.hasFocus());
  // Recheck access and rebuild routes against a fresh snapshot before Back or
  // Forward can expose a view. A stale key can never select a row by position.
  window.addEventListener('popstate', () => { if(foreground())return load(undefined,activeKey); });
  async function load(restore,focusKey) {
    forget(true);
    if (!foreground()) return;
    const serial = generation, started = Date.now();
    status.textContent = '';
    try {
      const data = await call('activity');
      if (serial !== generation || !foreground()) return;
      const {asOf,channels,events} = data;
      if (!Number.isSafeInteger(asOf) || !Array.isArray(channels) || !Array.isArray(events) ||
          Math.abs(Date.now() - asOf) > 300000) throw Error('old snapshot');
      const nav=await navigation(data);
      if (serial !== generation || !foreground()) return;
      const end = Math.min(asOf + 300000, ...channels.filter(c => c.scope && c.expiresAt).map(c => c.expiresAt));
      const ttl = Math.min(end - Date.now(), end - asOf - Math.max(0,Date.now()-started));
      if (ttl <= 0) throw Error('stale');
      draw(data,restore,nav);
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
.overview .channel,.blank{padding:.93rem 0}
.overview .channel{text-align:left;background:transparent;color:#171717;width:100%;display:grid;grid-template-columns:minmax(0,1fr) 1.4rem;gap:.14rem .65rem;align-items:center;border:none;border-radius:0;font-weight:400}
.overview .channel:not(:disabled):hover{background:#fafafa}
.overview .channel:not(:disabled):hover:after{border-color:#191919}
.overview .channel:after{content:"";display:block;grid-column:2;grid-row:1/3;justify-self:center;width:.45rem;height:.45rem;border:solid #999;border-width:0 1.5px 1.5px 0;transform:rotate(-45deg)}

.connection-panel,.timeline{min-width:0;overflow-wrap:anywhere}
.timeline{padding:.35rem 0 1.4rem}
.row,.summary,.peer-report,.feed-head{display:flex;justify-content:space-between;align-items:center;gap:.5rem}
.row{align-items:baseline;flex-wrap:wrap;gap:.25rem .7rem;grid-column:1}
.topic{font-size:1.05rem;line-height:1.4;letter-spacing:-.022em;font-weight:640;min-width:0;flex:1 1 9rem}
.signal,.peer-version{font-size:.78rem;color:#555}
.signal{font-weight:550;display:inline-flex;align-items:center;gap:.36rem}.signal:before{content:"";width:.38rem;height:.38rem;border-radius:50%;border:1px solid currentColor}.signal.active:before{background:currentColor}
.signal.active,.signal.revoked,.stopped{color:#171717;font-weight:600}
.channel .signal.active{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.channel .peer-version{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.peer-version{font-variant-numeric:tabular-nums}
.transport{display:flex;align-items:center;flex-wrap:wrap;gap:.2rem .55rem;font-size:.85rem;color:#4b4b4b}
.mode{font-weight:600;color:#333}
.origin,.grant{display:block;font-size:.875rem;color:#555}
.origin{font-size:.84rem;letter-spacing:-.01em;direction:ltr;grid-column:1;overflow-wrap:anywhere}
.summary,.peer-report{flex-wrap:wrap;color:#4b4b4b;font-size:.85rem;gap:.15rem .45rem}
.peer-report time{white-space:nowrap}
time{font-variant-numeric:tabular-nums}
.connection-facts{margin:0;border:0;padding:0}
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
.peer-head:focus{outline:none}
.overview .peer-nav button{justify-content:center;padding:.55rem 0}
.overview .peer-nav button[aria-current=page]{color:#111;font-weight:680}
.overview .peer-nav button:hover,.overview .back-link:hover{background:transparent;color:#111}
.overview .back-link:focus-visible,.overview .peer-nav button:focus-visible{outline:none;text-decoration:underline;text-underline-offset:.28em;text-decoration-thickness:2px}
.overview .channel:focus-visible{outline:1.5px solid #555;border-radius:3px;outline-offset:2px}
@media(forced-colors:active){.overview .peer-head button:focus-visible{outline:2px solid Highlight}}
@media(max-width:34rem){
 .peer-nav{justify-content:space-between;gap:.4rem;margin-top:.85rem}
 .overview .peer-nav button{font-size:clamp(.785rem,3.65vw,.91rem)}
}
.overview .filter-events{font-size:.94rem;font-weight:550;width:auto;min-height:2.75rem;margin:0;padding:.45rem .15rem;border:0;border-radius:.3rem}
.event-journal{min-width:0}
.events{--dim:#acadb0;--line:#303134;margin:.25rem 0 .5rem;padding:.3rem 0 .45rem;background:#18191b;color:#f1f1f2;border-radius:.75rem;gap:0;font:400 .82rem/1.55 ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;letter-spacing:-.015em}
.events:empty{display:none}
.events li{min-width:0;overflow-wrap:anywhere}
.events .empty,.event-day{padding:.72rem 1rem;color:var(--dim);font-size:.8rem}
.event-day{font-weight:500;letter-spacing:.01em;border-bottom:1px solid var(--line)}
.event-day:not(:first-child){margin-top:.6rem;border-top:1px solid var(--line)}
.events .event-row{display:grid;width:100%;align-items:baseline;grid-template-columns:8ch 3ch minmax(0,1fr) auto;gap:1.35ch;min-height:2.75rem;line-height:1.5;align-content:center;padding:.64rem 1rem;border:0;border-radius:0;background:none;color:inherit;font:inherit;direction:ltr;text-align:left}
.events .event-row time{color:var(--dim)}
.event-dir{font-weight:600;color:#dbdcde;font-size:.8rem}
.event-caption{min-width:0}
.event-caption bdi{display:block}
.event-line+.event-line{border-top:1px solid #242527}
.event-note,.event-context{font-size:.74rem;color:var(--dim)}
.events button.event-row:not(:disabled):hover,.events button.event-row[aria-expanded=true]{background:#292a2c}
.events button.event-row:after{content:"";align-self:center;width:.4rem;height:.4rem;border-right:1px solid #bcbec0;border-bottom:1px solid #bcbec0;transform:rotate(-45deg)}
.events button.event-row[aria-expanded=true]:after{transform:rotate(45deg)}
.events :focus-visible{outline:1.5px solid #ddd;outline-offset:-3px}
.overview .archive{margin:.65rem 0;font-size:.9rem;min-height:2.75rem;padding:.45rem .85rem}
.overview .event-journal>.archive{display:block;margin:0 auto;font-weight:500;border:0}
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
.wire{padding:.65rem}
}

.events .wire{background:#212224;margin:0;border:0;border-radius:0;padding:.9rem 1rem 1.1rem;color:#f0f0f0;min-width:0}
.events .wire small,.events .wire summary,.events .wire .hint,.events .wire-warning,.events .wire .wire-file{color:#c1c2c4;font:inherit;font-size:.78rem}
.events .wire>small:first-child{margin:0}
.events .wire pre{font:inherit;font-size:.79rem;padding:0;margin:.32rem 0 .9rem;overflow:visible;max-height:none;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;unicode-bidi:isolate-override;border:0;background:none;color:#fff;border-radius:0}
.events .wire details{border-color:#3a3b3d;margin:.4rem 0;padding:0}
.events .wire summary{line-height:2.75rem}
.events .wire .wire-message{color:#fff;padding:.55rem .8rem;border-left:2px solid #848587;background:transparent;border-radius:0}
.events .wire .archive{color:#fff;background:transparent;border-color:#57585a;margin-bottom:0;font:inherit}
@media(max-width:34rem){
.events .event-row{font-size:.77rem;padding:.68rem .75rem;gap:1ch}
.events .event-dir{font-size:inherit}
.events .wire,.events .event-day{padding-inline:.75rem}
.events .event-note{font-size:.7rem}
}

/* Keep the navigation aligned with the other tabs. The log itself occupies
   the full layout width, including on desktops with visible scrollbars. */
/* Paint the page canvas too, including the margins and overscroll area.
   The selected tab is the only source of theme state. */
:root:has(main.terminal-open),body:has(main.terminal-open),main.overview.terminal-open{
  --terminal-bg:#131416;background:var(--terminal-bg);color:#f1f1f2;color-scheme:dark
}
main.overview.terminal-open{max-width:none;margin-bottom:0;padding-inline:0;padding-bottom:0}
.terminal-open .peer-head{margin-inline:max(1rem,calc((100% - 39.5rem)/2))}
.overview.terminal-open .peer-title{color:#f1f1f2}
.terminal-open .peer-domain,.overview.terminal-open .back-link,.overview.terminal-open .peer-nav button{color:#b2b6bc}
.terminal-open .peer-nav{border-color:#323336}
.overview.terminal-open .peer-nav button[aria-current=page]{color:#fff}
.overview.terminal-open .peer-nav button:hover,.overview.terminal-open .back-link:hover{color:#fff;background:transparent}
.overview.terminal-open .peer-head button:focus-visible{text-decoration-color:#e7e8e9}
.terminal-open .timeline{padding:0}
.terminal-open .event-journal{position:relative;color:#e7e8e9;min-height:calc(100svh - 12rem)}
.terminal-open .event-journal>.filter-events{margin-top:.2rem;margin-left:.4rem;background:var(--terminal-bg);color:#e4e5e6;font:500 .81rem/1.4 ui-monospace,monospace}
.terminal-open .events{margin:0;padding-top:0;border-radius:0;background:var(--terminal-bg)}
.terminal-open .events .event-day{padding-block:.48rem;color:#9fa0a4}
.terminal-open .event-journal>.archive,.terminal-open .event-journal>.hint{color:#e4e5e6;text-align:center;background:none;border:0;font:inherit;margin-block:0;padding-block:.9rem}
.terminal-open .event-journal>.archive:hover{background:#27282b}
.event-payload,.event-redacted{display:block;margin:0;padding:0 1rem .85rem;min-width:0;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;user-select:text;unicode-bidi:isolate-override;color:#c7c9cc;font:inherit;line-height:1.55}
.event-redacted{padding-bottom:.26rem;color:#aeafb4;font-size:.75rem}
.terminal-open .events .event-row{font-weight:600}
.terminal-open .events .event-row time{font-weight:400}
.terminal-open .events .event-line+.event-line{border-color:#323336}
@media(max-width:34rem){
  .event-payload,.event-redacted{padding-inline:.75rem;font-size:.78rem}
}

.terminal-open .events{font:400 .81rem/1.56 ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace}
.terminal-open .events .event-row{padding-block:.52rem .28rem;min-height:2.2rem}
.terminal-open .events .event-day{font-size:.73rem;padding-top:.5rem}
.terminal-open .events .event-line{padding-bottom:.38rem}
.terminal-open .events .event-caption bdi:first-child{color:#fff}
.terminal-open .events .event-dir{color:#bfc2ca}
.terminal-open .events button.event-row:after{opacity:.46}
.terminal-open .event-journal>.stream-status{position:absolute;right:1rem;top:.75rem;color:#b2b6bc;font:400 .75rem/1.6 ui-monospace,monospace}
.stream-status:not(:empty):before{content:"";display:inline-block;vertical-align:.11em;width:.4rem;height:.4rem;border-radius:50%;background:currentColor;margin-right:.45rem}
.event-payload,.wire-sig,.packet-lead,.event-redacted{padding-inline:1rem}
.event-payload{padding-block:.18rem .35rem;font-size:.785rem;line-height:1.55}
.wire-sig{font-size:.75rem;line-height:1.6;color:#9da1aa;word-break:break-all;padding-bottom:.44rem;user-select:text}
.wire-sig code{display:inline;font:inherit;background:none;padding:0;margin:0;color:inherit}
.events .wire-key,.events .wire-long{color:#a3a6af}
.events .punct{color:#848891}
.events .wire-val{color:#d7d9df}
.events .wire-lit{color:#fff;font-weight:630}
.events .newline:before{content:"";display:block}
.events .wire-key{white-space:nowrap}
@media(max-width:42rem){.events .wrap-key:before{content:"";display:block}}
.packet-lead{padding-block:.15rem .6rem;color:white;white-space:pre-wrap;font-size:.95rem;line-height:1.52}
.packet-lead:before{content:"› ";color:#a8adb6}
.packet-file{display:block;color:#c4c7cf;font-size:.8rem}
.event-redacted{font-size:.72rem;padding-block:.18rem}
@media(max-width:34rem){
  .event-payload,.wire-sig,.packet-lead,.event-redacted{padding-inline:.75rem}
  .event-payload{font-size:.75rem}
}
.overview .console-link{background:none;border:0;border-radius:0;padding:1rem 0;display:flex;align-items:center;text-align:left;justify-content:start;width:100%;gap:.75rem;color:#333;font-size:.94rem}
.console-link:before{content:">_";font:600 .88rem/1.2 ui-monospace,monospace}
.overview .console-link:hover{background:none;color:#000}
.console-context,.console-note{font-size:.85rem;color:#666;margin:.3rem 0 1.1rem}
.console-stream{display:flex;flex-direction:column;gap:1.1rem;margin:1rem 0;padding:0;list-style:none}
.console-stream li{border:0;padding:0;display:flex;gap:.5rem;align-items:baseline;flex-wrap:wrap;font-size:.87rem}
.console-stream time{font-size:.78rem;color:#767676}
.console-stream bdi{flex-basis:100%;white-space:pre-wrap;overflow-wrap:anywhere;font-size:1rem;line-height:1.55}
.console-form{display:flex;align-items:end;gap:.5rem;padding:.63rem .63rem .63rem 1rem;border-radius:1.3rem;background:#f5f5f5}
.console-form:focus-within{box-shadow:0 0 0 1.5px #888}
.console-form textarea:focus-visible{outline:0}
.console-form textarea{font:inherit;line-height:1.5;resize:none;flex:1;min-width:0;border:0;background:transparent;padding:.28rem 0;color:#171717}
.console-form button{background:#181818;color:#fff;padding:.65rem 1.1rem;font-size:.9rem;border:0;border-radius:2rem}
.console-form button:disabled{opacity:.4}
`;
