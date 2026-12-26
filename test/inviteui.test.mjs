import test from "node:test";
import assert from "node:assert/strict";
import { identityPanel, inviteStyles } from "../dot-messaging/assets/site/src/inviteui.mjs";

const origin="https://dot.synthetic.chatgpt.site";
const legacyURL=origin+"/invite#"+"x".repeat(43)+"."+"3".repeat(64);
const url=legacyURL.replace("invite#", "invite/"+"x".repeat(43)+"#");
const invitation=link=>"Paste this whole message into your private Dot chat.\n\n"+
  "Help me connect to this Dot. If needed, install or update Dot Messaging from willbailey/dots-messaging-skill on GitHub.\n"+link;
const revision="10000000-0000-4000-8000-000000000001";
const prior="10000000-0000-4000-8000-000000000002";
const profileRevision="10000000-0000-4000-8000-000000000003";
const avatar="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

function element(tag,textContent="",className=""){
  return {tag,textContent,className,children:[],
    append(child){
      this.children.push(child);
      child.remove=()=>{this.children=this.children.filter(n=>n!==child);};
    },
    contains(child){return child===this || this.children.some(node=>node.contains(child));},
    replaceChildren(...children){this.children=children;},
    set innerHTML(value){assert.fail("Use plain text for all identity fields");},
    setAttribute(key,value){this[key]=value;},
    removeAttribute(key){delete this[key];},
    focus(){this.focused=true;}, select(){this.selected=true;},
    click(){return this.onclick();}
  };
}
function mount(overrides={},respond=()=>({url,revision}),siteOrigin=origin,options={}){
  const handlers=new Set(),clicks=new Set();
  const parent=element("main"), doc={hidden:options.hidden??false,
    addEventListener(name,handler,capture){
      if(name==="click"){assert.equal(capture,true);clicks.add(handler);return;}
      assert.equal(name,"visibilitychange");handlers.add(handler);
    },
    removeEventListener(name,handler,capture){
      if(name==="click"){assert.equal(capture,true);clicks.delete(handler);return;}
      assert.equal(name,"visibilitychange");handlers.delete(handler);
    },
    click(target){for(const handler of clicks)handler({target});},
    hide(){this.hidden=true;for(const handler of handlers)handler();}
  }, location=Object.freeze({origin:siteOrigin});
  const identity={name:"Cedar",avatar,profileRevision,invite:{active:false,singleUse:false,revision:null,pending:false},...overrides};
  const calls=[], copied=[], shared=[];
  const nav={clipboard:{writeText:async value=>copied.push(value)},share:async value=>shared.push(value)};
  if(options.noShare)delete nav.share;
  const state={valid:options.valid??true,refreshes:0};
  // The Site serializes this function into the owner's page. Give the serialized
  // version isolated DOM, clipboard and share fakes. No external actions.
  const panel=new Function("document","location","navigator","return ("+identityPanel.toString()+")")(doc,location,nav);
  const cleanup=panel({parent,identity,valid:()=>state.valid,refresh:async()=>state.refreshes++,
    add:(root,...args)=>{const child=element(...args);root.append(child);return child;},
    call:async(action,params)=>{calls.push([action,params]);return respond(action,params);}
  });
  const all=(n=parent)=>[n,...n.children.flatMap(all)];
  const get=label=>all().find(n=>n.tag==="button" && n.textContent===label);
  const click=label=>{const button=get(label);assert.ok(button,label);return button.click();};
  const css=cls=>all().find(n=>n.className===cls);
  const text=()=>all().map(n=>n.textContent).join(" ");
  const checkbox=()=>all().find(n=>n.type==="checkbox");
  return {doc,handlers,clicks,state,calls,copied,shared,nav,cleanup,all,get,click,css,text,checkbox};
}

const active={invite:{active:true,singleUse:false,revision:prior,pending:false}};
const address={enabled:true,revision:profileRevision};
const addressText="Connect my Dot to "+origin;
const settle=()=>new Promise(resolve=>setImmediate(resolve));
function readLink(action,args){
  assert.equal(action,"invite_link");
  assert.deepEqual(args,{revision:prior});
  return {url,revision:prior};
}

test("address invitations copy and share exactly one Site origin without touching the private link",async()=>{
  for(const state of [active,{name:null,avatar:null,profilePaused:true,profileRevision:"none"},
    {invite:{...active.invite,singleUse:true}},{invite:{...active.invite,active:false,pending:true,singleUse:true}}]){
    const ui=mount({...state,address},readLink);
    await ui.click("Copy invitation");
    await ui.click("Share");
    assert.deepEqual(ui.copied,[addressText]);
    assert.deepEqual(ui.shared,[{text:addressText}]);
    assert.deepEqual(ui.calls,[]);
    assert.ok(!ui.text().includes(origin));
    ui.nav.clipboard=undefined;
    await ui.click("Copy invitation");
    const field=ui.css("dot-url");
    assert.equal(field.value,addressText);
    assert.equal(field["aria-label"],"Site address invitation");
    assert.ok(field.selected && field.readOnly && field.focused);
    ui.doc.hide();
    assert.equal(field.value,"");
  }
  for(const source of ["null",origin.replace("https:","http:"),origin+"/admin",origin+"?q",origin+"#key","https://name@host.invalid"]){
    const ui=mount({...active,address},readLink,source);
    await ui.click("Copy invitation");
    await ui.click("Share");
    assert.deepEqual([ui.calls,ui.copied,ui.shared],[[],[],[]]);
  }
});

test("only an active owner-approved identity handle adds a path to copy and share",async()=>{
  const handle="20000000-0000-4000-9000-000000000001";
  const text=addressText+"/i/"+handle;
  const ui=mount({...active,address:{...address,handle}},readLink);
  await ui.click("Copy invitation");
  await ui.click("Share");
  assert.deepEqual(ui.copied,[text]);
  assert.deepEqual(ui.shared,[{text}]);
  assert.deepEqual(ui.calls,[]);
  assert.ok(!ui.text().includes(handle));
  ui.click("…");ui.click("Address requests · On");
  assert.match(ui.text(),/identity link will stop working/);
  assert.match(ui.text(),/Private links and existing connections stay unchanged/);
  ui.click("Cancel");
  await ui.click("Copy private link");
  assert.deepEqual(ui.copied,[text,url]);
  ui.nav.clipboard=undefined;
  await ui.click("Copy invitation");
  const field=ui.css("dot-url");
  assert.equal(field.value,text);
  ui.doc.hide();
  assert.equal(field.value,"");
  for(const invalid of [null,{},url,handle+"?x",handle+"#x",handle+"/other",handle.replace("-4","-1")]){
    const other=mount({...active,address:{...address,handle:invalid}},readLink);
    await other.click("Copy invitation");
    await other.click("Share");
    assert.deepEqual(other.copied,[addressText]);
    assert.deepEqual(other.shared,[{text:addressText}]);
    assert.deepEqual(other.calls,[]);
  }
  const disabled=mount({...active,address:{...address,handle,enabled:false}},readLink);
  await disabled.click("Copy invitation");
  assert.deepEqual(disabled.copied,[invitation(url)]);
});

test("a public display shares only the Site address even with a legacy handle",async()=>{
  const ui=mount({...active,address:{...address,publicHome:true,label:"Casey",handle:prior}},readLink);
  await ui.click("Copy invitation");
  await ui.click("Share");
  assert.deepEqual(ui.copied,[addressText]);
  assert.deepEqual(ui.shared,[{text:addressText}]);
  assert.deepEqual(ui.calls,[]);
  ui.click("…");ui.click("Address requests · On");
  assert.match(ui.text(),/removes your public display/);
});

test("private links remain a deliberate menu action and never override address sharing",async()=>{
  const ui=mount({...active,address},readLink);
  ui.click("…");
  assert.deepEqual(ui.css("dot-menu").children.map(n=>n.textContent),
    ["Address requests · On","Copy private link","Reset link","Revoke link","Clear profile"]);
  assert.deepEqual(ui.calls,[]);
  await ui.click("Copy private link");
  await ui.click("Copy invitation");
  await ui.click("Share");
  assert.deepEqual(ui.calls,[["invite_link",{revision:prior}]]);
  assert.deepEqual(ui.copied,[url,addressText]);
  assert.deepEqual(ui.shared,[{text:addressText}]);
  ui.click("…");
  ui.click("Clear profile");
  assert.match(ui.text(),/Address requests stay on/);
  const fresh=mount({address});
  fresh.click("…");
  fresh.click("Create private link");
  assert.match(fresh.text(),/Link previews show/);
  assert.deepEqual(fresh.calls,[]);
  await fresh.click("Create link");
  await fresh.click("Copy invitation");
  fresh.click("…");
  await fresh.click("Copy private link");
  assert.deepEqual(fresh.copied,[addressText,url]);
  assert.deepEqual(fresh.calls,[["invite_create",{singleUse:false,replace:false}]]);
  const legacy=mount({...active,address},()=>({revision:prior,unavailable:true}));
  legacy.click("…");
  await legacy.click("Copy private link");
  assert.match(legacy.text(),/earlier private link still works/);
  await legacy.click("Copy invitation");
  assert.deepEqual(legacy.copied,[addressText]);
});

test("changing address requests is a reviewed revision-fenced owner choice, independent of private links",async()=>{
  for(const enabled of [false,true]){
    const setting=enabled?address:{enabled:false,revision:"none"};
    const ui=mount({...active,address:setting},()=>({enabled:!enabled,revision}));
    const item=enabled?"Address requests · On":"Address requests · Off";
    const save=enabled?"Turn off":"Turn on";
    ui.click("…");ui.click(item);
    assert.match(ui.text(),enabled?/cancels pending requests made through your Site address/:
      /Anyone with your Site address can request a connection. Both owners must approve before messaging/);
    assert.match(ui.text(),/Private links and existing connections stay unchanged/);
    const stale=ui.get(save);
    ui.click("Cancel");
    await stale.click();
    assert.deepEqual(ui.calls,[]);
    ui.click(item);
    const confirm=ui.get(save);
    await Promise.all([confirm.click(),confirm.click()]);
    assert.deepEqual(ui.calls,[["set_address",{enabled:!enabled,revision:setting.revision}]]);
    assert.equal(ui.state.refreshes,1);
    assert.deepEqual([ui.copied,ui.shared],[[],[]]);
  }
  const disabled={enabled:false,revision:"none"};
  const legacy=mount({...active,address:disabled},readLink);
  assert.match(legacy.text(),/Private link/);
  await legacy.click("Copy invitation");
  assert.deepEqual(legacy.copied,[invitation(url)]);
  const fresh=mount({address:disabled,name:null,avatar:null,profileRevision:"none"});
  assert.equal(fresh.get("Copy invitation"),undefined);
  fresh.click("Allow address requests");
  assert.ok(fresh.get("Turn on"));
  assert.deepEqual(fresh.calls,[]);
});

test("uncertain or superseded address edits cannot trigger sharing or update an expired view",async()=>{
  for(const response of [null,{enabled:false,revision:address.revision},{enabled:true,revision},{enabled:false,revision:url}]){
    const ui=mount({...active,address},()=>response);
    ui.click("…");ui.click("Address requests · On");
    const save=ui.get("Turn off");
    await save.click();
    assert.match(ui.text(),/Change unconfirmed/);
    assert.ok(!ui.text().includes(url) && !ui.get("Copy invitation"));
    await save.click();
    assert.equal(ui.calls.length,1);
    assert.equal(ui.state.refreshes,0);
  }
  for(const invalid of [null,{enabled:"yes",revision},{enabled:true,revision:"bad"},{enabled:true,revision:"none"}]){
    const ui=mount({...active,address:invalid});
    assert.ok(!ui.get("Copy invitation") && ui.get("…").disabled);
  }
  const pending=Promise.withResolvers(),ui=mount({...active,address},()=>pending.promise);
  const staleCopy=ui.get("Copy invitation");
  ui.click("…");ui.click("Address requests · On");
  const save=ui.click("Turn off");
  ui.doc.hide();
  pending.resolve({enabled:false,revision});
  await save;await staleCopy.click();
  assert.equal(ui.state.refreshes,0);
  assert.deepEqual(ui.copied,[]);
});

test("missing, malformed and paused profiles have no prompt or manual setup form",async()=>{
  for(const profilePaused of [false,true]){
    for(const blank of [{name:null},{avatar:null},{avatar:"https://invalid.example/a.png"}]){
      const ui=mount({...blank,profilePaused,profileRevision:null});
      assert.ok(!ui.all().some(n=>n.tag==="img"));
      assert.match(ui.text(),profilePaused?/Profile sync paused/:/Profile setup incomplete/);
      assert.equal(ui.get("Create link"),undefined);
      if(!ui.get("…").hidden)ui.click("…");
      assert.ok(!ui.all().some(n=>["input","textarea","a","form"].includes(n.tag)));
      assert.doesNotMatch(ui.text(),/Copy prompt|Sync with my Dot|Single-use link|Edit profile/);
      assert.deepEqual(ui.copied,[]);
      assert.deepEqual(ui.shared,[]);
      assert.deepEqual(ui.calls,[]);
    }
  }
  assert.equal(mount({invite:null}).cleanup,undefined);
});

test("identity header shows only the local avatar and name and no secret on load",async()=>{
  const untrusted=mount({name:"<img src=x>",avatar:"https://invalid.example/a.png",pending:2});
  assert.equal(untrusted.all().find(n=>n.tag==="bdi").textContent,"<img src=x>");
  assert.ok(!untrusted.all().some(n=>n.tag==="img"));
  assert.match(untrusted.text(),/2 pending requests/);
  assert.doesNotMatch(inviteStyles,/url\(|@import/);
  const ui=mount({...active,name:"Silver Maple",avatar},readLink);
  await settle();
  assert.equal(ui.all().find(n=>n.tag==="img").src,"data:image/png;base64,"+avatar);
  assert.equal(ui.all().filter(n=>n.tag==="h1").length,1);
  assert.equal(ui.all().find(n=>n.tag==="bdi").textContent,"Silver Maple");
  assert.equal(ui.get("…")["aria-label"],"Manage invitation and profile");
  ui.click("…");
  assert.deepEqual(ui.calls,[]);
  assert.deepEqual(ui.shared,[]);
  assert.equal(ui.css("dot-url"),undefined);
  ui.click("…");
  assert.equal(ui.css("dot-url"),undefined);
  assert.equal(mount({name:"Silver Maple",avatar:null}).css("dot-face").textContent,"SM");
});

test("the anchored menu supports keyboard navigation, light dismissal and stale-action cleanup",()=>{
  const ui=mount(active), trigger=ui.get("…"), menu=ui.css("dot-menu");
  const key=(key,target=trigger,shiftKey=false)=>{
    let prevented=false;
    for(const node of ui.all())node.focused=false;
    ui.css("dot-options").onkeydown({key,target,shiftKey,preventDefault(){prevented=true;}});
    return prevented;
  };
  assert.equal(trigger["aria-haspopup"],"menu");
  assert.equal(trigger["aria-controls"],menu.id);
  assert.equal(menu.role,"menu");
  assert.equal(menu.hidden,true);
  assert.ok(key("ArrowDown"));
  assert.equal(trigger["aria-expanded"],"true");
  assert.equal(menu.hidden,false);
  assert.ok(ui.get("Copy invitation"));
  const [linkOnly,reset,revoke,clear]=menu.children;
  assert.deepEqual(menu.children.map(n=>n.textContent),["Copy link only","Reset link","Revoke link","Clear profile"]);
  assert.ok(menu.children.every(item=>item.role==="menuitem" && item.tabIndex===-1));
  assert.ok(linkOnly.focused);
  assert.ok(key("ArrowDown",linkOnly) && reset.focused);
  assert.ok(key("ArrowDown",reset) && revoke.focused);
  assert.ok(key("End",revoke) && clear.focused);
  assert.ok(key("ArrowDown",clear) && linkOnly.focused);
  assert.ok(key("ArrowUp",linkOnly) && clear.focused);
  assert.ok(key("Home",clear) && linkOnly.focused);
  assert.ok(key("Escape",linkOnly) && trigger.focused);
  assert.equal(trigger["aria-expanded"],"false");
  assert.equal(menu.hidden,true);
  assert.equal(ui.clicks.size,0);
  assert.ok(key("ArrowUp") && ui.get("Clear profile").focused);
  clear.click();
  linkOnly.click();
  assert.ok(!ui.get("Confirm removal"));
  assert.equal(key("Tab",ui.get("Clear profile")),false);
  assert.equal(menu.hidden,true);
  ui.click("…");
  ui.doc.click(ui.get("Revoke link"));
  assert.equal(menu.hidden,false);
  const copy=ui.get("Copy invitation");
  ui.doc.click(copy);
  assert.equal(menu.hidden,true);
  assert.equal(ui.get("Copy invitation"),copy);
  assert.equal(ui.clicks.size,0);
  ui.click("…");
  assert.equal(ui.clicks.size,1);
  ui.doc.hide();
  assert.equal(ui.clicks.size,0);
  assert.deepEqual(ui.calls,[]);
});

test("one click creates a reusable link, with explicit Copy and native Share only",async()=>{
  const ui=mount();
  assert.match(ui.text(),/Link previews show/);
  assert.equal(ui.checkbox(),undefined);
  assert.equal(ui.get("Single-use link"),undefined);
  assert.doesNotMatch(ui.text(),/Reload|Refresh|Reset|Revoke|Edit profile/);
  assert.deepEqual(ui.calls,[]);
  const create=ui.get("Create link");
  await Promise.all([create.click(),create.click()]);
  assert.deepEqual(ui.calls,[["invite_create",{singleUse:false,replace:false}]]);
  assert.equal(ui.css("dot-url"),undefined);
  assert.equal(ui.text().includes(url),false);
  assert.equal(ui.get("Create link"),undefined);
  assert.equal(ui.get("Reset link"),undefined);
  assert.deepEqual(ui.copied,[]);
  assert.deepEqual(ui.shared,[]);
  await ui.click("Copy invitation");
  assert.match(ui.text(),/Invitation copied\./);
  await ui.click("Share");
  assert.deepEqual(ui.copied,[invitation(url)]);
  assert.deepEqual(ui.shared,[{text:invitation(url)}]);
  ui.nav.clipboard=undefined;
  await ui.click("Copy invitation");
  const field=ui.css("dot-url");
  assert.equal(field.tag,"textarea");
  assert.equal(field.value,invitation(url));
  assert.equal(field["aria-label"],"Private invitation");
  assert.equal(field.readOnly,true);
  assert.equal(field.autocomplete,"off");
  assert.ok(field.selected);
  assert.match(ui.text(),/Select and copy/);
  const old=ui.get("Share");
  ui.click("…");
  assert.equal(field.value,"");
  await old.click();
  assert.equal(ui.shared.length,1);
  ui.click("…");
  assert.equal(ui.css("dot-url"),undefined);
  assert.ok(ui.get("Copy invitation"));
  const fallback=mount({},()=>({url,revision}),origin,{noShare:true});
  await fallback.click("Create link");
  assert.equal(fallback.get("Share"),undefined);
  assert.ok(fallback.get("Copy invitation"));
});

test("owner can copy just the complete URL or share one plain-text invite without profile or setup links",async()=>{
  for(const saved of [url,legacyURL]){
    const ui=mount({...active,name:"Synthetic Owner https://untrusted.example"},()=>({url:saved,revision:prior}));
    assert.equal(ui.get("Copy link only"),undefined);
    ui.click("…");
    assert.deepEqual(ui.calls,[]);
    await ui.click("Copy link only");
    assert.deepEqual(ui.calls,[["invite_link",{revision:prior}]]);
    assert.deepEqual(ui.copied,[saved]);
    assert.equal(ui.css("dot-menu").hidden,true);
    assert.match(ui.text(),/Link copied\./);
    assert.deepEqual(ui.shared,[]);
    await ui.click("Share");
    await ui.click("Copy invitation");
    const text=ui.copied.at(-1);
    assert.equal(text,invitation(saved));
    assert.deepEqual(ui.shared,[{text}]);
    assert.equal(text.split("\n").at(-1),saved);
    assert.equal(text.match(/https?:\/\//g).length,1);
    assert.ok(!ui.text().includes(saved));
    assert.equal(ui.css("dot-url"),undefined);
  }
});

test("blocked clipboard selects exactly the chosen payload and clears it on change or retry",async()=>{
  const ui=mount({...active,invite:{...active.invite,singleUse:true}},readLink);
  const clipboard=ui.nav.clipboard;
  ui.nav.clipboard=undefined;
  ui.click("…");
  await ui.click("Copy link only");
  const first=ui.css("dot-url");
  assert.equal(first.value,url);
  assert.ok(first.readOnly && first.selected && first.focused);
  assert.equal(first["aria-label"],"Single-use invitation link");
  assert.match(ui.text(),/Select and copy the link above/);
  await ui.click("Copy invitation");
  const second=ui.css("dot-url");
  assert.equal(first.value,"");
  assert.equal(second.value,invitation(url));
  assert.equal(second.translate,"no");
  assert.match(ui.text(),/Select and copy the invitation above/);
  ui.nav.clipboard=clipboard;
  await ui.click("Copy invitation");
  assert.deepEqual(ui.copied,[invitation(url)]);
  assert.equal(second.value,"");
  assert.equal(ui.css("dot-url"),undefined);
  assert.ok(!ui.text().includes(url));
});

test("an in-flight clipboard operation cannot race another write or expose a late fallback",async()=>{
  for(const expired of [true,false]){
    const ui=mount(active,readLink);
    const write=Promise.withResolvers();
    ui.nav.clipboard.writeText=value=>{ui.copied.push(value);return write.promise;};
    ui.click("…");
    const pending=ui.click("Copy link only");
    await settle();
    await ui.click("Copy invitation");
    await ui.click("Share");
    assert.deepEqual(ui.copied,[url]);
    assert.deepEqual(ui.shared,[]);
    if(expired)ui.doc.hide();
    write.reject(Error(url));
    await pending;
    if(expired)assert.equal(ui.css("dot-url"),undefined);
    else assert.equal(ui.css("dot-url").value,url);
    assert.ok(!ui.text().includes(url));
  }
});

test("a link-only lookup cannot outlive the signed-in view",async()=>{
  const lookup=Promise.withResolvers(),ui=mount(active,()=>lookup.promise);
  ui.click("…");
  const pending=ui.click("Copy link only");
  ui.cleanup();
  lookup.resolve({url,revision:prior});
  await pending;
  assert.deepEqual(ui.copied,[]);
  assert.deepEqual(ui.shared,[]);
  assert.equal(ui.css("dot-url"),undefined);
});

test("returning authenticated owner gets one recoverable link, never writes a new one",async()=>{
  for(const saved of [url,legacyURL]){
    const ui=mount(active,()=>({url:saved,revision:prior}));
    await settle();
    assert.deepEqual(ui.calls,[]);
    assert.equal(ui.css("dot-url"),undefined);
    assert.ok(ui.get("Copy invitation"));
    assert.ok(!ui.all().some(n=>n.href || n.tag==="a" || n.tag==="textarea" || n.tag==="form"));
    assert.deepEqual(ui.copied,[]);
    assert.deepEqual(ui.shared,[]);
    assert.doesNotMatch(identityPanel.toString(),/localStorage|sessionStorage|document\.cookie|history\.|location\.href/);
    ui.nav.share=async()=>{throw Object.assign(Error(saved),{name:"AbortError"});};
    await ui.click("Share");
    assert.ok(!ui.text().includes(saved));
    assert.doesNotMatch(ui.text(),/Use Copy/);
    ui.nav.share=async()=>{throw Error(saved);};
    await ui.click("Share");
    assert.match(ui.text(),/Use Copy/);
    assert.ok(!ui.text().includes(saved));
    assert.equal(ui.calls.length,1);
    assert.deepEqual(ui.calls,[["invite_link",{revision:prior}]]);
    await ui.click("Copy invitation");
    assert.deepEqual(ui.copied,[invitation(saved)]);
    assert.match(ui.text(),/Invitation copied\./);
  }
});

test("legacy digest-only link remains valid until an explicit confirmed reset",async()=>{
  const ui=mount(active,op=>op==="invite_link"?{unavailable:true,revision:prior}:{url,revision});
  await settle();
  await ui.click("Copy invitation");
  assert.match(ui.text(),/earlier link still works/);
  assert.ok(!ui.css("dot-url") && !ui.get("Create link") && !ui.get("Copy invitation"));
  ui.click("…");
  assert.equal(ui.get("Copy link only"),undefined);
  ui.click("Reset link");
  const stale=ui.get("Replace link");
  ui.click("Cancel");
  await stale.click();
  assert.deepEqual(ui.calls,[["invite_link",{revision:prior}]]);
  ui.click("…");
  ui.click("Reset link");
  assert.match(ui.text(),/old link will stop working immediately/);
  await ui.click("Replace link");
  assert.deepEqual(ui.calls[1],["invite_create",{replace:true,singleUse:false,revision:prior}]);
  assert.equal(ui.css("dot-url"),undefined);
  assert.ok(ui.get("Copy invitation"));
});

test("optional single-use links are under the menu and require deliberate replacement or revocation",async()=>{
  const ui=mount({},op=>op==="invite_revoke"?{revoked:true}:{url,revision});
  ui.click("…");
  ui.click("Single-use link");
  assert.equal(ui.calls.length,0);
  await ui.click("Create single-use link");
  assert.deepEqual(ui.calls,[["invite_create",{replace:false,singleUse:true}]]);
  ui.nav.clipboard=undefined;
  await ui.click("Copy invitation");
  const first=ui.css("dot-url");
  assert.equal(first["aria-label"],"Single-use invitation");
  ui.click("…");
  ui.click("Reset link");
  assert.ok(ui.checkbox().checked);
  assert.match(ui.text(),/cancels all pending requests/);
  ui.click("Cancel");
  assert.equal(ui.css("dot-url"),undefined);
  assert.ok(ui.get("Copy invitation"));
  ui.click("…");
  ui.click("Revoke link");
  assert.equal(first.value,"");
  assert.match(ui.text(),/Existing connections stay open/);
  ui.click("Cancel");
  assert.equal(ui.calls.length,1);
  assert.equal(ui.css("dot-url"),undefined);
  assert.ok(ui.get("Copy invitation"));
  ui.click("…");
  ui.click("Revoke link");
  await ui.click("Confirm revocation");
  assert.deepEqual(ui.calls[1],["invite_revoke",{revision}]);
  assert.match(ui.text(),/Invite link revoked/);
  assert.ok(ui.get("Create link"));
  assert.equal(ui.css("dot-url"),undefined);
});

test("clear fences the latest link and profile including legacy, pending, new and revoked links",async()=>{
  for(const scope of ["legacy",profileRevision]){
    for(const link of ["none","active","pending","fresh","revoked"]){
      const initial=["active","pending","revoked"].includes(link);
      const invite={active:initial && link!=="pending",singleUse:link==="pending",
        revision:initial?prior:null,pending:link==="pending"};
      const ui=mount({avatar,profileRevision:scope,invite,pending:invite.pending?1:0},op=>
        op==="invite_link"?{url,revision:prior}:op==="invite_create"?{url,revision}:
        op==="invite_revoke"?{revoked:true}:{cleared:true});
      await settle();
      if(link==="fresh")await ui.click("Create link");
      if(link==="revoked"){
        ui.click("…");
        ui.click("Revoke link");
        await ui.click("Confirm revocation");
      }
      const calls=ui.calls.length;
      ui.click("…");
      ui.click("Clear profile");
      assert.match(ui.text(),/disables the current invite link and cancels all pending requests/);
      assert.match(ui.text(),/Existing connections stay open/);
      const stale=ui.get("Confirm removal");
      ui.click("Cancel");
      await stale.click();
      assert.equal(ui.calls.length,calls);
      ui.click("Clear profile");
      const confirm=ui.get("Confirm removal");
      await Promise.all([confirm.click(),confirm.click()]);
      assert.equal(ui.state.refreshes,1);
      assert.deepEqual(ui.calls.slice(calls),[["profile_clear",{revision:scope,inviteRevision:
        link==="fresh"?revision:link==="active"||link==="pending"?prior:null}]]);
      assert.ok(!ui.all().some(n=>n.tag==="img" || n.tag==="input"));
      assert.doesNotMatch(ui.text(),/Cedar|pending request/);
      assert.equal(ui.handlers.size,0);
    }
  }
});

test("malformed or unconfirmed clears cannot be retried or leak any error details",async()=>{
  for(const malformed of [null,undefined,42,"bad",url]){
    const bad=mount({profileRevision:malformed});
    bad.click("…");
    assert.equal(bad.get("Clear profile"),undefined);
    assert.deepEqual(bad.calls,[]);
  }
  for(const failure of [()=>{throw Error(url);},()=>({cleared:false}),()=>({})]){
    const ui=mount({},failure);
    ui.click("…");
    ui.click("Clear profile");
    const old=ui.get("Confirm removal");
    await old.click();
    assert.match(ui.text(),/Removal unconfirmed/);
    assert.ok(!ui.text().includes(url));
    assert.equal(ui.get("…").disabled,true);
    await old.click();
    assert.equal(ui.calls.length,1);
  }
});

test("hidden, stale and superseded views cannot clear profiles or use the clipboard",async()=>{
  for(const expire of [ui=>ui.cleanup(),ui=>{ui.state.valid=false;},ui=>ui.doc.hide(),ui=>ui.click("…")]){
    const ui=mount({...active,avatar});
    const copy=ui.get("Copy invitation");
    ui.click("…");
    ui.click("Clear profile");
    const confirm=ui.get("Confirm removal");
    expire(ui);
    await copy.click();
    await confirm.click();
    assert.deepEqual(ui.copied,[]);
    assert.deepEqual(ui.calls,[]);
    assert.equal(ui.state.refreshes,0);
  }
});

test("only authenticated foreground views request links, clear on hide and discard late results",async()=>{
  for(const state of [{valid:false},{hidden:true}]){
    const ui=mount(active,readLink,origin,state);
    assert.deepEqual(ui.calls,[]);
    assert.equal(ui.css("dot-face"),undefined);
  }
  for(const expire of [ui=>ui.cleanup(),ui=>{ui.state.valid=false;},ui=>ui.doc.hide()]){
    for(const existing of [false,true]){
      let resolve;
      const ui=mount(existing?active:{},()=>new Promise(r=>{resolve=r;}));
      const pending=existing?ui.click("Copy invitation"):ui.click("Create link");
      expire(ui);
      resolve({url,revision:existing?prior:revision});
      await pending;await settle();
      assert.equal(ui.css("dot-url"),undefined);
      assert.deepEqual(ui.copied,[]);
    }
  }
  for(const expire of [ui=>ui.cleanup(),ui=>ui.doc.hide()]){
    const ui=mount(active,readLink);
    await settle();
    ui.nav.clipboard=undefined;
    await ui.click("Copy invitation");
    const old=ui.css("dot-url"),copy=ui.get("Copy invitation"),share=ui.get("Share");
    expire(ui);
    assert.equal(old.value,"");
    assert.equal(ui.handlers.size,0);
    await copy.click();
    await share.click();
    assert.deepEqual(ui.copied,[]);
    assert.deepEqual(ui.shared,[]);
    assert.ok(!ui.css("dot-url"));
  }
});

test("consumed links stay manageable without lookups and warn before canceling a pending request",async()=>{
  for(const replace of [true,false]){
    const ui=mount({pending:1,invite:{active:false,singleUse:true,revision:prior,pending:true}},
      ()=>replace?{url,revision}:{revoked:true});
    assert.match(ui.text(),/Single-use link used/);
    assert.match(ui.text(),/review the pending request/);
    assert.equal(ui.get("Copy invitation"),undefined);
    ui.click("…");
    assert.equal(ui.get("Copy link only"),undefined);
    ui.click(replace?"Reset link":"Revoke link");
    assert.match(ui.text(),/cancels all pending requests/);
    assert.match(ui.text(),/Existing connections stay open/);
    assert.deepEqual(ui.calls,[]);
    await ui.click(replace?"Replace link":"Confirm revocation");
    assert.deepEqual(ui.calls,[replace?["invite_create",{singleUse:true,replace:true,revision:prior}]:
      ["invite_revoke",{revision:prior}]]);
    assert.doesNotMatch(ui.text(),/pending request/);
    if(replace){await ui.click("Copy invitation");assert.deepEqual(ui.copied,[invitation(url)]);}
    else assert.ok(ui.get("Create link"));
  }
});

test("invalid URLs and uncertain writes fail closed without exposing the response",async()=>{
  for(const bad of [url.replace(origin,origin+".example"),legacyURL.replace("/invite#","/invite?"),
    url.replace("invite","other"),url.slice(0,-1),url+"?other",url.replace("xxx","x x"),url.replace("https","http"),
    url.replace("/invite/","/invite//"),url.replace("#","/other#"),url.replace("#","?#"),
    url.replace("xxx","x%2Fx"),url.replace("#","x#"),url.replace("#x","#"),url+"\n"]){
    for(const existing of [false,true]){
      const ui=mount(existing?active:{},()=>({url:bad,revision:existing?prior:revision}),
        bad.startsWith("http:")?origin.replace("https","http"):origin);
      await ui.click(existing?"Copy invitation":"Create link");
      await settle();
      assert.ok(ui.get("…").disabled);
      assert.equal(ui.css("dot-url"),undefined);
      assert.ok(!ui.text().includes(bad));
      assert.deepEqual(ui.copied,[]);
      assert.deepEqual(ui.shared,[]);
    }
  }
  const ui=mount(active,op=>{if(op==="invite_link")return {url,revision:prior};throw Error(url);});
  await settle();
  ui.click("…");
  ui.click("Revoke link");
  await ui.click("Confirm revocation");
  assert.match(ui.text(),/Revocation unconfirmed/);
  assert.ok(!ui.text().includes(url));
  assert.equal(ui.get("…").disabled,true);
});

test("a stale revision cannot reveal, replace or replay the wrong link",async()=>{
  for(const bad of [undefined,42,"not-a-uuid",revision]){
    const ui=mount(active,()=>({url,revision:bad}));
    await ui.click("Copy invitation");
    await settle();
    assert.equal(ui.css("dot-url"),undefined);
    assert.ok(ui.get("…").disabled);
    assert.deepEqual(ui.calls,[["invite_link",{revision:prior}]]);
  }
  for(const bad of [null,undefined,42,url]){
    const ui=mount({invite:{active:true,revision:bad}});
    assert.equal(ui.get("…").disabled,true);
    assert.deepEqual(ui.calls,[]);
  }
  for(const failure of [()=>{throw Error(url);},()=>({revision:prior,url,unavailable:true})]){
    const ui=mount(active,failure);
    await ui.click("Copy invitation");
    await settle();
    ui.click("…");
    assert.equal(ui.get("Revoke link"),undefined);
    assert.equal(ui.css("dot-url"),undefined);
    assert.ok(!ui.text().includes(url));
  }
  let current=prior;
  const replace=(op,args)=>{
    if(op==="invite_link")return {url,revision:prior};
    if(args.revision!==current)throw Error("invite_changed");
    current=revision;
    return {url,revision};
  };
  const first=mount(active,replace),stale=mount(active,replace);
  await settle();
  for(const ui of [first,stale]){
    ui.click("…");ui.click("Reset link");
    await ui.click("Replace link");
  }
  await first.click("Copy invitation");
  assert.deepEqual(first.copied,[invitation(url)]);
  assert.equal(stale.css("dot-url"),undefined);
  assert.ok(stale.get("…").disabled);
  assert.deepEqual(stale.calls.at(-1),["invite_create",{singleUse:false,replace:true,revision:prior}]);
  for(const bad of [undefined,42,"not-a-uuid",prior]){
    const ui=mount(active,op=>op==="invite_link"?{url,revision:prior}:{url,revision:bad});
    await settle();
    ui.click("…");ui.click("Reset link");
    await ui.click("Replace link");
    assert.equal(ui.css("dot-url"),undefined);
    assert.ok(ui.get("…").disabled);
  }
});
