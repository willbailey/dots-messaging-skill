import test from "node:test";
import assert from "node:assert/strict";
import { identityPanel, inviteStyles } from "../dot-messaging/assets/site/src/inviteui.mjs";

const origin="https://dot.synthetic.chatgpt.site";
const url=origin+"/invite#"+"x".repeat(43)+"."+"3".repeat(64);
const revision="10000000-0000-4000-8000-000000000001";
const prior="10000000-0000-4000-8000-000000000002";
const avatar="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

function element(tag,textContent="",className=""){
  return {tag,textContent,className,children:[],
    append(child){this.children.push(child);},
    replaceChildren(...children){this.children=children;},
    set innerHTML(value){assert.fail("Use plain text for all identity fields");},
    setAttribute(key,value){this[key]=value;},
    focus(){this.focused=true;}, select(){this.selected=true;},
    click(){return this.onclick();}
  };
}
function mount(overrides={},respond=()=>({url,revision}),siteOrigin=origin){
  const parent=element("main"), doc={hidden:false}, location=Object.freeze({origin:siteOrigin});
  const identity={name:"Cedar",avatar:null,invite:{active:false,singleUse:false,revision:null,pending:false},...overrides};
  const calls=[], copied=[], shared=[];
  const nav={clipboard:{writeText:async value=>copied.push(value)},share:async value=>shared.push(value)};
  const state={valid:true,refreshes:0};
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
  return {doc,state,calls,copied,shared,nav,cleanup,all,get,click,css,text,checkbox};
}

test("owner profile starts empty, asks for a name, and renders pending requests as local guidance",async()=>{
  const ui=mount({name:null,pending:2});
  assert.equal(ui.css("dot-face").textContent,"••");
  assert.match(ui.text(),/2 pending requests\. Ask your Dot to review pending requests/);
  ui.click("Invite");
  assert.match(ui.text(),/Only people with a valid invite link/);
  assert.equal(ui.get("Create link"),undefined);
  const input=ui.css("dot-name");
  for(const value of ["   ","n".repeat(49),"Bir\u202ech"]){
    input.value=value;
    await ui.click("Save profile");
    assert.match(ui.text(),/Enter a Dot name/);
  }
  assert.deepEqual(ui.calls,[]);
  input.value="  Cedar  ";
  await ui.click("Save profile");
  assert.deepEqual(ui.calls,[["dot_profile",{name:"Cedar"}]]);
  assert.equal(ui.state.refreshes,1);
  assert.equal(mount({invite:null}).cleanup,undefined);
});

test("profile fields are inert, avatars stay local and edits distinguish preserve, clear and upload",async()=>{
  const hidden=mount({name:"<img src=x>",avatar:"https://invalid.example/a.png"});
  assert.equal(hidden.all().find(n=>n.tag==="bdi").textContent,"<img src=x>");
  assert.ok(!hidden.all().some(n=>n.tag==="img"));
  assert.doesNotMatch(inviteStyles,/url\(|@import/);
  for(const remove of [false,true]){
    const ui=mount({avatar});
    assert.equal(ui.all().find(n=>n.tag==="img").src,"data:image/png;base64,"+avatar);
    ui.click("Edit profile");
    ui.css("dot-name").value="Birch";
    ui.checkbox().checked=remove;
    ui.checkbox().onchange();
    assert.equal(ui.css("dot-upload").disabled,remove);
    await ui.click("Save profile");
    assert.deepEqual(ui.calls,[["dot_profile",remove?{name:"Birch",avatar:null}:{name:"Birch"}]]);
  }
  const ui=mount();
  ui.click("Edit profile");
  const bytes=Uint8Array.from(Buffer.from(avatar,"base64"));
  const sample={type:"image/png",size:bytes.length,arrayBuffer:async()=>bytes.buffer};
  for(const file of [{...sample,size:262145},{...sample,type:"image/svg+xml"},
    {...sample,arrayBuffer:async()=>new Uint8Array(bytes.length).buffer}]){
    ui.css("dot-upload").files=[file];
    await ui.click("Save profile");
    assert.match(ui.text(),/Choose a PNG file/);
    assert.deepEqual(ui.calls,[]);
  }
  ui.css("dot-upload").files=[sample];
  await ui.click("Save profile");
  assert.deepEqual(ui.calls,[["dot_profile",{name:"Cedar",avatar}]]);
});

test("reusable invite generated once on request, copied and shared only on click, then forgotten",async()=>{
  const ui=mount();
  ui.click("Invite");
  assert.match(ui.text(),/Both owners still approve messaging/);
  assert.equal(ui.checkbox().checked,false);
  assert.deepEqual(ui.calls,[]);
  const create=ui.get("Create link");
  await Promise.all([create.click(),create.click()]);
  assert.deepEqual(ui.calls,[["invite_create",{singleUse:false,replace:false}]]);
  const field=ui.css("dot-url");
  assert.equal(field.value,url);
  assert.equal(field.readOnly,true);
  assert.equal(ui.text().includes(url),false);
  assert.deepEqual(ui.copied,[]);
  assert.deepEqual(ui.shared,[]);
  await ui.click("Copy link");
  await ui.click("Share…");
  assert.deepEqual(ui.copied,[url]);
  assert.deepEqual(ui.shared,[{url}]);
  ui.nav.clipboard=undefined;
  await ui.click("Copy link");
  assert.ok(field.selected);
  assert.match(ui.text(),/Select and copy/);
  const old=ui.get("Share…");
  ui.click("Done");
  assert.equal(field.value,"");
  ui.click("Manage invite");
  assert.match(ui.text(),/Only a digest is stored/);
  assert.equal(ui.css("dot-url"),undefined);
  await old.click();
  assert.equal(ui.shared.length,1);
});

test("an active invite requires deliberate replacement or revocation and can be set to single use",async()=>{
  const ui=mount({invite:{active:true,singleUse:false,revision:prior,pending:false}},action=>action==="invite_revoke"?{revoked:true}:{url,revision});
  ui.click("Manage invite");
  assert.equal(ui.css("dot-url"),undefined);
  ui.click("Reset link");
  assert.match(ui.text(),/old link will stop working immediately/);
  ui.click("Cancel");
  ui.click("Reset link");
  ui.checkbox().checked=true;
  assert.deepEqual(ui.calls,[]);
  await ui.click("Replace link");
  assert.match(ui.text(),/Single-use link active/);
  assert.deepEqual(ui.calls,[["invite_create",{singleUse:true,replace:true,revision:prior}]]);
  const field=ui.css("dot-url");
  ui.click("Revoke link");
  assert.equal(field.value,"");
  ui.click("Cancel");
  assert.equal(ui.calls.length,1);
  assert.equal(ui.css("dot-url").value,url);
  ui.click("Revoke link");
  await ui.click("Confirm revocation");
  assert.deepEqual(ui.calls[1],["invite_revoke",{revision}]);
  assert.match(ui.text(),/Invite link revoked/);
  assert.ok(ui.get("Invite"));
  assert.equal(ui.css("dot-url"),undefined);
});

test("only exact HTTPS same-origin invitations are shown and uncertain results require a refresh",async()=>{
  for(const bad of [url.replace(origin,origin+".example"),url.replace("/invite#","/invite?"),
    url.replace("invite","other"),url.slice(0,-1),url+"?other",url.replace("xxx","x x"),url.replace("https","http")]){
    const ui=mount({},()=>({url:bad,revision}),bad.startsWith("http:")?origin.replace("https","http"):origin);
    ui.click("Invite");
    await ui.click("Create link");
    assert.match(ui.text(),/Invite status unknown/);
    assert.equal(ui.get("Invite").disabled,true);
    ui.click("Invite");
    assert.equal(ui.get("Create link"),undefined);
    assert.equal(ui.css("dot-url"),undefined);
    assert.ok(!ui.text().includes(bad));
  }
  const ui=mount({invite:{active:true,singleUse:false,revision:prior,pending:false}},()=>{throw Error(url);});
  ui.click("Manage invite");
  ui.click("Revoke link");
  await ui.click("Confirm revocation");
  assert.match(ui.text(),/Revocation unconfirmed/);
  assert.ok(!ui.text().includes(url));
  assert.equal(ui.get("Manage invite").disabled,true);
});

test("invalidated or hidden owner pages never surface late results or stale clipboard commands",async()=>{
  for(const expire of [ui=>ui.cleanup(),ui=>{ui.state.valid=false;},ui=>{ui.doc.hidden=true;}]){
    let resolve;
    const ui=mount({},()=>new Promise(r=>{resolve=r;}));
    ui.click("Invite");
    const pending=ui.click("Create link");
    expire(ui);
    resolve({url,revision});
    await pending;
    assert.equal(ui.css("dot-url"),undefined);
    assert.deepEqual(ui.copied,[]);
  }
  const ui=mount();
  ui.click("Invite");
  await ui.click("Create link");
  const field=ui.css("dot-url"),copy=ui.get("Copy link");
  ui.cleanup();
  assert.equal(field.value,"");
  await copy.click();
  assert.deepEqual(ui.copied,[]);
});

test("consumed links stay manageable, with an explicit pending loss warning and the matching revision",async()=>{
  for(const replace of [true,false]){
    const ui=mount({pending:1,invite:{active:false,singleUse:true,revision:prior,pending:true}},
      ()=>replace?{url,revision}:{revoked:true});
    assert.match(ui.text(),/Single-use link used/);
    ui.click("Manage invite");
    assert.match(ui.text(),/review the pending request/);
    assert.equal(ui.get("Copy link"),undefined);
    ui.click(replace?"Reset link":"Revoke link");
    assert.match(ui.text(),/cancels all pending requests/);
    assert.match(ui.text(),/Existing connections stay open/);
    assert.deepEqual(ui.calls,[]);
    await ui.click(replace?"Replace link":"Confirm revocation");
    assert.deepEqual(ui.calls,[replace?["invite_create",{singleUse:true,replace:true,revision:prior}]:
      ["invite_revoke",{revision:prior}]]);
    assert.doesNotMatch(ui.text(),/pending request/);
    if(replace)assert.equal(ui.css("dot-url").value,url);
    else assert.ok(ui.get("Invite"));
  }
});

test("stale tabs cannot retry a reset against a newer invitation or publish an unversioned link",async()=>{
  const options={invite:{active:true,singleUse:false,revision:prior,pending:false}};
  let current=prior;
  const replace=(_,args)=>{
    if(args.revision!==current)throw Error("invite_changed");
    current=revision;
    return {url,revision};
  };
  const first=mount(options,replace),stale=mount(options,replace);
  for(const ui of [first,stale]){
    ui.click("Manage invite");
    ui.click("Reset link");
    await ui.click("Replace link");
  }
  assert.equal(first.css("dot-url").value,url);
  assert.equal(stale.css("dot-url"),undefined);
  assert.ok(stale.get("Manage invite").disabled);
  assert.deepEqual(stale.calls,[["invite_create",{singleUse:false,replace:true,revision:prior}]]);
  for(const bad of [undefined,42,"not-a-uuid",prior]){
    const ui=mount(options,()=>({url,revision:bad}));
    ui.click("Manage invite");
    ui.click("Reset link");
    await ui.click("Replace link");
    assert.equal(ui.css("dot-url"),undefined);
    assert.ok(ui.get("Manage invite").disabled);
  }
  const unknown=mount({invite:{active:true,singleUse:false,revision:null,pending:false}});
  assert.ok(unknown.get("Manage invite").disabled);
  unknown.click("Manage invite");
  assert.equal(unknown.get("Revoke link"),undefined);
});
