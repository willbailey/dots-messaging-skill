// This function is serialized into the Site client. Do not close over any
// server state. The overview alone never fetches private conversation text.
export function historyPanel({parent,selector,call,add,when,refresh,valid,openPacket,attachmentControl,initialMessage,peerLabel,onOpen}) {
  if (typeof selector!=='string' || !selector) return;
  const root=add(parent,'div','','hist-panel');
  const toggle=onOpen?document.createElement('button'):add(root,'button','View history','secondary hist-toggle');
  const content=add(root,'div','','hist-content');
  const live=add(root,'p','','hint hist-live');
  live.setAttribute('role','status');
  toggle.setAttribute('aria-expanded','false');
  content.hidden=true;
  let epoch=0, disposed=false, writing=false;
  const cleanups=[];
  // Keep large, authenticated image reads bounded across the whole view,
  // including while a previous page is being replaced by search results.
  const pendingImages=[];
  let reading=0;
  function drainImages() {
    while (reading<2 && pendingImages.length) {
      const {key,load}=pendingImages.shift();
      if (!current(key)) continue;
      reading++;
      load().finally(()=>{ reading--; drainImages(); });
    }
  }
  const isId=value=>typeof value==='string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
  function resetContent() {
    pendingImages.length=0;
    content.replaceChildren();
    for (const release of cleanups.splice(0)) {
      try { release(); } catch { /* Continue clearing every private object URL. */ }
    }
  }
  const ready=()=>!disposed && !writing && valid();
  const current=key=>key===epoch && ready();
  const number=n=>Number.isSafeInteger(n) && n>=0;
  const qty=(n,name)=>n.toLocaleString()+' '+name+(n===1?'':'s');
  function move(el) {
    el.focus?.({preventScroll:true});
    el.scrollIntoView?.({block:'nearest'});
  }
  function close(note='') {
    epoch++;
    toggle.disabled=false;
    toggle.textContent='View history';
    toggle.setAttribute('aria-expanded','false');
    resetContent();
    content.hidden=true;
    live.className='hint hist-live';
    live.textContent=note;
  }
  function action(target,label,handler,style='secondary') {
    const el=add(target,'button',label,style);
    el.type='button';
    const key=epoch;
    el.onclick=()=>{ if (current(key) && !el.disabled) return handler(el); };
    return el;
  }
  function stamp(el,record) {
    add(el,'strong',record.direction==='incoming'?'Received':'Sent');
    const time=add(el,'time',when(record.at));
    time.dateTime=new Date(record.at).toISOString();
  }
  function checkPage(page,before,field) {
    if (!Array.isArray(page?.items) || page.items.length>20 ||
        (page.next!==null && (!number(page.next) || !page.next || (before && page.next>=before))) ||
        !page.items.every(r=>r && typeof r[field]==='string' && r[field] &&
          ['incoming','outgoing'].includes(r.direction) && number(r.at) && r.at<=8640000000000000))
      throw Error('Invalid history response');
  }
  async function browse(query='',cursors=[],target=null) {
    if (!ready()) return;
    const navigating=!content.hidden;
    const key=++epoch;
    const before=cursors.at(-1);
    toggle.textContent='Hide history';
    toggle.setAttribute('aria-expanded','true');
    live.className='hint hist-live visually-hidden';
    live.textContent=query?'Searching saved messages…':'Loading saved messages…';
    resetContent();
    content.hidden=false;
    try {
      if(target!==null && !isId(target)) throw Error('Invalid target');
      const page=await call('conversation_history',target?{selector,message:target}:
        {selector,limit:20,...(before?{before}:{}),...(query?{query}:{})});
      if (!current(key)) return;
      checkPage(page,before,'message');
      if (!number(page.count) || page.items.some(m=>typeof m.text!=='string' || !isId(m.message)) ||
          (target && (page.items.length>1 || page.items.some(m=>m.message!==target))))
        throw Error('Invalid message');
      live.textContent='';
      live.className='hint hist-live';
      const head=add(content,'div','','hist-bar');
      const title=add(head,'h3',target?'Saved message':'Saved messages');
      title.setAttribute('tabindex','-1');
      if(onOpen && !target) title.className='visually-hidden';
      add(head,'span',page.count.toLocaleString()+' total'+(page.enabled?'':' · Saving paused'),'hint');
      if(onOpen && !target && page.enabled) head.className='visually-hidden';
      if (target) action(content,'Back to conversation',()=>browse());
      const search=add(content,'div','','hist-search');
      search.hidden=!!target;
      const input=add(search,'input');
      input.type='search';
      input.value=query;
      input.maxLength=120;
      input.autocomplete='off';
      input.spellcheck=false;
      input.placeholder='Search messages and files';
      input.setAttribute('aria-label','Search saved messages and file names');
      const submit=()=>browse(input.value.trim());
      action(search,'Search',submit,'hist-submit');
      input.onkeydown=e=>{
        if (e.key==='Enter' && !e.isComposing && current(key)) {e.preventDefault(); return submit();}
      };
      if (query) {
        const scope=add(content,'div','','hist-bar');
        const desc=add(scope,'span','Matches for ','hint');
        add(desc,'bdi',query);
        action(scope,'Reset search',()=>browse());
      }
      const count=page.items.length;
      const nav=add(content,'div','','hist-actions hist-nav');
      const feed=add(content,'ol','','hist-feed');
      feed.setAttribute('aria-label',query?'Matching messages in this page':'Saved messages, oldest to newest');
      let active=null;
      function collapse() {
        if (!active) return;
        active.button.setAttribute('aria-expanded','false');
        active.button.textContent=active.label;
        active.panel.replaceChildren();
        active.panel.hidden=true;
        active=null;
      }
      function focusPanel(button,panel,label) {
        const closing=active?.button===button;
        collapse();
        if (closing) return;
        const context={button,panel,label:button.textContent};
        active=context;
        button.setAttribute('aria-expanded','true');
        button.textContent=label;
        panel.hidden=false;
        return ()=>active===context && current(key);
      }
      async function purge(button,panel,message) {
        if (!isId(message)) return;
        const still=focusPanel(button,panel,'Cancel');
        if (!still) return;
        panel.className='hist-purge';
        panel.setAttribute('role','group');
        const title='Delete this saved message?';
        panel.setAttribute('aria-label',title);
        add(panel,'p','Checking what would be deleted…');
        const args={selector,message};
        try {
          const plan=await call('history_purge',args);
          if (!still()) return;
          if (typeof plan?.revision!=='string' || !plan.revision ||
              !number(plan.packets) || plan.count!==1) throw Error('Unavailable');
          panel.replaceChildren();
          add(panel,'strong',title);
          add(panel,'p','This permanently removes 1 message and '+qty(plan.packets,'protocol record')+
            ' from your Site. Separately saved files and the other Site’s copies stay intact.');
          const buttons=add(panel,'div','','hist-actions');
          const cancel=action(buttons,'Keep',()=>{if (still()) {collapse();move(button);}});
          action(buttons,'Delete message',async()=>{
            if (!still()) return;
            // Invalidate this entire view before sending the irreversible
            // request. Ignore detached controls and never retry on error.
            writing=true;
            toggle.disabled=true;
            resetContent();
            live.textContent='Deleting…';
            try {
              const result=await call('delete_history',{...args,revision:plan.revision,confirm:true});
              if (result?.deleted!==true) throw Error('Unconfirmed');
            } catch {
              writing=false;
              if (current(key)) close('Deletion unconfirmed. Refresh and check the saved history before trying again.');
              return;
            }
            writing=false;
            if (!current(key)) return;
            close('Saved message deleted.');
            await refresh();
          },'danger hist-erase');
          move(cancel);
        } catch {
          if (still()) close('Couldn’t verify the deletion. Refresh before trying again.');
        }
      }
      let day='', openMenu;
      for (const item of [...page.items].reverse()) {
        const date=new Date(item.at), today=date.toDateString();
        if(today!==day){
          day=today;
          add(feed,'li',date.toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric',year:'numeric'}),'hist-day');
        }
        const sent=item.direction==='outgoing';
        const li=add(feed,'li','','hist-entry '+(sent?'hist-out':'hist-in'));
        const bubble=add(li,'div','','hist-bubble');
        const from=add(bubble,'div','','hist-line');
        add(from,'bdi',sent?'Your Dot':peerLabel||'Other Dot','hist-who');
        add(from,'span',sent?'Sent':'Received','visually-hidden');
        const time=add(from,'time',date.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'}));
        time.dateTime=date.toISOString();
        time.title=when(item.at);
        time.setAttribute('aria-label',time.title);
        add(bubble,'bdi',item.text,'hist-body');
        if (number(item.agentReadAt) && item.agentReadAt>0 && item.agentReadAt<=8640000000000000) {
          const read=add(bubble,'div','','hist-line hist-read');
          add(read,'span',sent?'Read by peer Dot':'Receipt sent');
          const at=new Date(item.agentReadAt);
          const label=at.toDateString()===today ? at.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})
            : at.toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
          const receipt=add(read,'time',label);
          receipt.dateTime=at.toISOString();
          receipt.title=when(item.agentReadAt);
          receipt.setAttribute('aria-label',receipt.title);
        }
        const file=item.attachment;
        const hasFile=typeof file?.name==='string' && number(file.size);
        if (hasFile) {
          const slot=add(bubble,'div','','hist-attachment');
          const label=add(slot,'div','','hist-file');
          add(label,'bdi',file.name);
          const size=file.size>=1e6?(file.size/1e6).toLocaleString(undefined,{maximumFractionDigits:1})+' MB':
            file.size>=1000?Math.round(file.size/1000).toLocaleString()+' KB':file.size.toLocaleString()+' bytes';
          add(label,'span',' · '+size).title=file.size.toLocaleString()+' bytes';
          if(typeof attachmentControl==='function') {
            const release=attachmentControl({parent:slot,item,selector,call,add,valid:()=>current(key),
              schedule:load=>{pendingImages.push({key,load}); drainImages();}});
            if (typeof release==='function') cleanups.push(release);
          }
        }
        const buttons=add(li,'div','','hist-actions');
        if (onOpen) {
          li.className+=' message-row';
          buttons.hidden=true;
          const more=action(li,'•••',button=>{
            if (openMenu && openMenu!==button) openMenu.onclick();
            if (!buttons.hidden) collapse();
            buttons.hidden=!buttons.hidden;
            button.setAttribute('aria-expanded',String(!buttons.hidden));
            openMenu=buttons.hidden?null:button;
            if (!buttons.hidden) buttons.querySelector?.('button')?.focus?.({preventScroll:true});
          },'message-more');
          more.setAttribute('aria-label','Message actions');
          more.onkeydown=e=>{
            if (e.key==='Escape' && !buttons.hidden) { e.preventDefault(); more.onclick(); }
          };
          more.setAttribute('aria-expanded','false');
        }
        const panel=add(li,'div');
        panel.hidden=true;
        const inspect=action(buttons,'Inspect',async button=>{
          const still=focusPanel(button,panel,'Close details');
          if (!still) return;
          panel.className='hist-details';
          panel.setAttribute('role','group');
          panel.setAttribute('aria-label','Message details');
          add(panel,'p',when(item.at),'hint');
          add(panel,'small','Message ID');
          add(panel,'code',item.message);
          if (hasFile && typeof file.sha256==='string') {
            add(panel,'small','File SHA-256');
            add(panel,'code',file.sha256);
          }
          add(panel,'small','Related protocol records');
          const records=add(panel,'div');
          let packetView;
          async function packets(before) {
            if (!still()) return;
            const pending={};
            packetView=pending;
            const validPage=()=>still() && packetView===pending;
            records.replaceChildren();
            add(records,'p','Checking saved records…','hint');
            try {
              const result=await call('message_protocol',{selector,message:item.message,...(before?{before}:{})});
              if (!validPage()) return;
              checkPage(result,before,'ref');
              records.replaceChildren();
              if (!result.items.length) add(records,'p','No saved packet for this message.','hint');
              let selected;
              for (const p of result.items) {
                if (typeof p.kind!=='string') throw Error('Invalid protocol record');
                const btn=action(records,p.kind,async el=>{
                  if (!validPage()) return;
                  const previous=selected;
                  if (previous) {
                    previous.button.setAttribute('aria-expanded','false');
                    previous.box.replaceChildren();
                    previous.box.hidden=true;
                    selected=null;
                    if (previous.button===el) return;
                  }
                  const entry={button:el,box};
                  selected=entry;
                  el.setAttribute('aria-expanded','true');
                  box.hidden=false;
                  box.hidden=true;
                  try {
                    const record=await call('protocol_detail',{ref:p.ref});
                    if (validPage() && selected===entry) { box.hidden=false; openPacket(box,record); }
                  } catch {
                    if (validPage() && selected===entry) close('Packet unavailable. Refresh to check access and saved records.');
                  }
                },'secondary hist-packet');
                btn.setAttribute('aria-expanded','false');
                stamp(add(btn,'span','','hist-line'),p);
                const box=add(records,'div','','wire');
                box.hidden=true;
              }
              if (result.next!==null) action(records,'Older packets',()=>{if(validPage())return packets(result.next);});
            } catch {
              if (validPage()) {
                records.replaceChildren();
                add(records,'p','Packet list unavailable. Refresh to check access.','hint');
              }
            }
          }
          return packets();
        });
        const erase=action(buttons,'Delete',btn=>purge(btn,panel,item.message),'danger');
        for (const btn of [inspect,erase]) btn.setAttribute('aria-expanded','false');
      }
      if (!count) {
        const label=target?'This message is no longer saved.':page.next?'No matches in this section. Continue to older messages.':
          query?(before?'No more matches.':'No matching messages.'):'No messages saved here yet.';
        add(feed,'li',label,'hist-empty');
      }
      if (before) action(add(content,'div','','hist-actions'),'Newer',()=>browse(query,cursors.slice(0,-1)));
      if (!target && page.next!==null) action(nav,'Older messages',()=>browse(query,[...cursors,page.next]));
      // Keep the connection header in view on entry. After a page replacement,
      // anchor to the search bar, never to the full (potentially tall) list.
      if (!onOpen || target) move(title);
      else if (navigating) {
        title.focus?.({preventScroll:true});
        search.scrollIntoView?.({block:'nearest'});
      }
    } catch {
      if (current(key)) close('Saved messages unavailable. Refresh to check access.');
    }
  }
  toggle.onclick=()=>{if (ready()) return content.hidden?browse():close();};
  if (onOpen) onOpen(browse('',[],initialMessage??null));
  else if (initialMessage!==undefined && initialMessage!==null) browse('',[],initialMessage);
  return ()=>{
    disposed=true;
    close();
    toggle.onclick=null;
    root.replaceChildren();
  };
}

export const logStyles=`
.hist-panel{min-width:0;overflow-wrap:anywhere;margin:.55rem 0}
.overview .hist-panel button{min-height:2.75rem;font-size:.9rem;padding:.5rem .8rem}
.hist-content{position:relative}
.visually-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.hist-content>.hist-bar:first-child:has(.visually-hidden){justify-content:flex-end}
.hist-content>.hist-bar:first-child:has(.visually-hidden) .hint{font-size:.8rem}
.overview .hist-panel .message-more{grid-area:1/2;align-self:center;justify-self:center;min-height:44px;min-width:44px;color:#747474;font-size:.72rem;letter-spacing:.09em;font-weight:600;border-radius:50%;padding:0;background:none;border:none}
.overview .hist-panel .hist-out .message-more{grid-area:1/1}
.overview .hist-panel .message-more:hover{background:#f5f5f5}
.hist-entry.message-row>.hist-actions{grid-column:1/-1;grid-row:2;gap:.2rem}
.overview .hist-entry.message-row>.hist-actions button{padding:.35rem .75rem;min-height:40px;border:0;background:#f4f4f4;border-radius:2rem;font-size:.845rem}
.hist-entry>.hist-details,.hist-entry>.hist-purge{grid-column:1/-1;grid-row:3}
.hist-entry.message-row{grid-template-columns:fit-content(calc(100% - 44px)) 44px;justify-content:start}
.hist-entry.hist-out.message-row{grid-template-columns:44px fit-content(calc(100% - 44px));justify-content:end}
.hist-entry.message-row .hist-bubble{grid-area:1/1;max-width:100%}
.hist-entry.hist-out.message-row .hist-bubble{grid-area:1/2;background:#242424;color:white}
.hist-entry.message-row .hist-line{color:#575757}
.hist-entry.message-row .hist-bubble{display:flex;flex-direction:column;gap:.28rem;min-width:min(5.1rem,100%)}
.hist-entry.message-row .hist-body{margin:0;letter-spacing:-.01em;line-height:1.43}
.hist-entry.message-row .hist-line:first-child{order:1;font-size:.72rem;line-height:1.25}
.hist-entry.message-row .hist-read{order:2;font-size:.73rem;line-height:1.25;margin-top:0}
.hist-entry.message-row .hist-who{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
@media(hover:hover) and (pointer:fine){
 .hist-entry.message-row:not(:hover):not(:focus-within) .message-more[aria-expanded=false]{opacity:0}
}
.hist-out.message-row .hist-bubble :is(.hist-line,.hist-who,.hist-file){color:#e3e3e3}
.hist-out.message-row .hist-attachment :is(.hint,.saved-file-state){color:#ddd}
.hist-content .hist-search{position:relative;gap:0}
.hist-content .hist-search input{border:0;border-radius:1.5rem;background:#f5f5f5;padding:.5rem .9rem .5rem 2.7rem;font-size:1rem;letter-spacing:-.015em}
.overview .hist-search .hist-submit{position:absolute;inset-inline-start:0;top:0;display:grid;place-items:center;width:44px;height:44px;background:transparent;border:0;border-radius:50%;padding:0;font-size:0;color:#646464}
.hist-submit:before{position:absolute;content:'';width:12px;height:12px;top:13px;left:13px;border:1.6px solid currentColor;border-radius:50%}
.hist-submit:after{position:absolute;content:'';width:7px;height:1.6px;top:27px;left:24px;transform:rotate(45deg);border-radius:2px;background:currentColor}
.overview .hist-search .hist-submit:hover{background:transparent;color:#111}

.hist-bar,.hist-line,.hist-actions,.hist-search{display:flex;flex-wrap:wrap;align-items:center;gap:.4rem .65rem}
.hist-line,.hist-bar{justify-content:space-between}
.hist-line{font-size:.82rem;color:#595959;font-variant-numeric:tabular-nums}
.hist-line strong{color:#282828;font-weight:650}
.hist-bar h3{margin:0;font-size:1.08rem;letter-spacing:-.025em;scroll-margin-top:.65rem}
.hist-search{margin:.8rem 0 .5rem;gap:.4rem}
.hist-search input{flex:1 1 8rem;min-width:0;min-height:2.75rem;width:auto;margin:0;border:1px solid #adadad;background:white;color:#171717;border-radius:.8rem;padding:.55rem .75rem;font:inherit}
.hist-nav:not(:empty){margin-top:.65rem;justify-content:center}
.hist-feed{display:grid;gap:.65rem;list-style:none;margin:1.35rem 0;padding:.15rem 0;grid-template-columns:minmax(0,1fr)}
.hist-day{justify-self:center;font-size:.79rem;font-weight:500;color:#666;margin:.5rem 0}
.hist-day:first-child{margin-top:0}
.hist-entry{display:grid;grid-template-columns:minmax(0,1fr);min-width:0}
.hist-bubble{padding:.68rem .95rem .52rem;border-radius:1.2rem 1.2rem 1.2rem .38rem;justify-self:start;min-width:0;max-width:93%;background:#f4f4f4}
.hist-out .hist-bubble{justify-self:end;border-radius:1.2rem 1.2rem .38rem 1.2rem;background:#e5e5e5}
.hist-bubble .hist-line{gap:.18rem .45rem;justify-content:start;font-size:.8rem}
.hist-who{font-weight:675;color:#191919}
.hist-bubble time{margin-left:auto}
.hist-bubble .hist-read{margin-top:.45rem;color:#474747}
.hist-empty{padding:.85rem .9rem;background:#f6f6f6;border-radius:.95rem}
.hist-body,.hist-file{display:block;white-space:pre-wrap;unicode-bidi:plaintext;margin-top:.55rem}
.hist-file{min-width:0;font-size:.8rem;color:#4c4c4c}
.hist-file span{white-space:nowrap}
.hist-details{border-top:1px solid #dedede;margin-top:.75rem}
.hist-details code{padding:0;user-select:all}
.hist-actions{gap:.5rem}
.hist-entry>.hist-actions{gap:0}
.hist-out>.hist-actions{justify-content:flex-end}
.overview .hist-entry>.hist-actions>button{background:transparent;border-color:transparent;font-size:.84rem;font-weight:530;padding:.25rem .65rem}
.overview .hist-entry>.hist-actions>button:hover{text-decoration:underline}
.hist-details{padding:.2rem .1rem .75rem}
.hist-attachment{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;column-gap:.65rem;min-width:0;max-width:100%;margin-top:.5rem}
.hist-attachment .hist-file{grid-row:2;grid-column:1;margin:0}
.hist-panel .wire{margin:.55rem 0;overflow-wrap:anywhere}
.overview .hist-panel .hist-packet{display:block;width:100%;margin:.5rem 0;text-align:left;font:600 .86rem ui-monospace,monospace;overflow-wrap:anywhere}
.hist-packet .hist-line{font:400 .8rem/1.5 system-ui,sans-serif;margin-top:.25rem}
.hist-purge{border:1px solid #8b8b8b;background:#f5f5f5;color:#202020;padding:.85rem;border-radius:.85rem;margin-top:.7rem}
.overview .hist-purge p{margin:.6rem 0;font-size:.91rem;color:#222}
.hist-panel .hist-erase{background:#191919;color:white;border-color:transparent}
.overview .hist-panel .hist-erase:not(:disabled):hover{background:#000}
.hist-live:empty{display:none}
`;
