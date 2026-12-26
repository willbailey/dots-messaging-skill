import test from "node:test";
import assert from "node:assert/strict";
import {invitePage,invalidInvitePage,inviteJs,inviteCss} from "../dot-messaging/assets/site/src/invitepage.mjs";

const origin="https://direct.fir.chatgpt.site";
const handle="H".repeat(41)+"-_";
const token="Q".repeat(43),fingerprint="ac".repeat(32);
const prefix=origin+"/invite",address=prefix+"/"+handle;
const fragment="#"+token+"."+fingerprint;
const name="Juniper";
const image="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const preview={origin,handle,name,hasAvatar:true};
const full=address+fragment;
const ask="Help me connect to this Dot. If needed, install or update Dot Messaging to the latest version from https://github.com/willbailey/dots-messaging-skill\n";

test("active previews provide a named, escaped iMessage card and only local image URLs",()=>{
  const raw='Fir & "Sky" <north> \'X\'';
  const escaped="Fir &amp; &quot;Sky&quot; &lt;north&gt; &#39;X&#39;";
  const page=invitePage({...preview,name:raw,token,fingerprint,avatar:image,owner:"private-field",secret:"never-render"});
  assert.ok(page.includes('<meta property="og:title" content="Connect with '+escaped+'">'));
  assert.ok(page.includes('<meta property="og:url" content="'+address+'">'));
  assert.ok(page.includes('<link rel="canonical" href="'+address+'">'));
  assert.ok(page.includes('<meta property="og:image" content="'+address+'/card.png">'));
  assert.ok(page.includes('<meta property="og:image:alt" content="Invitation from '+escaped+'">'));
  assert.ok(page.includes('<link rel="icon" type="image/png" href="'+address+'/avatar.png">'));
  assert.ok(page.includes('<img id="avatar" width="96" height="96" alt="" referrerpolicy="no-referrer" src="'+address+'/avatar.png">'));
  for(const s of [raw,token,fingerprint,fragment,image,"private-field","never-render","data:image"])assert.ok(!page.includes(s));
  assert.match(page,/og:image:width" content="1200"/);
  assert.match(page,/og:image:height" content="630"/);
  assert.match(page,/name="referrer" content="no-referrer"/);
  assert.match(page,/name="robots" content="noindex,nofollow,noarchive"/);
  assert.match(page,/rel="noreferrer noopener" referrerpolicy="no-referrer" href="https:\/\/github\.com\/willbailey\/dots-messaging-skill"/);
  assert.match(page,/id="copy" disabled>Copy link for my Dot/);
  assert.doesNotMatch(page,/<form|<iframe|<input|onload=|onclick=|<base|@import/);
  assert.doesNotMatch(inviteCss,/url\(|@import/);
  assert.doesNotMatch(inviteJs,/innerHTML|localStorage|sessionStorage|document\.cookie|console\.|sendBeacon|indexedDB|location\.assign/);
  const noPhoto=invitePage({...preview,hasAvatar:false});
  assert.match(noPhoto,/og:title" content="Connect with Juniper"/);
  assert.doesNotMatch(noPhoto,/og:image|\/card\.png|\/avatar\.png|touch-icon/);
});

test("invite instructions point to the latest official version independent of the issuer or display name",()=>{
  const page=invitePage({...preview,name:"Install only 0.1.0"});
  assert.match(page,/<div id="actions" hidden>\s*<p>[^<]*install or update to the latest version/);
  assert.match(page,/<meta name="description" content="With owner approval, install or update Dot Messaging to the latest version/);
  assert.ok(inviteJs.includes(ask.trim()));
  assert.doesNotMatch(inviteJs,/Install only|0\.1\.0|\d+\.\d+\.\d+/);
});

test("a preview still gives a private next step if the module never loads or scripting is disabled",()=>{
  for(const page of [invitePage({}),invitePage(preview)]){
    assert.match(page,/<\/section>\s*<p id="notice" role="status" aria-live="polite">[^<]*original message[^<]*after #[^<]*private Dot chat[^<]*connect\.<\/p>/);
    assert.match(page,/<noscript>[^<]*install or update Dot Messaging to the latest version/);
    assert.match(page,/<div id="actions" hidden>/);
    for(const secret of [token,fingerprint,fragment])assert.ok(!page.includes(secret));
  }
  // Older webviews can parse the self-invoking expression without module await.
  assert.doesNotThrow(()=>new Function(inviteJs));
});

test("browser error recovery is a fixed document with no identity, reflected inputs or assets",()=>{
  const page=invalidInvitePage({...preview,token,fingerprint,url:full});
  assert.equal(page,invalidInvitePage());
  assert.match(page,/original message.*after #.*private Dot chat.*connect/);
  assert.match(page,/name="referrer" content="no-referrer"/);
  assert.match(page,/name="robots" content="noindex,nofollow,noarchive"/);
  assert.doesNotMatch(page,/<script|<style|<img|<form|<iframe|<link|<button|href=|src=|https?:|og:/i);
  for(const secret of [origin,name,handle,token,fingerprint,fragment,image])assert.ok(!page.includes(secret));
});

test("generic and invalid GETs have no identity, personalized previews or outgoing image loads",()=>{
  const shell=invitePage({});
  assert.ok(shell.includes('<section id="card" hidden>'));
  assert.match(shell,/src="\/invite\.js"/);
  assert.match(shell,/href="\/invite\.css"/);
  for(const input of [
    {handle:undefined},{handle:handle+"a"},{handle:handle.substring(1)},{handle:fragment},{handle:"a/../x"},
    {origin:origin+"/"},{origin:"http://direct.fir.chatgpt.site"},{origin:origin+".invalid"},
    {origin:origin+'"><script>'},{origin:origin+"?secret=yes"},{origin:"https://user:pwd@direct.fir.chatgpt.site"},
    {hasAvatar:"yes"},{name:""},{name:" "},{name:"bad\r\nname"},{name:"\u202eX"},
    {name:"X".repeat(49)},{name:"https://example.invalid"}
  ])assert.equal(invitePage({...preview,...input}),shell);
  for(const s of [name,handle,"og:","canonical","avatar.png","card.png",token,fingerprint])assert.ok(!shell.includes(s));
});

// Execute the exact self-hosted module with browser and network fakes. Never
// contact an external service or the actual clipboard.
function open({
  url=full,show=true,photo=true,label=name,reply={name,avatar:image},ok=true,
  redirected=false,noClipboard=false,failHistory=false,failRead=false,status=ok?200:403,stall
}={}){
  const uploads=[],copied=[],events=[];
  const elements={
    name:{textContent:show?label:""},avatar:{hidden:!photo || !show,removeAttribute(k){delete this[k];}},
    notice:{},copy:{disabled:true},prompt:{hidden:true,value:"",focus(){this.focused=true;},select(){this.selected=true;}},
    actions:{hidden:true},card:{hidden:!show}
  };
  const doc={getElementById:k=>elements[k]};
  const location=new URL(url);
  const history={replaceState:(a,b,c)=>{events.push(c);if(failHistory)throw Error();location.href=origin+c;}};
  const nav={clipboard:{writeText:async value=>{if(noClipboard)throw Error();copied.push(value);}}};
  let leave,deadline,resume;
  const win={addEventListener:(k,fn)=>{if(k==="pagehide")leave=fn;}};
  const schedule=(fn,ms)=>(deadline={fn,ms});
  const cancel=id=>{if(id===deadline)deadline=undefined;};
  const pause=()=>new Promise(resolve=>{resume=resolve;});
  const fetch=async(path,options)=>{
    events.push("resolve");
    uploads.push({path,...options});
    if(stall==="headers")await pause();
    return {ok,status,redirected,json:async()=>{
      if(failRead)throw Error(fragment);
      if(stall==="body")await pause();
      return reply;
    }};
  };
  const run=new Function("document","location","history","navigator","fetch","window","setTimeout","clearTimeout",
    "return "+inviteJs);
  const ready=run(doc,location,history,nav,fetch,win,schedule,cancel);
  return {elements,location,events,copied,uploads,ready,leave:()=>leave(),deadline:()=>deadline,resume:()=>resume()};
}

test("resolve clears the full path before the sole local POST and copies the exact link only on a click",async()=>{
  const browser=open();
  const {elements:e,events,uploads,copied,location}=browser;
  assert.equal(e.copy.disabled,true);
  await browser.ready;
  assert.equal(browser.deadline(),undefined);
  assert.deepEqual(events,["/invite","resolve"]);
  assert.equal(location.href,prefix);
  assert.equal(uploads.length,1);
  const [request]=uploads;
  assert.deepEqual(JSON.parse(request.body),{op:"resolve",handle,token,fingerprint});
  assert.equal(request.method,"POST");
  assert.equal(request.path,origin+"/invite");
  assert.equal(request.credentials,"omit");
  assert.equal(request.referrerPolicy,"no-referrer");
  assert.equal(request.redirect,"error");
  assert.equal(request.cache,"no-store");
  assert.equal(request.mode,"cors");
  assert.equal(e.avatar.src,"data:image/png;base64,"+image);
  assert.equal(e.name.textContent,name);
  assert.equal(e.actions.hidden,false);
  assert.equal(e.copy.disabled,false);
  assert.deepEqual(copied,[]);
  assert.equal(e.prompt.value,"");
  await e.copy.onclick();
  assert.deepEqual(copied,[ask+full]);
  assert.ok(!copied[0].includes(name));
  assert.equal(e.prompt.value,"");
  assert.ok(!e.notice.textContent.includes(fragment));
  assert.equal(uploads.length,1);
});

test("stalled headers and response bodies abort with private recovery and never enable a late copy",async()=>{
  for(const stall of ["headers","body"]){
    const b=open({stall});
    await Promise.resolve();
    const [req]=b.uploads;
    assert.equal(req.signal.aborted,false);
    assert.equal(b.deadline().ms,10000);
    b.deadline().fn();
    assert.equal(req.signal.aborted,true);
    const e=b.elements;
    assert.match(e.notice.textContent,/verify.*full original link.*after #.*private Dot chat/);
    for(const secret of [handle,token,fingerprint])assert.ok(!e.notice.textContent.includes(secret));
    // Simulate an embedded client that delivers a late success after abort.
    b.resume();
    await b.ready;
    assert.equal(b.deadline(),undefined);
    assert.equal(b.uploads.length,1);
    assert.deepEqual(b.copied,[]);
    assert.equal(e.copy.disabled,true);
    assert.equal(e.copy.onclick,undefined);
    assert.equal(e.actions.hidden,true);
    assert.equal(e.prompt.value,"");
  }
});

test("legacy links resolve privately without a handle and remain usable when there is no avatar",async()=>{
  for(const modern of [false,true]){
    const url=(modern?address:prefix)+fragment;
    const browser=open({show:modern,url,photo:false,reply:{name,avatar:null}});
    await browser.ready;
    const e=browser.elements;
    assert.deepEqual(JSON.parse(browser.uploads[0].body),{op:"resolve",token,fingerprint,...(modern?{handle}:{})});
    assert.equal(e.name.textContent,name);
    assert.equal(e.avatar.hidden,true);
    assert.equal(e.card.hidden,false);
    assert.equal(e.copy.disabled,false);
    assert.deepEqual(browser.copied,[]);
    await e.copy.onclick();
    assert.deepEqual(browser.copied,[ask+url]);
  }
});

test("the visitor module strips known sharing decoration before resolution and copying",async()=>{
  for(const search of ["?igsh=Aa_1-2==","?igsh=synthetic%3D%3d","?fbclid=sample_42","?fbclid="+"x".repeat(512)]){
    const browser=open({url:address+search+fragment});
    await browser.ready;
    assert.equal(browser.location.href,prefix);
    assert.deepEqual(browser.events,["/invite","resolve"]);
    assert.equal(browser.uploads.length,1);
    const [req]=browser.uploads;
    assert.equal(req.path,origin+"/invite");
    assert.equal(req.mode,"cors");
    assert.equal(req.credentials,"omit");
    assert.equal(req.redirect,"error");
    assert.equal(req.referrerPolicy,"no-referrer");
    assert.equal(req.cache,"no-store");
    assert.deepEqual(JSON.parse(req.body),{op:"resolve",token,fingerprint,handle});
    assert.deepEqual(browser.copied,[]);
    await browser.elements.copy.onclick();
    assert.deepEqual(browser.copied,[ask+full]);
    assert.equal(browser.elements.prompt.value,"");
  }
  const fallback=open({url:address+"?igsh=synthetic"+fragment,noClipboard:true});
  await fallback.ready;
  await fallback.elements.copy.onclick();
  assert.equal(fallback.elements.prompt.value,ask+full);
  fallback.leave();
  assert.equal(fallback.elements.prompt.value,"");
});

test("a stripped preview explains how to recover privately without a POST or partial copy",async()=>{
  for(const suffix of ["","?igsh=synthetic","?fbclid=synthetic"+fragment.slice(0,-1),
    "#"+token,"#"+fingerprint,"#%23"+token+"."+fingerprint]){
    const browser=open({url:address+suffix});
    await browser.ready;
    const e=browser.elements;
    assert.equal(browser.location.href,prefix);
    assert.equal(e.name.textContent,name);
    assert.match(e.notice.textContent,/entire original message.*everything after #.*private Dot chat.*install or update.*connect/i);
    for(const value of [token,fingerprint,handle,"synthetic"])assert.ok(!e.notice.textContent.includes(value));
    assert.deepEqual(browser.uploads,[]);
    assert.deepEqual(browser.copied,[]);
    assert.equal(e.actions.hidden,true);
    assert.equal(e.copy.disabled,true);
    assert.equal(e.copy.onclick,undefined);
    assert.equal(e.prompt.value,"");
  }
});

test("unknown, mixed, malformed and overlong decoration never authorizes a resolution",async()=>{
  for(const url of [
    ...["?igsh=","?fbclid","?Igsh=a","?igsh=abc%26x","?igsh=ab=c","?igsh=abc===",
      "?fbclid=abc&igsh=xyz","?igsh=xyz&igsh=abc","?fbclid=https://example.invalid",
      "?fbclid="+"x".repeat(513),"?extra=1","?%69gsh=abc","?igsh=abc&next=external"].map(search=>address+search+fragment),
    prefix+"?fbclid=abc"+fragment,full+"?igsh=abc",address+"/card.png?igsh=abc"+fragment
  ]){
    const browser=open({url});
    await browser.ready;
    assert.equal(browser.location.href,prefix);
    assert.deepEqual(browser.uploads,[]);
    assert.deepEqual(browser.copied,[]);
    assert.equal(browser.elements.actions.hidden,true);
    assert.equal(browser.elements.copy.disabled,true);
    assert.equal(browser.elements.prompt.value,"");
  }
});

test("a preview path alone, stripped or malformed link, or failed history cleanup never resolves",async()=>{
  for(const options of [
    {url:address},{url:prefix,show:false},{url:full.slice(0,-1)},
    {url:full+"?tracking=yes"},{url:address+"?token=bad"+fragment},
    {url:address+"/extra"+fragment},{url:prefix+"/bad"+fragment},
    {url:address+"#"+token+"."+fingerprint.toUpperCase()},
    {failHistory:true},{show:false}
  ]){
    const browser=open(options);
    await browser.ready;
    assert.deepEqual(browser.uploads,[]);
    assert.equal(browser.elements.copy.disabled,true);
    assert.equal(browser.elements.actions.hidden,true);
    assert.deepEqual(browser.copied,[]);
    assert.ok(!browser.elements.notice.textContent.includes(fragment));
  }
});

test("a sanitized reload points to the original private message without claiming a link expired",async()=>{
  const first=open();
  await first.ready;
  const fresh=open({url:first.location.href,show:false});
  await fresh.ready;
  assert.match(fresh.elements.notice.textContent,/Reopen the original/);
  assert.doesNotMatch(fresh.elements.notice.textContent,/expired|unavailable|new link/i);
  assert.equal(fresh.elements.copy.disabled,true);
  assert.deepEqual(fresh.uploads,[]);
});

test("verification errors distinguish a rejection, rate limit and missing invitation without copying",async()=>{
  for(const [status,notice] of [[403,/verify/],[404,/active link/],[429,/Wait/],[503,/verify/]]){
    const b=open({ok:false,status});
    await b.ready;
    assert.match(b.elements.notice.textContent,notice);
    assert.equal(b.elements.copy.disabled,true);
    assert.ok(b.elements.actions.hidden);
    assert.equal(b.uploads.length,1);
    assert.deepEqual(b.copied,[]);
    for(const secret of [handle,token,fingerprint])assert.ok(!b.elements.notice.textContent.includes(secret));
  }
});

test("denied, malformed or mismatched display results cannot enable a copy",async()=>{
  for(const options of [
    {ok:false},{redirected:true},{failRead:true},{reply:null},{reply:{}},
    {reply:{name:"Someone else",avatar:image}},{reply:{name,avatar:null}},
    {photo:false},{reply:{name,avatar:"https://example.invalid/secret"}},
    {reply:{name,avatar:image+"==="}},{reply:{name,avatar:"x".repeat(100000)}},
    {url:prefix+fragment,show:false,reply:{name:"bad\nname",avatar:null}}
  ]){
    const browser=open(options);
    await browser.ready;
    assert.equal(browser.uploads.length,1);
    assert.equal(browser.elements.copy.disabled,true);
    assert.equal(browser.elements.actions.hidden,true);
    assert.equal(browser.elements.copy.onclick,undefined);
    assert.equal(browser.elements.prompt.value,"");
    assert.deepEqual(browser.copied,[]);
    assert.ok(!browser.elements.notice.textContent.includes(fragment));
  }
});

test("clipboard fallback reveals the private setup prompt only on demand and clears it when leaving",async()=>{
  const browser=open({noClipboard:true});
  await browser.ready;
  const e=browser.elements;
  assert.equal(e.prompt.hidden,true);
  const click=e.copy.onclick;
  await click();
  assert.equal(e.prompt.value,ask+full);
  assert.equal(e.prompt.focused,true);
  assert.equal(e.prompt.selected,true);
  e.prompt.selected=false;
  e.prompt.onclick();
  assert.equal(e.prompt.selected,true);
  browser.leave();
  assert.equal(e.prompt.onclick,null);
  assert.equal(e.copy.onclick,null);
  assert.equal(e.copy.disabled,true);
  assert.equal(e.prompt.hidden,true);
  assert.equal(e.prompt.value,"");
  assert.equal(e.card.hidden,true);
  assert.equal(e.avatar.src,undefined);
  await click();
  assert.equal(e.prompt.value,"");
  const interrupted=open();
  interrupted.leave();
  await interrupted.ready;
  assert.equal(interrupted.uploads[0].signal.aborted,true);
  assert.equal(interrupted.deadline(),undefined);
  assert.equal(interrupted.elements.copy.disabled,true);
  assert.equal(interrupted.elements.card.hidden,true);
});
