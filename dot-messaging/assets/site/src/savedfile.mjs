// Serialized into the owner dashboard. Neither peers nor storage supply
// navigable URLs. This control spends no transfer authority until a click.
export function attachmentControl({parent,item,selector,call,add,valid}) {
  const {file,attachment:meta,message}=item;
  const hint=add(parent,'div','','saved-file-state');
  const labels={
    retained:'Saved original',available:'Temporary original',expired:'Original expired',
    check:'Checks the sender for a copy on request.',
    large:'Over 5 MiB. Ask your Dot to use the resumable file helper.'
  };
  hint.textContent=file && Object.hasOwn(labels,file.state)?labels[file.state]:'Original unavailable';
  const max=5*1024*1024;
  if (!file?.download || !meta || !Number.isSafeInteger(meta.size) || meta.size<0 || meta.size>max) return;

  const controls=add(parent,'div','','saved-file-controls');
  const pic=add(parent,'div','','saved-file-picture');
  const status=add(parent,'div','','saved-file-state');
  status.setAttribute('role','status');
  const buttons=[],timers=new Map();
  let image=null,closed=false,busy=false;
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
    if (preview) {
      preview.textContent='Preview';
      preview.setAttribute('aria-expanded','false');
    }
  }
  function control(label,mode) {
    const el=add(controls,'button',label,'secondary');
    el.type='button';
    buttons.push(el);
    el.onclick=async()=>{
      if (busy || !active()) return;
      if (mode==='preview' && image) { hide(); status.textContent=''; return; }
      busy=true;
      buttons.forEach(b=>b.disabled=true);
      status.textContent='Checking the file…';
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
        if (mode==='preview') {
          if (![137,80,78,71,13,10,26,10].every((n,i)=>bytes[i]===n)) throw Error();
          const img=add(pic,'img');
          img.alt='Private preview of the attached image';
          const url=image=URL.createObjectURL(new Blob([bytes],{type:'image/png'}));
          img.onerror=()=>{
            if (!active() || image!==url) return;
            hide();
            status.textContent='Preview unavailable.';
          };
          img.src=url;
          preview.textContent='Hide preview';
          preview.setAttribute('aria-expanded','true');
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
        if(active()) status.textContent=mode==='preview'?
          'Couldn’t verify a safe preview. You can still request the original.':
          'Couldn’t verify this file. Refresh to check access or ask your Dot for the original.';
      } finally {
        busy=false;
        if(active()) buttons.forEach(b=>b.disabled=false);
      }
    };
    return el;
  }
  const preview=file.preview && meta.mime==='image/png' && /\.png$/i.test(meta.name)?
    control('Preview','preview'):null;
  preview?.setAttribute('aria-expanded','false');
  control('Download','download');
  return ()=>{
    closed=true;
    hide();
    for(const url of timers.keys()) drop(url);
    parent.replaceChildren();
  };
}

export const savedFileStyles=`
.saved-file-state:not(:empty){font-size:.82rem;line-height:1.45;color:#505050;margin-top:.36rem}
.saved-file-controls{display:flex;flex-wrap:wrap;align-items:center;gap:.35rem;margin-top:.5rem}
.saved-file-controls button.secondary{background:#fff;border:1px solid #ccc;color:#222;font-size:.86rem;min-height:2.5rem;padding:.3rem .72rem}
.saved-file-controls button.secondary:hover{background:#f3f3f3}
.saved-file-picture img{display:block;max-width:100%;max-height:20rem;object-fit:contain;border-radius:.65rem;margin-top:.6rem}
`;
