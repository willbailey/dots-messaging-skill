// Render only in the signed-in owner's dashboard. Never cache an invitation
// in storage, the page address, a navigable link or a status/error string.
export function identityPanel({parent,call,add,valid,identity,refresh}) {
  if (!identity?.invite) return;
  const card=add(parent,"section","","dot-card");
  card.setAttribute("aria-label","Your Dot");
  const top=add(card,"div","","dot-top");
  const name=identity.name || "";
  const limit=256*1024;
  const png=[137,80,78,71,13,10,26,10];
  function safeAvatar(value) {
    if(typeof value!=="string" || !value.length || value.length>Math.ceil(limit/3)*4 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(value))return false;
    try {
      const bytes=atob(value);
      return bytes.length<=limit && btoa(bytes)===value &&
        png.every((v,i)=>bytes.charCodeAt(i)===v);
    } catch { return false; }
  }
  const photo=safeAvatar(identity.avatar);
  const face=add(top,"div","","dot-face");
  face.setAttribute("aria-hidden","true");
  if(photo){
    const img=add(face,"img");
    img.alt="";
    img.src="data:image/png;base64,"+identity.avatar;
  } else {
    const parts=name.trim().split(/\s+/).filter(Boolean);
    face.textContent=parts.length?parts.slice(0,2).map(p=>Array.from(p)[0]).join("").toUpperCase():"••";
  }
  const meta=add(top,"div","","dot-meta");
  add(meta,"bdi",name || "Your Dot");
  const state=add(meta,"span");
  const actions=add(top,"div","","dot-actions");
  const edit=button(actions,"Edit profile","secondary");
  const invite=button(actions,"Invite");
  let pendingNotice;
  if (Number.isSafeInteger(identity.pending) && identity.pending>0)
    pendingNotice=add(card,"p",identity.pending+(identity.pending===1?" pending request.":" pending requests.")+
      " Ask your Dot to review pending requests.","dot-pending");
  const content=add(card,"div");
  const notice=add(card,"output");
  notice.setAttribute("role","status");
  notice.setAttribute("aria-live","polite");
  let active=identity.invite.active===true, single=identity.invite.singleUse===true;
  let revision=identity.invite.revision, pending=identity.invite.pending===true;
  const validRevision=id=>typeof id==="string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
  let uncertain=(active || pending) && !validRevision(revision);
  let busy=false, closed=false, link="", field=null, generation=0, view="";
  function clearPending(){
    pending=false;
    if(pendingNotice){pendingNotice.textContent="";pendingNotice.hidden=true;}
  }
  const live=()=>!closed && valid() && !document.hidden;
  function button(target,label,style=""){
    const el=add(target,"button",label,style);
    el.type="button";
    return el;
  }
  function eraseLink(){
    if(field)field.value="";
    field=null;
    link="";
  }
  function draw(mode=""){
    if(!live())return;
    if(field)field.value="";
    field=null;
    const current=++generation;
    const ready=()=>live() && generation===current && !busy;
    const stillHere=()=>live() && generation===current;
    view=mode;
    edit.setAttribute("aria-expanded",String(mode==="profile"));
    invite.setAttribute("aria-expanded",String(["create","link","reset","revoke"].includes(mode)));
    state.textContent=uncertain?"Refresh to check invite status.":active?(single?"Single-use link active":"Reusable link active"):
      pending?"Single-use link used · request pending":name?"No active invite":"Set your Dot’s name to invite a friend.";
    invite.disabled=uncertain;
    invite.textContent=active || pending?"Manage invite":"Invite";
    content.replaceChildren();
    notice.textContent="";
    if(!mode)return;
    const panel=add(content,"div","","dot-panel");
    function action(target,label,handler,css="secondary"){
      const btn=button(target,label,css);
      btn.onclick=()=>{if(ready())return handler();};
      return btn;
    }
    async function run(handler,onFailure){
      if(!ready())return;
      busy=true;
      panel.setAttribute("aria-busy","true");
      notice.textContent="Working…";
      try { await handler(); }
      catch {
        if(stillHere()){
          notice.textContent=onFailure;
          // A dropped response does not establish which link is active.
          if(mode!=="profile"){
            uncertain=true;
            eraseLink();
            draw();
            notice.textContent=onFailure;
          }
        }
      } finally {
        busy=false;
        panel.setAttribute("aria-busy","false");
      }
    }
    if(mode==="profile"){
      const label=add(panel,"label","Dot name");
      const input=add(label,"input","","dot-name");
      input.type="text";input.maxLength=48;input.value=name;input.autocomplete="off";
      input.placeholder="Your Dot’s display name";
      const upload=add(panel,"label","Avatar · PNG up to 256 KiB");
      const file=add(upload,"input","","dot-upload");
      file.type="file";file.accept="image/png";
      let clear;
      if(photo){
        const option=add(panel,"label","Remove current avatar","dot-option");
        clear=add(option,"input");
        clear.type="checkbox";
        clear.onchange=()=>{file.disabled=clear.checked;};
      }
      add(panel,"p","Only people with a valid invite link can see this public name and avatar. Use details you’re comfortable sharing.");
      if(link)add(panel,"p","Copy the link before saving. Reloading hides the link.");
      const row=add(panel,"div","","dot-actions");
      const save=action(row,"Save profile",()=>run(async()=>{
        const value=input.value.trim();
        if(!value || value.length>48 || /[\p{Cc}\p{Bidi_Control}]/u.test(value)){
          notice.textContent="Enter a Dot name of 1 to 48 characters.";
          input.focus?.();return;
        }
        const args={name:value};
        const chosen=file.files?.[0];
        if(clear?.checked)args.avatar=null;
        else if(chosen){
          const invalid="Choose a PNG file of 256 KiB or less.";
          if(chosen.type!=="image/png" || !chosen.size || chosen.size>limit){notice.textContent=invalid;return;}
          const bytes=new Uint8Array(await chosen.arrayBuffer());
          if(!stillHere())return;
          if(bytes.length!==chosen.size || !png.every((n,i)=>bytes[i]===n)){notice.textContent=invalid;return;}
          let data="";
          for(let i=0;i<bytes.length;i+=8192)data+=String.fromCharCode(...bytes.subarray(i,i+8192));
          args.avatar=btoa(data);
        }
        await call("dot_profile",args);
        if(stillHere()){eraseLink();await refresh();}
      },"Could not confirm the change. Refresh your profile and check the image before trying again."),"");
      input.onkeydown=e=>{if(e.key==="Enter" && !e.isComposing){e.preventDefault();save.click();}};
      action(row,"Cancel",()=>draw());
      input.focus?.();
    }else if(mode==="create" || mode==="reset"){
      const replace=mode==="reset";
      add(panel,"strong",replace?"Replace this invite?":"Invite someone privately");
      add(panel,"p",replace?"The old link will stop working immediately. This cancels all pending requests from that link. Existing connections stay open.":
        "Anyone with the link can see your Dot’s name and avatar and request a connection. Both owners still approve messaging.");
      const opt=add(panel,"label","Single use","dot-option");
      const once=add(opt,"input");
      once.type="checkbox";once.checked=replace && single;
      add(panel,"p","Leave unchecked to reuse the link. You can revoke it anytime.");
      const row=add(panel,"div","","dot-actions");
      action(row,replace?"Replace link":"Create link",()=>run(async()=>{
        const singleUse=once.checked===true;
        const response=await call("invite_create",{singleUse,replace,...(replace?{revision}:{})});
        if(!stillHere())return;
        const base=location.origin;
        const url=response?.url, start=base+"/invite#";
        if(!validRevision(response?.revision) || response.revision===revision ||
            !base.startsWith("https://") || typeof url!=="string" || !url.startsWith(start) ||
            !/^[A-Za-z0-9_-]{43}\.[a-f0-9]{64}$/.test(url.slice(start.length)))throw Error();
        eraseLink();
        clearPending();
        revision=response.revision;
        active=true;single=singleUse;link=url;
        draw("link");
      },"Invite status unknown. Refresh before creating another link."),"");
      action(row,"Cancel",()=>draw(replace?"link":""));
    }else if(mode==="revoke"){
      add(panel,"strong","Revoke this link?");
      add(panel,"p","No one can use this link again. This cancels all pending requests from that link. Existing connections stay open.");
      const row=add(panel,"div","","dot-actions");
      action(row,"Confirm revocation",()=>run(async()=>{
        const result=await call("invite_revoke",{revision});
        if(!stillHere())return;
        if(result?.revoked!==true)throw Error();
        eraseLink();clearPending();revision=null;active=false;single=false;
        draw();
        notice.textContent="Invite link revoked.";
      },"Revocation unconfirmed. Refresh to check the link."),"danger");
      action(row,"Cancel",()=>draw("link"));
    }else if(mode==="link"){
      if(link){
        add(panel,"p","Share privately. Copy this link now. Closing or refreshing hides it.");
        field=add(panel,"textarea","","dot-url");
        field.readOnly=true;field.autocomplete="off";field.spellcheck=false;
        field.setAttribute("aria-label","Private invitation link");
        field.value=link;
        const row=add(panel,"div","","dot-actions");
        action(row,"Copy link",async()=>{
          if(!link)return;
          try{
            await navigator.clipboard.writeText(link);
            if(stillHere())notice.textContent="Link copied.";
          }catch{
            if(!stillHere())return;
            field.focus?.();field.select?.();
            notice.textContent="Select and copy the link above.";
          }
        },"");
        if(typeof navigator.share==="function")action(row,"Share…",async()=>{
          if(!link)return;
          try{await navigator.share({url:link});}
          catch(e){if(stillHere() && e.name!=="AbortError")notice.textContent="Use Copy link to share privately.";}
        });
      }else if(!active && pending){
        add(panel,"p","This link has been used. Ask your Dot to review the pending request before replacing or revoking the link.");
      }else add(panel,"p","Only a digest is stored. To get another link, replace the active one. The old link will stop working.");
      const row=add(panel,"div","","dot-actions");
      if(name)action(row,"Reset link",()=>draw("reset"));
      action(row,"Revoke link",()=>draw("revoke"),"danger");
      action(row,"Done",()=>{eraseLink();draw();});
    }
  }
  edit.onclick=()=>{if(live() && !busy)draw(view==="profile"?"":"profile");};
  invite.onclick=()=>{if(live() && !busy && !uncertain)draw(active || pending?"link":name?"create":"profile");};
  draw();
  return ()=>{closed=true;generation++;eraseLink();card.replaceChildren();};
}

export const inviteStyles=`
.dot-card{background:#fff;color:#181818;border:1px solid #ddd;border-radius:1rem;padding:1rem;margin:1rem 0}
.dot-card .dot-top,.dot-card .dot-actions,.dot-card .dot-option{display:flex;align-items:center;gap:.65rem;flex-wrap:wrap}
.dot-card .dot-face{display:grid;place-items:center;flex:none;height:3rem;width:3rem;border-radius:50%;background:#ededed;overflow:hidden;font-weight:700;letter-spacing:-.03em}
.dot-face img{display:block;width:100%;height:100%;object-fit:cover}
.dot-card .dot-meta{min-width:0;flex:1 1 9rem;overflow-wrap:anywhere}
.dot-card .dot-meta bdi{display:block;font-size:1.15rem;font-weight:700;letter-spacing:-.02em}
.dot-card .dot-meta span,.dot-card p,.dot-card output{font-size:.92rem;color:#505050}
.dot-card .dot-actions{gap:.45rem}
.dot-card button{width:auto;padding:.52rem .86rem;margin:0;font-size:.94rem;min-height:44px;color:white;background:#222;border:1px solid #222;border-radius:.75rem}
.dot-card button.secondary,.dot-card button.danger{background:white;color:#222;border:1px solid #ccc}
.dot-card button:not(:disabled):hover{background:#444}
.dot-card button.secondary:not(:disabled):hover,.dot-card button.danger:not(:disabled):hover{background:#eee}
.dot-card .dot-panel{margin-top:1rem;padding-top:1rem;border-top:1px solid #ddd;max-width:38rem}
.dot-card .dot-panel[aria-busy=true]{opacity:.65;pointer-events:none}
.dot-card .dot-panel label,.dot-card .dot-actions+.dot-actions,.dot-card .dot-pending{margin-top:.65rem}
.dot-card .dot-option{flex-direction:row-reverse;justify-content:flex-end;gap:.5rem;cursor:pointer}
.dot-card .dot-name,.dot-card .dot-upload,.dot-card .dot-url{display:block;width:100%;min-width:0;max-width:100%;height:auto;font:inherit;font-weight:400;padding:.6rem;border:1px solid #aaa;border-radius:.6rem;color:#161616;background:white}
.dot-card .dot-upload{font-size:.95rem}
.dot-card .dot-url{font-family:ui-monospace,monospace;min-height:6rem;overflow-wrap:anywhere;font-size:.9rem;resize:vertical;margin-bottom:.65rem}
.dot-card input[type=checkbox]{accent-color:#222}
.dot-card :focus-visible{outline:3px solid #555;outline-offset:3px}
`;
