// Serialized into the owner dashboard. Only verified *local* copies render
// automatically. A peer-held file always needs an explicit foreground action.
export function attachmentControl({parent,item,selector,call,add,valid,schedule=load=>load()}) {
  const {file,attachment:meta,message}=item;
  const max=5*1024*1024;
  const local=item.direction==='outgoing' && ['retained','available'].includes(file?.state);
  const remote=item.direction==='incoming' && file?.state==='check';
  if ((!local && !remote) || file.download!==true || !meta || !Number.isSafeInteger(meta.size) ||
      meta.size<0 || meta.size>max) {
    const state=file?.state==='expired'?'Original expired':
      file?.state==='large'?'Over 5 MiB. Ask your Dot to use the resumable file helper.':'Original unavailable';
    add(parent,'div',state,'saved-file-state');
    return;
  }
  const canShow=file.preview===true && meta.mime==='image/png' && /\.png$/i.test(meta.name);
  const pic=add(parent,'div','','saved-file-picture');
  if (remote) add(parent,'div','Available by request from the sender.','saved-file-state');
  const controls=add(parent,'div','',remote?'saved-file-controls remote':'saved-file-controls');
  const status=add(parent,'div','','saved-file-state');
  status.setAttribute('role','status');
  const buttons=[],timers=new Map();
  let image=null,closed=false,busy=false,observer,manual;
  const active=()=>!closed && valid();
  const drop=url=>{
    clearTimeout(timers.get(url));
    timers.delete(url);
    URL.revokeObjectURL(url);
  };
  function hide() {
    pic.replaceChildren();
    if (image) URL.revokeObjectURL(image);
    image=null;
  }
  function control(label,mode) {
    const el=add(controls,'button',label,'secondary');
    el.type='button';
    buttons.push(el);
    el.onclick=()=>manual=load(mode);
    return el;
  }
  function show(bytes) {
    // Only the bounded, re-encoded PNG produced by the Site can be rendered.
    // Never fall back to displaying an original or a sender-supplied URL.
    if (bytes.length<57 || ![137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82].every((n,i)=>bytes[i]===n))
      throw Error();
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const width=view.getUint32(16),height=view.getUint32(20);
    if (!width || !height || width>768 || height>768) throw Error();
    const url=image=URL.createObjectURL(new Blob([bytes],{type:'image/png'}));
    const img=add(pic,'img');
    img.alt='Attached image: '+meta.name;
    img.width=width;
    img.height=height;
    img.decoding='async';
    img.onerror=()=>{
      if (!active() || image!==url) return;
      hide();
      status.textContent='Image unavailable.';
    };
    img.src=url;
    if (request) request.hidden=true;
  }
  async function load(mode) {
    const rendering=mode!=='download';
    if (busy || !active() || (rendering && image)) return;
    busy=true;
    buttons.forEach(b=>b.disabled=true);
    status.textContent=mode==='inline'?'':'Checking the file…';
    try {
      const {data,sha256}=await call('saved_file',{selector,message,mode});
      if (!active()) return;
      if (typeof data!=='string' || data.length>4*Math.ceil(max/3)) throw Error();
      const raw=atob(data);
      const bytes=new Uint8Array(raw.length);
      for(let i=0;i<raw.length;i++) bytes[i]=raw.charCodeAt(i);
      const digest=await crypto.subtle.digest('SHA-256',bytes);
      if (!active()) return;
      if (bytes.length>max || Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')!==sha256)
        throw Error();
      if (rendering) {
        show(bytes);
        status.textContent='';
      } else {
        if (sha256!==meta.sha256 || bytes.length!==meta.size) throw Error();
        const link=add(controls,'a');
        link.hidden=true;
        // A peer label must never turn an opaque download into an executable.
        const suffix={'image/png':'png','text/plain':'txt','application/pdf':'pdf'}[meta.mime];
        const name=/^([a-z0-9][a-z0-9_ -]{0,80})\.([a-z]+)$/i.exec(meta.name);
        link.download=name && name[2].toLowerCase()===suffix?'attachment-'+name[1]+'.'+suffix:
          'attachment-'+sha256.slice(0,12)+'.bin';
        link.rel='noreferrer';
        const url=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));
        timers.set(url,setTimeout(()=>drop(url),30000));
        link.href=url;
        try { link.click(); } finally { link.remove(); }
        status.textContent='File verified. Check your downloads.';
      }
    } catch {
      if(active()) status.textContent=rendering?'Image unavailable.':'Couldn’t verify this file.';
    } finally {
      busy=false;
      if(active()) buttons.forEach(b=>b.disabled=false);
    }
  }
  const request=remote && canShow?control('Load image','preview'):null;
  control('Download','download');
  if (local && canShow) {
    const render=()=>schedule(async()=>{
      // A foreground Download may already be in flight on first visibility.
      if (manual) await manual;
      await load('inline');
    });
    if (typeof IntersectionObserver==='function') {
      observer=new IntersectionObserver(entries=>{
        if (!observer || !active() || !entries.some(entry=>entry.isIntersecting)) return;
        observer.disconnect();
        observer=null;
        render();
      },{rootMargin:'160px 0px'});
      observer.observe(parent);
    } else render();
  }
  return ()=>{
    closed=true;
    observer?.disconnect();
    hide();
    for(const url of timers.keys()) drop(url);
    parent.replaceChildren();
  };
}

export const savedFileStyles=`
.saved-file-state{grid-column:1/-1;grid-row:3}
.saved-file-controls.remote+.saved-file-state{grid-row:5}
.saved-file-state:empty,.saved-file-picture:empty{display:none}
.saved-file-state:not(:empty){font-size:.8rem;line-height:1.45;color:#505050;margin-top:.2rem}
.saved-file-controls{grid-column:2;grid-row:2;display:flex;align-items:center;gap:.8rem}
.saved-file-controls.remote{grid-column:1/-1;grid-row:4}
.overview .hist-panel .saved-file-controls button.secondary{background:none;color:inherit;border:0;font-size:.82rem;font-weight:550;width:auto;min-height:2.5rem;padding:0;margin:0;text-decoration:underline;text-underline-offset:.2rem;text-decoration-color:currentColor}
.overview .hist-panel .saved-file-controls button.secondary:hover{text-decoration-thickness:2px}
.overview .hist-panel .saved-file-controls button.secondary:disabled{opacity:.55}
.saved-file-picture{grid-row:1;grid-column:1/-1;min-width:0}
.saved-file-picture img{display:block;width:auto;height:auto;max-width:100%;max-height:min(72svh,36rem);object-fit:contain;border-radius:.65rem;margin:.1rem auto .2rem}
`;
