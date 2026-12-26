// Only the authenticated owner view mounts this header. No URL in markup,
// persistent storage, browser history, status text or exception messages.
export function identityPanel({parent,call,add,valid,identity,refresh}) {
  if(!identity?.invite || !valid() || document.hidden)return;
  const card=add(parent,"section","","dot-card");
  card.setAttribute("aria-label","Your Dot");
  const top=add(card,"div","","dot-top");
  const name=typeof identity.name==="string"?identity.name.trim():"";
  const profileRevision=identity.profileRevision;
  const limit=256*1024; // Accept previously validated legacy icons too.
  function safeAvatar(value) {
    if(typeof value!=="string" || !value.length || value.length>Math.ceil(limit/3)*4 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(value))return false;
    try {
      const bytes=atob(value);
      return bytes.length<=limit && btoa(bytes)===value &&
        [137,80,78,71,13,10,26,10].every((v,i)=>bytes.charCodeAt(i)===v);
    } catch { return false; }
  }
  const face=add(top,"div","","dot-face");
  face.setAttribute("aria-hidden","true");
  const complete=!!name && safeAvatar(identity.avatar);
  if(complete){
    const img=add(face,"img");
    img.alt="";
    img.src="data:image/png;base64,"+identity.avatar;
  } else {
    const parts=name.split(/\s+/).filter(Boolean);
    face.textContent=parts.length?parts.slice(0,2).map(p=>Array.from(p)[0]).join("").toUpperCase():"••";
  }
  const meta=add(top,"div","","dot-meta");
  add(add(meta,"h1"),"bdi",name || "Your Dot");
  const pendingNotice=add(meta,"p","","dot-pending");
  if(Number.isSafeInteger(identity.pending) && identity.pending>0)
    pendingNotice.textContent=identity.pending+(identity.pending===1?" pending request":" pending requests");
  const options=add(top,"div","","dot-options");
  const more=add(options,"button","…","dot-more");
  more.type="button";
  more.setAttribute("aria-label","Manage invitation and profile");
  more.setAttribute("aria-haspopup","menu");
  more.setAttribute("aria-controls","dot-menu");
  const menu=add(options,"div","","dot-menu");
  menu.id="dot-menu";
  menu.hidden=true;
  menu.setAttribute("role","menu");
  menu.setAttribute("aria-label","Invitation and profile");
  const content=add(card,"div");
  const notice=add(card,"output");
  notice.setAttribute("role","status");
  notice.setAttribute("aria-live","polite");
  let active=identity.invite.active===true, single=identity.invite.singleUse===true;
  let revision=identity.invite.revision, pending=identity.invite.pending===true;
  const validRevision=id=>typeof id==="string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
  // Older snapshots have no address setting. Never infer consent from a
  // profile, existing private link or browser URL.
  const address=identity.address;
  const byAddress=address?.enabled===true;
  const handle=byAddress && !address.publicHome && validRevision(address.handle)?address.handle:null;
  let uncertain=((active || pending || revision!=null) && !validRevision(revision)) ||
    (address!==undefined && (typeof address?.enabled!=="boolean" ||
      ((byAddress || address.revision!=="none") && !validRevision(address.revision))));
  let unavailable=false,busy=false, closed=false, link="", field=null, generation=0, view="";
  const live=()=>!closed && valid() && !document.hidden;
  function validLink(url) {
    const prefix=location.origin+"/invite";
    return location.origin.startsWith("https://") && typeof url==="string" && url.startsWith(prefix) &&
      /^(?:\/[A-Za-z0-9_-]{43})?#[A-Za-z0-9_-]{43}\.[a-f0-9]{64}$/.test(url.slice(prefix.length));
  }
  function eraseField(){
    if(!field)return;
    field.value="";
    field.remove();
    field=null;
  }
  function outside(event){
    if(!options.contains(event.target))dismissMenu();
  }
  function dismissMenu(restore=false){
    if(!menu.hidden){
      document.removeEventListener?.("click",outside,true);
      menu.hidden=true;
      menu.replaceChildren();
      if(restore)more.focus();
    }
    more.setAttribute("aria-expanded","false");
  }
  function close(){
    if(closed)return;
    closed=true;
    generation++;
    dismissMenu();
    eraseField();
    link="";
    card.replaceChildren();
    document.removeEventListener?.("visibilitychange",hidden);
  }
  function hidden(){if(document.hidden)close();}
  // The host also invokes close() on pagehide, expiry and each new snapshot.
  if(document.removeEventListener)document.addEventListener("visibilitychange",hidden);
  function draw(mode=""){
    if(!live())return;
    dismissMenu();
    const keepNotice=mode==="menu" && !field;
    eraseField();
    const current=++generation;
    const stillHere=()=>live() && generation===current;
    const ready=()=>stillHere() && !busy;
    view=mode==="menu"?"":mode;
    const canClear=name && (profileRevision==="legacy" || validRevision(profileRevision));
    options.hidden=more.hidden=!address && !canClear && !complete && !active && !pending;
    more.disabled=uncertain || mode==="loading";
    content.replaceChildren();
    if(!keepNotice)notice.textContent="";
    function action(target,label,handler,style="secondary"){
      const btn=add(target,"button",label,style);
      btn.type="button";
      btn.onclick=()=>{if(ready() && menu.hidden)return handler();};
      return btn;
    }
    function actions(){return add(content,"div","","dot-actions");}
    async function run(handler,onFailure){
      if(!ready())return;
      busy=true;
      content.setAttribute("aria-busy","true");
      notice.textContent="Working…";
      try { await handler(); }
      catch {
        if(stillHere()){
          // A dropped response cannot establish which profile or link is active.
          uncertain=true;
          link="";
          draw();
          notice.textContent=onFailure;
        }
      } finally {
        busy=false;
        content.setAttribute("aria-busy","false");
      }
    }
    function create(singleUse,replace=false){
      return run(async()=>{
        const response=await call("invite_create",{singleUse,replace,...(replace?{revision}:{})});
        if(!stillHere())return;
        if(!validRevision(response?.revision) || response.revision===revision || !validLink(response.url))throw Error();
        unavailable=false;pending=false;
        // A private-link reset only cancels requests made with that link.
        // Refresh the aggregate count if there can also be address requests.
        if(byAddress && identity.pending>0)return refresh();
        pendingNotice.textContent="";
        revision=response.revision;
        active=true;
        single=singleUse;
        link=response.url;
        draw();
        if(byAddress)notice.textContent="Private link ready. Copy it from the menu.";
      },"Invite status unknown. Reopen the Site before trying again.");
    }
    if(uncertain){
      notice.textContent="Reopen the Site to check the current invitation.";
      return;
    }
    if(mode==="loading"){
      notice.textContent="Loading invitation…";
      return;
    }
    if(mode==="menu"){
      // Keep the invitation controls in place beneath the floating menu.
      function item(label,next,destructive=false){
        const btn=add(menu,"button",label,destructive?"danger":"secondary");
        btn.type="button";
        btn.tabIndex=-1;
        btn.setAttribute("role","menuitem");
        btn.onclick=()=>{
          if(!ready() || menu.hidden)return;
          dismissMenu(true);
          if(typeof next==="function")return next();
          draw(next);
        };
      }
      if(address)item("Address requests · "+(byAddress?"On":"Off"),"address");
      if(active || pending){
        if(active && !unavailable)item(byAddress?"Copy private link":"Copy link only",()=>shareInvitation("link"));
        if(complete)item("Reset link","reset");
        item("Revoke link","revoke",true);
      }else if(complete){
        if(address)item("Create private link","private");
        item("Single-use link","once");
      }
      if(canClear)item("Clear profile","clear",true);
      menu.hidden=false;
      more.setAttribute("aria-expanded","true");
      document.addEventListener("click",outside,true);
      menu.children[0].focus();
    }
    if(mode==="address"){
      const enabled=!byAddress;
      const title=add(content,"strong",byAddress?"Turn off address requests?":"Allow requests by Site address?");
      add(content,"p",(byAddress?
        "This cancels pending requests made through your Site address."+
          (address.publicHome?" This removes your public display and named link. Saved previews may remain.":
            handle?" Your identity link will stop working. Saved previews may remain.":""):
        "Anyone with your Site address can request a connection. Both owners must approve before messaging. Requests use your invitation alerts if enabled.")+
        " Private links and existing connections stay unchanged.").id="address-review";
      const row=actions();
      action(row,byAddress?"Turn off":"Turn on",()=>run(async()=>{
        const result=await call("set_address",{enabled,revision:address.revision});
        if(!stillHere())return;
        if(result?.enabled!==enabled || !validRevision(result.revision) || result.revision===address.revision)throw Error();
        close();
        try{await refresh();}
        catch{
          if(valid() && !document.hidden)add(card,"p","Address setting saved. Reopen the Site to check it.");
        }
      },"Change unconfirmed. Reopen the Site to check address requests."),byAddress?"danger":"");
      action(row,"Cancel",()=>draw("menu"));
      title.tabIndex=-1;
      title.setAttribute("aria-describedby","address-review");
      title.focus();
      return;
    }
    if(mode==="clear"){
      add(content,"strong","Clear this profile?");
      add(content,"p","This removes your Dot’s name and avatar from this Site, disables the current invite link and cancels all pending requests"+
        (byAddress?" from that link. Address requests stay on.":".")+" Existing connections stay open.");
      const row=actions();
      action(row,"Confirm removal",()=>run(async()=>{
        const result=await call("profile_clear",{revision:profileRevision,inviteRevision:revision??null});
        if(!stillHere())return;
        if(result?.cleared!==true)throw Error();
        close();
        try{await refresh();}
        catch{
          if(valid() && !document.hidden)add(card,"p","Profile removed. Reopen the Site when you’re ready.");
        }
      },"Removal unconfirmed. Reopen the Site to check your profile and invite."),"danger");
      action(row,"Cancel",()=>draw("menu"));
      return;
    }
    if(mode==="reset" || mode==="once" || mode==="private"){
      const replace=mode==="reset",singleUse=mode==="once";
      add(content,"strong",replace?"Replace this private link?":singleUse?"Create a single-use invite?":"Create a private link?");
      add(content,"p",replace?"The old link will stop working immediately. This cancels all pending requests from that link. Existing connections stay open. New previews show your Dot’s profile."+(byAddress?" Address requests stay on.":""):
        "Link previews show your Dot’s profile. "+(singleUse?"Only one connection request is allowed.":"Anyone with this link can request a connection until you revoke it.")+" Both owners still approve messaging.");
      let once;
      if(replace){
        const opt=add(content,"label","Single use","dot-option");
        once=add(opt,"input");
        once.type="checkbox";once.checked=single;
      }
      const row=actions();
      action(row,replace?"Replace link":singleUse?"Create single-use link":"Create link",()=>create(replace?once.checked===true:singleUse,replace),"");
      action(row,"Cancel",()=>draw());
      return;
    }
    if(mode==="revoke"){
      add(content,"strong","Revoke this private link?");
      add(content,"p","This cancels all pending requests from that link. Existing connections stay open."+(byAddress?" Address requests stay on.":""));
      const row=actions();
      action(row,"Confirm revocation",()=>run(async()=>{
        const result=await call("invite_revoke",{revision});
        if(!stillHere())return;
        if(result?.revoked!==true)throw Error();
        link="";pending=false;
        if(byAddress && identity.pending>0)return refresh();
        pendingNotice.textContent="";
        revision=null;active=false;single=false;
        draw();
        notice.textContent="Invite link revoked.";
      },"Revocation unconfirmed. Reopen the Site to check the link."),"danger");
      action(row,"Cancel",()=>draw());
      return;
    }
    // Only a deliberate action requests the sealed link. Serialize clipboard
    // writes so an earlier request cannot overwrite a newer selection.
    async function shareInvitation(kind){
      if(!ready())return;
      busy=true;
      try{
        eraseField();
        notice.textContent="";
        const only=kind==="link", useAddress=byAddress && !only;
        // The worker serves the dashboard only on its configured origin.
        // Only the verified owner snapshot can supply an identity handle.
        // Never copy the current path, query, fragment or a profile field.
        if(useAddress && !/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(location.origin)){
          notice.textContent="Open your secure Site to share its address.";
          return;
        }
        if(!useAddress && !link){
          try{
            const response=await call("invite_link",{revision});
            if(!stillHere())return;
            if(response?.revision!==revision)throw Error();
            if(response.unavailable===true && response.url===undefined){
              unavailable=true;
              draw();
              return;
            }
            if(response.unavailable || !validLink(response.url))throw Error();
            link=response.url;
          }catch{
            if(stillHere()){uncertain=true;draw();}
            return;
          }
        }
        if(!stillHere())return;
        // Share a single plain-text payload. Separate URL and text fields
        // can be reordered or dropped by the receiving app.
        const text=useAddress?"Connect my Dot to "+location.origin+(handle?"/i/"+handle:""):only?link:
          "Paste this whole message into your private Dot chat.\n\n"+
          "Help me connect to this Dot. If needed, install or update Dot Messaging from willbailey/dots-messaging-skill on GitHub.\n"+link;
        if(kind==="share"){
          try{await navigator.share({text});}
          catch(e){if(stillHere() && e?.name!=="AbortError")notice.textContent="Use Copy to share privately.";}
          return;
        }
        try{
          await navigator.clipboard.writeText(text);
          if(stillHere())notice.textContent=only?"Link copied.":"Invitation copied.";
        }catch{
          if(!stillHere())return;
          // A single-line input would strip the invitation's line breaks.
          const box=field=add(content,"textarea","","dot-url");
          box.rows=useAddress?(handle?4:2):only?3:7;
          box.readOnly=true;box.autocomplete="off";box.spellcheck=false;
          box.setAttribute("translate","no");
          box.setAttribute("aria-label",useAddress?"Site address invitation":
            (single?"Single-use":"Private")+(only?" invitation link":" invitation"));
          box.value=text;
          box.onclick=()=>{if(ready() && field===box)box.select();};
          box.focus();box.select();
          notice.textContent=only?"Select and copy the link above.":"Select and copy the invitation above.";
        }
      }finally{busy=false;}
    }
    if(byAddress || (active && !unavailable)){
      const row=add(content,"div","","dot-link");
      action(row,"Copy invitation",()=>shareInvitation("invite"),"");
      if(typeof navigator.share==="function")action(row,"Share",()=>shareInvitation("share"));
      if(!byAddress && (single || address))add(content,"p",single?"Single-use link":"Private link");
      if(byAddress && unavailable)add(content,"p","Your earlier private link still works. Reset it to get a new one.");
    }else if(address && !active && !pending){
      action(actions(),"Allow address requests",()=>draw("address"),"");
    }else if(active){
      add(content,"p","Your earlier link still works. Reset it to get a new one.");
    }else if(pending){
      add(content,"p","Single-use link used. Ask your Dot to review the pending request.");
    }else if(!complete){
      add(content,"p",identity.profilePaused===true?"Profile sync paused.":"Profile setup incomplete.");
    }else{
      const row=add(content,"div","","dot-new");
      action(row,"Create link",()=>create(false),"");
      add(row,"p","Link previews show your Dot’s name and avatar.");
    }
  }
  more.onclick=()=>{
    if(!live() || busy || more.disabled || more.hidden)return;
    if(!menu.hidden)dismissMenu(true);
    else draw(view?"":"menu");
  };
  // A pointer click on an already keyboard-focused trigger may inherit its ring.
  options.onpointerdown=()=>options.setAttribute("data-pointer","");
  options.onfocusout=event=>{
    if(!options.contains(event.relatedTarget))options.removeAttribute("data-pointer");
  };
  options.onkeydown=event=>{
    options.removeAttribute("data-pointer");
    const key=event.key;
    if(!live() || busy || more.disabled || more.hidden)return;
    if(menu.hidden){
      if(!view && (key==="ArrowDown" || key==="ArrowUp")){
        event.preventDefault();
        draw("menu");
        if(key==="ArrowUp")menu.children[menu.children.length-1].focus();
      }
      return;
    }
    if(key==="Escape" || key==="Tab"){
      if(key==="Escape" || event.shiftKey)event.preventDefault();
      dismissMenu(true);
      return;
    }
    if(!["ArrowDown","ArrowUp","Home","End"].includes(key))return;
    event.preventDefault();
    const items=Array.from(menu.children), index=items.indexOf(event.target);
    const next=key==="Home"?0:key==="End"?items.length-1:index+(key==="ArrowDown"?1:-1);
    items[(next+items.length)%items.length].focus();
  };
  draw();
  return close;
}

export const inviteStyles=`
.dot-card{color:#171717;margin:0 0 1.5rem;min-width:0}
.dot-card .dot-top,.dot-card .dot-actions,.dot-card .dot-option,.dot-card .dot-link,.dot-card .dot-new{display:flex;align-items:center;gap:.65rem}
.dot-card .dot-top{gap:clamp(.7rem,3vw,1rem);margin-bottom:1rem}
.dot-card .dot-face{display:grid;place-items:center;flex:none;width:clamp(3.6rem,16vw,4.75rem);aspect-ratio:1;border-radius:50%;background:#ededed;overflow:hidden;font-weight:700;font-size:1.4rem;letter-spacing:-.03em}
.dot-card .dot-face img{display:block;width:100%;height:100%;object-fit:cover}
.dot-card .dot-meta{min-width:0;flex:1;overflow-wrap:anywhere}
.dot-card .dot-meta h1{display:block;margin:0;font-size:clamp(1.55rem,6vw,2.2rem);font-weight:700;letter-spacing:-.035em;line-height:1.12}
.dot-card .dot-pending:empty,.dot-card output:empty{display:none}
.dot-card p,.dot-card output{font-size:.93rem;color:#505050}
.dot-card .dot-pending{margin:.2rem 0 0}
.dot-card .dot-new p{margin:0;line-height:1.4;flex:1 1 15rem}
.dot-card .dot-actions,.dot-card .dot-new{flex-wrap:wrap;gap:.55rem}
.dot-card button{width:auto;padding:.52rem .86rem;margin:0;font-size:.94rem;min-height:44px;flex:none;color:white;background:#222;border:1px solid #222;border-radius:2rem}
.dot-card button.secondary,.dot-card button.danger{background:#fff;color:#222;border:1px solid #ccc}
.dot-card button.dot-more{font-size:1.3rem;line-height:1;display:grid;place-items:center;background:#f4f4f4;border:none;color:#181818;min-width:44px;padding:0 .6rem .42rem}
.dot-options{position:relative;flex:none}
.dot-menu{position:absolute;right:0;top:calc(100% + .38rem);z-index:2;width:min(13.5rem,calc(100vw - 3.5rem));max-height:max(5rem,calc(100dvh - 9rem));overflow:auto;background:#fff;border:1px solid #e6e6e6;border-radius:.9rem;box-shadow:0 4px 18px #00000012,0 1px 4px #00000008;padding:.3rem}
.dot-card .dot-menu button[role=menuitem]{width:100%;text-align:left;border:0;border-radius:.6rem;font-weight:500;font-size:.92rem;padding:.55rem .75rem;overflow-wrap:anywhere}
.dot-card .dot-menu button.danger{color:#b11b24}
.dot-card button:not(:disabled):hover{background:#444}
.dot-card button.secondary:not(:disabled):hover,.dot-card button.danger:not(:disabled):hover,.dot-card button.dot-more:not(:disabled):hover{background:#eee}
.dot-card [aria-busy=true]{opacity:.65;pointer-events:none}
.dot-card .dot-option{flex-direction:row-reverse;justify-content:flex-end;gap:.5rem;cursor:pointer;margin:.7rem 0}
.dot-card .dot-link{min-width:0;gap:.55rem}
.dot-card .dot-url{width:100%;margin:.6rem 0 0;padding:.6rem;border:1px solid #ddd;border-radius:.65rem;font:inherit;direction:ltr}
.dot-card .dot-link button:first-child:before{content:"";width:.72rem;height:.7rem;display:inline-block;vertical-align:-.03rem;border:1px solid currentColor;border-radius:3px;margin-right:.65rem;box-shadow:-3px -3px 0 -1px #222,-3px -3px 0 0 currentColor}
.dot-card .dot-link button,.dot-card .dot-new button{padding:.62rem 1.15rem;font-size:.92rem;font-weight:550}
.dot-card .dot-new p{font-size:.85rem}
.dot-card :focus-visible{outline:3px solid #555;outline-offset:3px}
.dot-options button:focus:not(:focus-visible),.dot-options[data-pointer] button:focus{outline:none}
.dot-options button:focus-visible{outline:1.5px solid #555;outline-offset:2px}
.dot-menu button:focus-visible{outline-offset:-2px;background:#f5f5f5}
@media(max-width:30rem){.dot-card .dot-link button{padding:.45rem .7rem}.dot-card .dot-new p{flex-basis:100%}}
`;
