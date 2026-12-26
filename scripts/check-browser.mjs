// Optional visual check for developers with Playwright and Chromium.
// No external requests. Synthetic profile and an in-memory Site on a routed origin.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {application} from '../dot-messaging/assets/site/src/worker.mjs';
import {storage} from '../dot-messaging/assets/site/src/store.mjs';
import {saveHistory} from '../dot-messaging/assets/site/src/history.mjs';
import {keys} from '../dot-messaging/assets/site/src/security.mjs';
import {database} from '../dot-messaging/assets/site/scripts/local-db.mjs';
const {chromium,webkit}=createRequire(import.meta.url)('playwright');
const folder=mkdtempSync(join(tmpdir(),'dot-messaging-visual-'));
const example=join(folder,'dashboard.html');
execFileSync(process.execPath,['scripts/preview-activity.mjs',example]);
const demo=readFileSync(example,'utf8');
const preview='https://dot.birch.example/admin';
const sample=[...demo.matchAll(/"data":"(iVBOR[A-Za-z0-9+/=]+)"/g)].at(-1)[1];
const origin='https://private.synthetic.chatgpt.site';
const repo='https://github.com/willbailey/dots-messaging-skill';
const site=application({directOnly:true,send:()=>assert.fail('external send')});
const env={DB:database(),ROOM_ORIGIN:origin,ROOM_SETUP:'private-enroll',ROOM_SEAL:randomBytes(32).toString('base64')};
const owner='synthetic';
const tool=async(name,args)=>{
  const response=await site.fetch(new Request(origin+'/mcp',{method:'POST',
    headers:{'content-type':'application/json','oai-authenticated-user-id':owner},
    body:JSON.stringify({id:1,jsonrpc:'2.0',method:'tools/call',params:{name,arguments:args}})}),env);
  const {result}=await response.json();
  assert.ok(result && !result.isError);
  return JSON.parse(result.content[0].text);
};
const {fingerprint}=await tool('bind_owner',{origin});
delete env.ROOM_SETUP;
await tool('sync_dot_profile',{name:'Birch',origin,fingerprint,inviteRevision:'none',revision:'none',
  appearance:'default',intent:'setup'});
const {url}=await tool('invite_create',{singleUse:false,replace:false});
// Exercise the recipient navigation with the engine's own request headers.
// A simulated fetch, or manually adding Origin to the request, masks WebKit's
// handling of no-referrer on a same-origin-mode POST.
async function recipient(engine,options){
  const browser=await engine.launch(options);
  try{
    const page=await browser.newPage({serviceWorkers:'block',isMobile:true,viewport:{width:390,height:844}});
    const observed=[],unexpected=[];
    let namedPath;
    await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{
      writeText:async prompt=>{window.copied=prompt}
    }}));
    const anonymous=async route=>{
      const req=route.request(),target=new URL(req.url()),headers=new Headers(req.headers());
      const welcome=req.method()==='GET' && !target.search && (['/','/welcome.css'].includes(target.pathname) ||
        namedPath && [namedPath,'/copy-invitation.js'].includes(target.pathname));
      if(target.origin!==origin || target.hash || (!welcome && !target.pathname.startsWith('/invite')) ||
        headers.has('referer') || headers.has('cookie') || headers.has('authorization')){
        unexpected.push('unexpected destination or header');
        return route.abort();
      }
      if(req.method()==='POST' && (target.pathname!=='/invite'||req.postDataJSON().op!=='resolve')){
        unexpected.push('unexpected action');
        return route.abort();
      }
      const response=await site.fetch(new Request(target.href,{method:req.method(),headers,body:req.postDataBuffer()}),env);
      if(req.method()==='POST')observed.push({sameSite:headers.get('origin')===origin,status:response.status});
      await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
    };
    await page.route('**/*',anonymous);
    const full=new URL(url);
    const status=await tool('profile_status',{});
    assert.equal(status.defaultAvatar,true);
    assert.equal(status.hasAvatar,true);
    const defaultImage=async locator=>{
      await locator.waitFor();
      return locator.evaluate(async img=>{
        await img.decode();
        return {width:img.naturalWidth,height:img.naturalHeight,src:img.src};
      });
    };
    await page.goto(origin);
    assert.match(await page.locator('main').innerText(),/Paste this Site address into your private Dot chat/);
    assert.equal(await page.getByRole('link',{name:'Dot Messaging on GitHub'}).getAttribute('href'),repo);
    assert.equal(await page.locator('script,form,button,.dot-card').count(),0);
    assert.deepEqual([observed,unexpected],[[],[]]);
    const addr=await tool('set_address',{enabled:true,revision:(await tool('address_status',{})).revision});
    const shown=await tool('set_address_display',{label:'Casey',publicHome:true,profileRevision:status.revision,revision:addr.revision});
    namedPath='/i/'+shown.handle;
    await page.goto(origin);
    assert.equal(await page.locator('h1').innerText(),'Birch');
    assert.equal(await page.locator('.person bdi').innerText(),'Casey');
    assert.equal(await page.locator('.address-hero code').textContent(),'Connect my Dot to '+origin);
    const portrait=await defaultImage(page.locator('.address-hero img'));
    assert.deepEqual([portrait.width,portrait.height],[96,96]);
    assert.match(portrait.src,/^data:image\/png;base64,iVBOR/);
    assert.notEqual(portrait.src,'data:image/png;base64,'+sample);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.equal(await page.locator('form,.dot-card').count(),0);
    assert.deepEqual(await page.locator('script').evaluateAll(tags=>tags.map(t=>t.src)),[origin+'/copy-invitation.js']);
    const copy=page.getByRole('button',{name:'Copy invitation',exact:true});
    await copy.waitFor({timeout:4000});
    assert.equal(await page.locator('button').count(),1);
    assert.ok(await page.locator('.address-hero code').isHidden());
    assert.ok(!(await page.content()).includes(shown.handle));
    await page.screenshot({path:join(folder,engine.name()+'-public-home.png')});
    await page.setViewportSize({width:1240,height:860});
    await page.screenshot({path:join(folder,engine.name()+'-public-home-desktop.png')});
    await page.setViewportSize({width:390,height:844});
    await copy.click();
    assert.equal(await page.evaluate(()=>window.copied),'Connect my Dot to '+origin);
    await page.evaluate(()=>{delete window.copied;});
    await page.goto(origin+namedPath);
    await copy.click();
    assert.equal(await page.evaluate(()=>window.copied),'Connect my Dot to '+origin+namedPath);
    await page.evaluate(()=>{delete window.copied;});
    // A denied clipboard must leave a selectable address and never navigate.
    await page.reload();
    await page.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw Error('denied');};});
    await copy.click();
    const fallback=page.locator('.address-hero code');
    await fallback.waitFor({timeout:4000});
    assert.equal(await fallback.textContent(),'Connect my Dot to '+origin+namedPath);
    assert.equal(await page.evaluate(()=>window.copied),undefined);
    assert.equal(page.url(),origin+namedPath);
    const noScript=await browser.newPage({serviceWorkers:'block',javaScriptEnabled:false});
    try{
      await noScript.route('**/*',anonymous);
      await noScript.goto(origin);
      assert.equal(await noScript.getByRole('button').count(),0);
      assert.ok(await noScript.locator('.address-hero code').isVisible());
      assert.equal(await noScript.locator('.address-hero code').textContent(),'Connect my Dot to '+origin);
    }finally{await noScript.close();}
    await tool('set_address',{enabled:false,revision:shown.revision});
    namedPath=undefined;
    assert.deepEqual([observed,unexpected],[[],[]]);
    await page.goto(url);
    await page.waitForFunction(()=>document.querySelector('#notice') && !document.querySelector('#notice').textContent.includes('Checking'));
    assert.deepEqual(unexpected,[]);
    assert.deepEqual(observed,[{sameSite:true,status:200}],engine.name()+' anonymous invite resolution');
    assert.equal(page.url(),origin+'/invite');
    assert.deepEqual(await defaultImage(page.locator('#avatar')),portrait);
    assert.equal(await page.locator('link[rel=icon]').getAttribute('href'),origin+full.pathname+'/avatar.png');
    await page.screenshot({path:join(folder,engine.name()+'-default-invite.png')});
    await page.locator('#copy').click({timeout:4000});
    assert.ok((await page.evaluate(()=>window.copied)).endsWith('\n'+url));
    await page.reload();
    await page.locator('#notice').filter({hasText:/original/i}).waitFor({timeout:4000});
    assert.ok(await page.locator('#copy').isDisabled());
    await page.goto(origin+full.pathname);
    await page.locator('#notice').filter({hasText:/incomplete/i}).waitFor({timeout:4000});
    assert.ok(await page.locator('#copy').isDisabled());
    assert.equal(observed.length,1);
    // Repeat the navigation as if the user returned from a link preview.
    await page.goto(url);
    await page.locator('#copy').click({timeout:4000});
    assert.ok((await page.evaluate(()=>window.copied)).endsWith('\n'+url));
    assert.deepEqual(observed[1],{sameSite:true,status:200});
    assert.deepEqual(unexpected,[]);
    assert.deepEqual(await tool('profile_status',{}),status);
    console.log(engine.name()+' public address page, anonymous invite, copy, reload and reopen passed.');
  }finally{await browser.close();}
}
if(process.env.CHECK_WEBKIT==='1')await recipient(webkit,{executablePath:webkit.executablePath()});
await recipient(chromium,{executablePath:process.env.CHROMIUM||undefined});
// Switch the same synthetic owner and invitation to a custom image.
const initialProfile=await tool('profile_status',{});
await tool('sync_dot_profile',{name:'Birch',origin,fingerprint,inviteRevision:initialProfile.inviteRevision,
  revision:initialProfile.revision,appearance:'png',avatar:sample,intent:'refresh'});
const custom=await tool('profile_status',{});
assert.ok(custom.hasAvatar && !custom.defaultAvatar && custom.active);
assert.equal(custom.inviteRevision,initialProfile.inviteRevision);
const browser=await chromium.launch({executablePath:process.env.CHROMIUM||undefined,
  args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
const errors=[];
try{
  const context=await browser.newContext({serviceWorkers:'block',viewport:{width:390,height:844}});
  // Intercept clipboard writes in the synthetic admin and invitation tabs. Never touch the real clipboard.
  await context.addInitScript(()=>{
    window.testCopies=[];
    window.testShares=[];
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>window.testCopies.push(text)}});
    Object.defineProperty(navigator,'share',{value:async data=>window.testShares.push(data)});
  });
  const page=await context.newPage();
  page.setDefaultTimeout(4000);
  page.on('pageerror',err=>errors.push(err.name));
  // Observe actual painted frames from the first document render. Allow a
  // screen-reader live region, but never paint the generic shell, overview,
  // loading copy or a different conversation during a thread restore.
  await page.addInitScript(()=>{
    if(!/^\/admin\/c\/[a-f0-9-]+\/messages$/.test(location.pathname))return;
    const visible=el=>{
      const {height,width}=el.getBoundingClientRect();
      return width>1 && height>1 && el.checkVisibility({opacityProperty:true,visibilityProperty:true});
    };
    const evidence=window.threadRestore={frames:0,flashes:[]};
    const probe=()=>{
      evidence.frames++;
      for(const el of document.querySelectorAll('main > header, main > h1, .channels, .owner-profile, #status, .hist-live')){
        if(el.textContent.trim() && visible(el))evidence.flashes.push(el.id || el.className || el.tagName);
      }
      if(!document.querySelector('.hist-body') && evidence.frames<180)requestAnimationFrame(probe);
    };
    requestAnimationFrame(probe);
  });
  let signedIn=false;
  let slowRestore;
  const operations=[];
  await context.route('**/*',async route=>{
    const req=route.request(),target=new URL(req.url());
    if(target.href===preview || target.href.startsWith(preview+'/'))
      return route.fulfill({contentType:'text/html',body:demo});
    if(target.origin!==origin || target.hash){errors.push("unexpected destination");return route.abort();}
    const headers=new Headers(req.headers());
    if(signedIn)headers.set('oai-authenticated-user-id',signedIn===true?owner:'visitor');
    if(target.pathname==='/api'){
      const {op}=req.postDataJSON();
      operations.push(op);
      if(slowRestore){
        slowRestore.push(op);
        // Hold each response through a full frame, even on a fast local DB.
        await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
      }
    }
    if(target.pathname.startsWith('/invite') && headers.has('referer'))errors.push("unexpected referrer");
    const response=await site.fetch(new Request(target.href,{method:req.method(),headers,body:req.postDataBuffer()}),env);
    await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
  });
  const button=name=>page.getByRole('button',{name,exact:true}).first();
  async function opaqueRoute(tab,base=preview) {
    const route=await page.evaluate(()=>history.state);
    assert.deepEqual(Object.keys(route),['connection']);
    assert.match(route.connection,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.equal(page.url(),base+(tab==='Console'?'/console':'/c/'+route.connection+'/'+tab.toLowerCase()));
    return route.connection;
  }
  async function shot(file){
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,file+' horizontal overflow');
    await page.screenshot({path:join(folder,file+'.png')});
  }
  await page.goto(origin);
  await page.getByText('Owner sign in',{exact:true}).waitFor();
  assert.match(await page.locator('main').innerText(),/Paste this Site address into your private Dot chat/);
  assert.equal(await page.getByRole('link',{name:'Dot Messaging on GitHub'}).getAttribute('href'),repo);
  assert.equal(await page.locator('link[rel=alternate][type="application/json"]').getAttribute('href'),'/.well-known/dot-messaging.json');
  const mark=page.locator('main > svg.chat-mark');
  await mark.waitFor();
  assert.equal(await mark.getAttribute('aria-hidden'),'true');
  assert.equal(await mark.locator('circle,image,use,script').count(),0);
  assert.equal(await mark.locator('path').count(),1);
  await shot('welcome');
  await page.setViewportSize({width:1240,height:860});
  await shot('welcome-desktop');
  await page.setViewportSize({width:390,height:844});
  const publicHome=await page.content();
  for(const [viewer,expected] of [[false,401],['other',403],[true,200]]){
    signedIn=viewer;
    await page.goto(origin);
    assert.equal(await page.content(),publicHome);
    assert.equal(await page.locator('script,link[rel=icon],.dot-card').count(),0);
    assert.equal(operations.length,0);
    const response=await page.goto(origin+'/admin');
    assert.equal(response.status(),expected);
    if(expected!==200)assert.equal(await page.locator('script,.dot-card').count(),0);
  }
  await button('Copy invitation').waitFor();
  assert.deepEqual(operations,['session','activity']);
  assert.ok(!(await page.content()).includes(url));
  await shot('empty');
  assert.ok((await page.locator('link[rel=icon]').getAttribute('href')).startsWith('data:image/png;base64,'));
  assert.equal(await page.locator('.dot-face img').evaluate(i=>i.naturalWidth),96);
  await page.reload();await button('Copy invitation').waitFor();
  const profileMore=button('Manage invitation and profile'), menu=page.getByRole('menu',{name:'Invitation and profile'});
  const items=menu.getByRole('menuitem');
  for(const width of [320,1240,390]){
    await page.setViewportSize({width,height:844});
    const before=await page.locator('.channels').boundingBox();
    await profileMore.click();
    assert.deepEqual(await page.locator('.channels').boundingBox(),before);
    const anchor=await profileMore.boundingBox(), box=await menu.boundingBox();
    assert.ok(box.x>=0 && box.x+box.width<=width && box.y+box.height<=844);
    assert.ok(box.y>=anchor.y+anchor.height && Math.abs(box.x+box.width-anchor.x-anchor.width)<1);
    assert.deepEqual(await items.allTextContents(),['Address requests · Off','Copy link only','Reset link','Revoke link','Clear profile']);
    assert.ok(await items.evaluateAll(rows=>rows.every(row=>getComputedStyle(row).textAlign==='left' && getComputedStyle(row).outlineStyle==='none')));
    if(width===390)await shot('menu');
    await page.keyboard.press('ArrowDown');
    assert.ok(await items.nth(1).evaluate(row=>row===document.activeElement && getComputedStyle(row).outlineStyle!=='none'));
    await page.keyboard.press('Escape');
    assert.ok(await profileMore.evaluate(el=>el===document.activeElement && el.getAttribute('aria-expanded')==='false'));
    await profileMore.click();
    assert.equal(await items.first().evaluate(row=>getComputedStyle(row).outlineStyle),'none');
    await page.locator('.dot-face').click();
    assert.equal(await menu.isVisible(),false);
    await profileMore.press('Enter');
    await page.keyboard.press('Tab');
    assert.ok(await button('Copy invitation').evaluate(el=>el===document.activeElement));
  }
  assert.equal(await menu.isVisible(),false);
  assert.equal(await page.locator('.dot-url').count(),0);
  assert.ok(!operations.includes('invite_link'));
  const beforeAddress=await tool('profile_status',{});
  await profileMore.click();
  await menu.getByRole('menuitem',{name:'Address requests · Off'}).click();
  await page.getByText(/Anyone with your Site address/).waitFor();
  await shot('allow-address');
  await button('Cancel').click();
  assert.ok(!operations.includes('set_address'));
  await menu.getByRole('menuitem',{name:'Address requests · Off'}).click();
  await button('Turn on').click();
  await button('Copy invitation').waitFor();
  assert.equal((await tool('address_status',{})).enabled,true);
  await shot('owner-address');
  await button('Copy invitation').click();
  await button('Share').click();
  const address='Connect my Dot to '+origin;
  assert.deepEqual(await page.evaluate(()=>window.testCopies),[address]);
  assert.deepEqual(await page.evaluate(()=>window.testShares),[{text:address}]);
  assert.ok(!operations.includes('invite_link'));
  await profileMore.click();
  await menu.getByRole('menuitem',{name:'Copy private link'}).click();
  await page.waitForFunction(value=>window.testCopies.at(-1)===value,url);
  assert.equal(operations.filter(x=>x==='invite_link').length,1);
  await button('Copy invitation').click();
  assert.deepEqual(await page.evaluate(()=>window.testCopies),[address,url,address]);
  await profileMore.click();
  await menu.getByRole('menuitem',{name:'Address requests · On'}).click();
  await page.getByText(/cancels pending requests made through your Site address/).waitFor();
  await button('Turn off').click();
  await button('Copy invitation').waitFor();
  assert.equal((await tool('address_status',{})).enabled,false);
  assert.equal(operations.filter(x=>x==='set_address').length,2);
  assert.deepEqual(await tool('profile_status',{}),beforeAddress);
  await button('Copy invitation').click();
  await page.waitForFunction(()=>document.querySelector('.dot-card output').textContent!=='');
  assert.equal(operations.filter(x=>x==='invite_link').length,2);
  const shared=await page.evaluate(()=>window.testCopies.at(-1));
  assert.match(shared,/install or update Dot Messaging/i);
  assert.equal(shared.split('\n').at(-1),url);
  await profileMore.click();
  await menu.getByRole('menuitem',{name:'Copy link only'}).click();
  await page.waitForFunction(value=>window.testCopies.at(-1)===value,url);
  await page.locator('.site-settings>summary').click();
  await button('Incoming messages').click();
  await button('Edit instructions').click();
  await page.locator('.settings textarea').fill('Tell me about decisions privately.');
  await button('Save instructions').click();
  await button('Reset to default').waitFor();
  assert.equal((await tool('incoming_settings',{})).instructions,'Tell me about decisions privately.');
  await shot('incoming');
  await button('Reset to default').click();
  const guidance='Notify me privately when messages arrive. Ask before sharing personal context unless I’ve already approved it. Keep these instructions up to date based on my feedback in our private chat.';
  await page.getByText(guidance,{exact:true}).first().waitFor();
  assert.equal((await tool('incoming_settings',{})).instructions,(await tool('incoming_settings',{})).defaultInstructions);
  // Exercise the owner route and actual list with local synthetic pending peers.
  const fixtureDB=storage(env,true);
  for (const title of ['First','Second','Third']){
    const site='https://dot.'+title.toLowerCase()+'.chatgpt.site';
    const {kid:pin,pub}=await keys();
    await tool('allow_site',{site,allow:true});
    const {room}=await tool('create_direct',{site,fingerprint:pin,title});
    await fixtureDB.change(s=>{
      s.rooms.find(r=>r.id===room).members.push({kind:'dot',id:crypto.randomUUID(),
        site,fingerprint:pin,pub,status:'pending'});
    });
  }
  for (const width of [390,1240]){
    await page.setViewportSize({width,height:844});
    await page.reload();
    const topics=page.locator('.channel .topic');
    await topics.first().waitFor();
    assert.deepEqual(await topics.allTextContents(),['Third','Second','First']);
    await topics.last().click();
    assert.equal(await page.locator('.peer-title').textContent(),'First');
    await button('All connections').click();
    await topics.first().waitFor();
  }
  // Reorder the synthetic owner's records while the page is open. A reload
  // must resolve the same pin-bound connection against new authorized data.
  const admin=origin+'/admin';
  await page.locator('.channel .topic').last().click();
  await button('Details').click();
  await page.getByText('Version unknown',{exact:true}).waitFor();
  const {s:fixture}=await fixtureDB.read();
  const privateIds=fixture.rooms.flatMap(r=>[r.id,r.members[0].id]);
  const firstId=await opaqueRoute('Details',admin);
  assert.ok(!privateIds.includes(firstId));
  await fixtureDB.change(s=>{
    s.directOrder.reverse();
    s.rooms.find(r=>r.title==='First').observedSoftware={version:'1.2.3',at:Date.now()};
  });
  const beforeReload=operations.length;
  await page.reload();
  await page.getByText('Peer reports v1.2.3',{exact:true}).waitFor();
  assert.deepEqual(operations.slice(beforeReload),['session','activity']);
  assert.equal(await page.locator('.peer-title').textContent(),'First');
  assert.deepEqual(await page.locator('.peer-nav [aria-current=page]').allTextContents(),['Details']);
  assert.equal(await opaqueRoute('Details',admin),firstId);
  await page.goBack();
  await page.waitForURL(admin);
  await page.locator('.channel .topic').first().waitFor();
  assert.deepEqual(await page.locator('.channel .topic').allTextContents(),['First','Second','Third']);
  await page.goForward();
  await page.getByText('Peer reports v1.2.3',{exact:true}).waitFor();
  assert.equal(await page.locator('.peer-title').textContent(),'First');
  assert.equal(await opaqueRoute('Details',admin),firstId);
  // Use the actual Worker and encrypted local archive for a pasted URL,
  // without relying on history.state or the offline fixture's fake API.
  await fixtureDB.change(s=>{
    for(const r of s.rooms.filter(r=>['First','Second'].includes(r.title))){
      saveHistory(s,r,{id:crypto.randomUUID(),text:'Saved in '+r.title,at:Date.now()},'incoming');
    }
  });
  const thread=admin+'/c/'+firstId+'/messages';
  async function quietHeader(){
    assert.deepEqual(await page.locator('.peer-head,.peer-head button').evaluateAll(nodes=>nodes.filter(el=>{
      const style=getComputedStyle(el);
      return style.outlineStyle!=='none' || style.textDecorationLine!=='none' ||
        (el.tagName==='BUTTON' && (el===document.activeElement || style.borderBottomWidth!=='0px'));
    }).map(el=>el.textContent)),[]);
  }
  async function restoredThread(navigate){
    slowRestore=[];
    try{
      const response=await navigate();
      assert.equal(response.status(),200);
      assert.equal(response.url(),thread);
      await page.getByText('Saved in First',{exact:true}).waitFor();
      assert.deepEqual(slowRestore,['session','activity','conversation_history']);
      assert.equal(await opaqueRoute('Messages',admin),firstId);
      assert.equal(await page.locator('.peer-title').textContent(),'First');
      assert.deepEqual(await page.locator('.hist-body').allTextContents(),['Saved in First']);
      const report=await page.evaluate(()=>window.threadRestore);
      assert.ok(report.frames>=3);
      await quietHeader();
      assert.deepEqual(report.flashes,[],'Visible placeholder or overview during thread restore');
    }finally{slowRestore=undefined;}
  }
  await page.goto(origin);
  await restoredThread(()=>page.goto(thread));
  await restoredThread(()=>page.reload());
  await page.keyboard.press('Tab');
  assert.ok(await button('All connections').evaluate(el=>el===document.activeElement &&
    getComputedStyle(el).textDecorationLine==='underline' && getComputedStyle(el).outlineStyle==='none'));
  await page.goBack();
  await page.waitForURL(admin);
  await page.locator('.channel .topic').first().waitFor();
  assert.equal(await page.locator('.hist-body,.peer-title').count(),0);
  await page.goForward();
  await page.getByText('Saved in First',{exact:true}).waitFor();
  assert.equal(await opaqueRoute('Messages',admin),firstId);
  for(const tab of ['Permissions','Events','Details','Messages']){
    await button(tab).click();
    assert.equal(await opaqueRoute(tab,admin),firstId);
    const response=await page.reload();
    assert.equal(response.status(),200);
    await page.locator('.peer-nav [aria-current=page]').filter({hasText:tab}).waitFor();
    await quietHeader();
    assert.equal(await opaqueRoute(tab,admin),firstId);
    assert.equal(await page.locator('.peer-title').textContent(),'First');
  }
  await button('All connections').click();
  await page.waitForURL(admin);
  await page.locator('.console-link').click();
  const consoleId=await opaqueRoute('Console',admin);
  assert.notEqual(consoleId,firstId);
  assert.equal((await page.reload()).status(),200);
  await page.getByRole('textbox',{name:'Test message'}).waitFor();
  assert.equal(await opaqueRoute('Console',admin),consoleId);
  await page.goBack();
  await page.waitForURL(admin);
  await page.locator('.channel .topic').first().waitFor();
  // A missing or conflicting selector must not silently open a different row.
  for(const stale of [null,{connection:crypto.randomUUID()}]){
    const start=operations.length;
    if(stale)await page.evaluate(({stale,thread})=>history.replaceState(stale,'',thread),{stale,thread});
    const response=stale?await page.reload():await page.goto(admin+'/c/'+crypto.randomUUID()+'/messages');
    assert.equal(response.status(),200);
    await page.waitForURL(admin);
    await page.locator('.channel .topic').first().waitFor();
    assert.equal(await page.evaluate(()=>history.state),null);
    assert.equal(await page.locator('.peer-title,.hist-body,.console-stream').count(),0);
    assert.deepEqual(operations.slice(start),['session','activity']);
  }
  // No cached tab, path or history entry authorizes the private shell.
  await page.goto(thread);
  await page.getByText('Saved in First',{exact:true}).waitFor();
  const deniedAt=operations.length;
  signedIn='other';
  assert.equal((await page.reload()).status(),403);
  for(const [viewer,status] of [[false,401],['other',403]]){
    signedIn=viewer;
    for(const path of [thread,admin+'/console']){
      assert.equal((await page.goto(path)).status(),status);
      assert.equal(await page.locator('script,.dot-card,.peer-title,.channel,.hist-body').count(),0);
    }
  }
  assert.equal(operations.length,deniedAt);
  await page.setViewportSize({width:390,height:844});
  signedIn=false;
  await page.goto(url);
  await button('Copy link for my Dot').waitFor();
  assert.equal(page.url(),origin+'/invite');
  assert.equal(await page.locator('#avatar').evaluate(i=>i.naturalWidth),96);
  assert.equal(await page.locator('form,input').count(),0);
  assert.ok((await page.title()).includes('Birch'));
  const img=await page.locator('meta[property="og:image"]').getAttribute('content');
  assert.ok(img.startsWith(origin+'/invite/') && !img.includes('#'));
  assert.match(await page.locator('#actions p').innerText(),/install or update to the latest version/);
  await shot('invitation');
  await page.setViewportSize({width:1240,height:860});
  await shot('invitation-desktop');
  assert.equal(await page.locator('link[rel=alternate]').getAttribute('href'),'/.well-known/dot-messaging.json');
  await button('Copy link for my Dot').click();
  assert.deepEqual(await page.evaluate(()=>window.testCopies),[
    'Help me connect to this Dot. If needed, install or update Dot Messaging to the latest version from '+repo+'\n'+url
  ]);
  assert.equal(await page.locator('#prompt').inputValue(),'');
  assert.ok(!(await page.content()).includes(new URL(url).hash));
  const trim=new URL(url);trim.hash='';
  await page.goto(trim.href);
  await page.locator('#notice').filter({hasText:/original/i}).waitFor();
  assert.ok(await page.locator('#copy').isDisabled());
  assert.equal(await page.locator('#prompt').inputValue(),'');
  await page.setViewportSize({width:390,height:844});
  await shot('invite-recovery');
  const decorated=new URL(url);decorated.search='?igsh=synthetic123';
  await page.goto(decorated.href);
  await button('Copy link for my Dot').click();
  assert.ok((await page.evaluate(()=>window.testCopies.at(-1))).endsWith('\n'+url));
  assert.equal(page.url(),origin+'/invite');
  assert.ok(!(await page.content()).includes('synthetic123'));
  const plain=await browser.newContext({javaScriptEnabled:false,serviceWorkers:'block'});
  try{
    const bare=await plain.newPage();
    await plain.route('**/*',async route=>{
      const request=route.request(),target=new URL(request.url());
      if(target.origin!==origin || target.hash || request.method()!=='GET' || request.headers().referer){
        errors.push('unexpected no-script request');return route.abort();
      }
      const response=await site.fetch(new Request(target.href),env);
      await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
    });
    await bare.goto(origin);
    assert.match(await bare.locator('main').innerText(),/private Dot chat/);
    assert.equal(await bare.getByRole('link',{name:'Dot Messaging on GitHub'}).getAttribute('href'),repo);
    assert.equal(await bare.locator('script,form,button,.dot-card').count(),0);
    await bare.goto(url);
    const install=bare.getByRole('link',{name:'Dot Messaging on GitHub'});
    assert.ok(await install.isVisible());
    assert.equal(await install.getAttribute('href'),repo);
    assert.equal(await install.getAttribute('referrerpolicy'),'no-referrer');
    assert.match(await bare.locator('body').innerText(),/original message, including everything after #/);
    assert.equal(await bare.getByRole('button').count(),0);
  }finally{await plain.close();}
  const art=await site.fetch(new Request(img),env);
  assert.equal(art.status,200);
  writeFileSync(join(folder,'card.png'),Buffer.from(await art.arrayBuffer()));
  await page.goto(preview);
  const views=page.getByRole('navigation',{name:'Connection views'});
  const nav=name=>views.getByRole('button',{name,exact:true});
  const samplePrivate=/Saturday at ten|trail-marker\.png|Keep answers brief\.|synthetic-preview-only|a{64}/;
  async function overview(){
    await button('Copy invitation').waitFor();
    await page.locator('.channel').first().waitFor();
    await page.waitForURL(preview);
    assert.equal(await views.count(),0);
    assert.equal(await page.locator('.channel:visible').count(),5);
    assert.equal(await button('All connections').isVisible(),false);
    // Hidden details can leak text after navigation. Verify removal from the
    // rendered app, excluding the offline fixture's embedded sample script.
    assert.equal(await page.locator('main .hist-body,main .wire-message,main .permissions,main .wire pre').count(),0);
    assert.doesNotMatch(await page.locator('main').textContent(),samplePrivate);
    assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(history.state)),samplePrivate);
  }
  const markers={
    Messages:page.locator('.hist-feed').first(),
    Events:page.locator('button.event-row').first(),
    Permissions:button('Revoke access'),
    Details:page.getByText('Peer-to-peer',{exact:true}).first()
  };
  async function connection(active){
    await button('All connections').waitFor();
    await opaqueRoute(active);
    assert.equal(await page.locator('.channel:visible,.dot-card:visible').count(),0);
    assert.equal(await button('Copy invitation').isVisible(),false);
    await markers[active].waitFor();
    for(const [name,marker] of Object.entries(markers)){
      assert.ok(await nav(name).isVisible(),name+' navigation missing');
      assert.equal(await marker.isVisible(),name===active,name+' visibility on '+active);
    }
    assert.match(await page.locator('main').innerText(),/Weekend plans/);
    assert.doesNotMatch(await page.locator('main').innerText(),/Book club|Messaging · Until revoked|View history|Hide history/);
    assert.equal(await page.getByRole('button',{name:/^[+−-]$/}).count(),0);
    assert.equal(await page.locator('.connection-facts>summary:visible,.event-journal>summary:visible,.hist-toggle:visible,.access-toggle:visible').count(),0);
    assert.deepEqual(await views.locator('[aria-current="page"]').allTextContents(),[active]);
  }
  await overview();
  await shot('desktop');
  await page.setViewportSize({width:390,height:844});
  await shot('mobile');
  await page.locator('.console-link').click();
  const input=page.getByRole('textbox',{name:'Test message'});
  await input.fill('Are you getting this test?');
  await button('Send').click();
  await page.getByText('Test received. This preview stays on your device.').waitFor();
  assert.equal(await page.locator('.channel:visible,.events:visible,.hist-body:visible').count(),0);
  await shot('test-console');
  await input.fill('Unsent synthetic draft');
  await page.reload();
  await input.waitFor();
  await opaqueRoute('Console');
  assert.equal(await input.inputValue(),'');
  assert.equal(await page.locator('.console-stream li').count(),0);
  assert.equal(await views.count(),0);
  await button('All connections').click();
  await overview();
  assert.equal(await page.locator('.console-stream').count(),0);
  const weekend=page.locator('.channel').filter({hasText:'Weekend plans'});
  await weekend.focus();
  await page.keyboard.press('Enter');
  await connection('Messages');
  assert.equal(await page.locator('.hist-body').count(),7);
  const feed=page.locator('.hist-feed');
  async function pageScroll(){
    const layout=await feed.evaluate(el=>{
      const css=getComputedStyle(el);
      const bounds=el.getBoundingClientRect();
      return {overflow:css.overflowY,maxHeight:css.maxHeight,scrollTop:el.scrollTop,
        containsAll:Array.from(el.children).every(item=>{
          const {top,bottom}=item.getBoundingClientRect();
          return top>=bounds.top-1 && bottom<=bounds.bottom+1;
        })};
    });
    assert.deepEqual(layout,{overflow:'visible',maxHeight:'none',scrollTop:0,containsAll:true});
    assert.equal(await page.getByRole('button',{name:/^Clear (all )?history$/,includeHidden:true}).count(),0);
  }
  await pageScroll();
  await shot('messages');
  const scroll=await feed.evaluate(el=>{
    const doc=document.scrollingElement;
    doc.scrollTop=0;
    const before=doc.scrollTop;
    el.querySelectorAll('.hist-body')[6].scrollIntoView({block:'end',behavior:'instant'});
    const after=doc.scrollTop;
    const nested=el.scrollTop;
    doc.scrollTop=0;
    return {before,after,nested};
  });
  assert.ok(scroll.after>scroll.before,'document should scroll to the final message');
  assert.equal(scroll.nested,0);
  await page.setViewportSize({width:1240,height:860});
  await pageScroll();
  await shot('messages-desktop');
  await page.setViewportSize({width:390,height:844});
  await page.goBack();
  await overview();
  await page.goForward();
  await connection('Messages');
  await nav('Details').click();
  await connection('Details');
  assert.equal(await page.locator('.capacity-toggle,.capacity-editor,#history-limit-editor').count(),0);
  assert.equal(await page.getByRole('button',{name:/^History limit/i,includeHidden:true}).count(),0);
  await shot('details');
  await nav('Permissions').click();
  await connection('Permissions');
  const instructions=page.getByRole('textbox',{name:'Custom instructions',exact:true});
  async function checkPermissions(expected){
    await instructions.waitFor();
    assert.ok(await instructions.isEditable());
    assert.equal(await instructions.inputValue(),expected);
    assert.equal(await page.locator('.access-panel h4').first().textContent(),'Custom instructions');
    assert.equal(await instructions.evaluate(el=>el.closest('details, [hidden]')===null &&
      el.getBoundingClientRect().top>=0 && el.getBoundingClientRect().bottom<=innerHeight),true);
    assert.equal(await page.locator('.access-panel textarea').count(),1);
    assert.equal(await page.getByRole('button',{name:/Edit instructions|Add rule|Edit rule|Review sharing|Approve sharing/}).count(),0);
    assert.doesNotMatch(await page.locator('.access-panel:visible').innerText(),/PNG|file needs your own decision/i);
  }
  await checkPermissions('Keep suggestions short and ask me about weather changes.');
  await button('Reset to default').click();
  await button('Reset to default').waitFor({state:'hidden'});
  await checkPermissions(guidance);
  await shot('permissions');
  await page.setViewportSize({width:1240,height:860});
  await checkPermissions(guidance);
  await shot('permissions-desktop');
  await page.setViewportSize({width:390,height:844});
  await instructions.fill('Keep answers brief.');
  await button('Save instructions').click();
  await button('Reset to default').waitFor();
  await checkPermissions('Keep answers brief.');
  assert.equal(await button('Revoke sharing').count(),0);
  const revoke=button('Revoke access');
  const [red,green,blue]=await revoke.evaluate(el=>getComputedStyle(el).color.match(/\d+/g).map(Number));
  assert.ok(red>green && red>blue,'Revoke access should be red');
  const modal=page.getByRole('alertdialog');
  await revoke.click();
  await modal.waitFor();
  assert.equal(await modal.evaluate(el=>el.matches('dialog:modal')),true);
  assert.ok(await modal.getByRole('button',{name:'Confirm revocation'}).isVisible());
  await shot('revoke');
  await page.keyboard.press('Escape');
  await modal.waitFor({state:'hidden'});
  assert.equal(await button('Confirm revocation').count(),0);
  assert.ok(await revoke.isEnabled());
  assert.equal(await instructions.inputValue(),'Keep answers brief.');
  await button('All connections').click();
  await overview();
  await weekend.click();
  await connection('Messages');
  await nav('Permissions').click();
  await connection('Permissions');
  await checkPermissions('Keep answers brief.');
  await nav('Messages').click();
  await connection('Messages');
  await page.locator('.hist-body').first().waitFor();
  await page.locator('.hist-body').first().evaluate(el=>el.scrollIntoView({block:'start'}));
  await shot('history');
  const search=page.getByRole('searchbox',{name:'Search saved messages and file names'});
  await search.fill('trail-marker.png');
  await search.press('Enter');
  await button('Reset search').waitFor();
  assert.equal(await page.locator('.hist-body').count(),1);
  const inline=feed.getByRole('img',{name:'Attached image: trail-marker.png'});
  await inline.waitFor();
  assert.ok(await inline.evaluate(async el=>{await el.decode();return el.naturalWidth===768 && el.src.startsWith('blob:');}));
  assert.equal(await feed.getByRole('button',{name:/[Pp]review|Load image/}).count(),0);
  assert.equal(await feed.getByRole('button',{name:'Download'}).count(),1);
  for (const width of [320,1240,390]) {
    await page.setViewportSize({width,height:844});
    assert.ok(await inline.evaluate(el=>{
      const bounds=el.getBoundingClientRect(),bubble=el.closest('.hist-bubble').getBoundingClientRect();
      return bounds.left>=bubble.left && bounds.right<=bubble.right && bounds.width>150 &&
        Math.abs(bounds.height-bounds.width*el.naturalHeight/el.naturalWidth)<1;
    }));
    await shot('image-inline-'+width);
  }
  const more=feed.getByRole('button',{name:'Message actions',exact:true});
  const erase=feed.getByRole('button',{name:'Delete',exact:true});
  assert.equal(await erase.count(),0);
  assert.equal(await more.getAttribute('aria-expanded'),'false');
  await more.click();
  assert.equal(await more.getAttribute('aria-expanded'),'true');
  await button('Inspect').click();
  await page.getByText('Message ID',{exact:true}).waitFor();
  await shot('message-actions');
  await more.click();
  assert.equal(await erase.count(),0);
  await more.click();
  await erase.click();
  await button('Delete message').waitFor();
  await button('Keep').click();
  await button('Reset search').click();
  await button('Reset search').waitFor({state:'detached'});
  assert.equal(await page.locator('.hist-body').count(),7);
  assert.equal(await more.count(),7);
  await more.nth(0).click();
  await more.nth(1).click();
  assert.equal(await more.nth(0).getAttribute('aria-expanded'),'false');
  assert.equal(await more.nth(1).getAttribute('aria-expanded'),'true');
  assert.equal(await erase.count(),1);
  await more.nth(1).click();
  await pageScroll();
  assert.equal(await page.locator('.hist-body').count(),7);
  const canvas=()=>page.evaluate(()=>[document.documentElement,document.body,document.querySelector('main')]
    .map(el=>getComputedStyle(el).backgroundColor));
  const lightCanvas=await canvas();
  const terminal='rgb(19, 20, 22)';
  assert.equal(lightCanvas[1],'rgb(255, 255, 255)');
  await nav('Events').click();
  await connection('Events');
  assert.doesNotMatch(await page.locator('main').innerText(),/About these events|View protocol|Saved packets|Delivery confirms Site/);
  assert.equal(await page.locator('.events .wire pre').count(),0);
  const rawLines=page.locator('pre.event-payload');
  await rawLines.first().waitFor();
  assert.equal(await rawLines.count(),3);
  assert.equal(await page.locator('.event-redacted').count(),0);
  assert.equal(await page.locator('.stream-status').textContent(),'Live');
  assert.equal(await page.locator('.packet-lead').first().innerText(),'Perfect. How does Saturday at ten sound?');
  assert.equal(await page.locator('button.event-row').count(),await rawLines.count());
  assert.equal(JSON.parse(await rawLines.first().textContent()).kind,'peer.read.ok');
  assert.equal(await rawLines.first().textContent(),JSON.stringify(JSON.parse(await rawLines.first().textContent())));
  assert.ok(await page.locator('.wire-key').count()>5);
  assert.equal(await page.locator('.event-row[aria-expanded=true]').count(),0);
  assert.equal(await page.getByText('synthetic-preview-only',{exact:true}).count(),3);
  for(const width of [320,1200,390]){
    await page.setViewportSize({width,height:844});
    await page.mouse.move(0,0);
    assert.deepEqual(await canvas(),[terminal,terminal,terminal]);
    assert.equal(await page.locator('.events').evaluate(el=>getComputedStyle(el).backgroundColor),terminal);
    assert.equal(await page.locator('.peer-title').evaluate(el=>getComputedStyle(el).color),'rgb(241, 241, 242)');
    for(const selector of ['.peer-domain','.back-link','.peer-nav button:not([aria-current=page])']){
      assert.equal(await page.locator(selector).first().evaluate(el=>getComputedStyle(el).color),'rgb(178, 182, 188)');
    }
    assert.equal(await nav('Events').evaluate(el=>getComputedStyle(el).color),'rgb(255, 255, 255)');
    const box=await page.locator('.events').boundingBox();
    assert.equal(box.x,0);
    assert.equal(box.width,width);
    assert.ok(await rawLines.first().evaluate(el=>el.scrollWidth<=el.clientWidth && el.scrollHeight<=el.clientHeight));
    await shot(width===390?'events':width===1200?'desktop-events':'terminal-narrow');
  }
  await nav('Events').focus();
  await page.keyboard.press('Tab');
  assert.equal(await nav('Permissions').evaluate(el=>el.matches(':focus-visible') && getComputedStyle(el).textDecorationLine==='underline' && getComputedStyle(el).textDecorationColor),'rgb(231, 232, 233)');
  await button('Older events').click();
  await page.locator('.event-redacted').first().waitFor();
  assert.equal(await rawLines.count(),6);
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.locator('button.event-row').first().click();
  await page.getByText('SHA-256 of the original body',{exact:true}).first().waitFor({state:'attached'});
  assert.ok(await page.getByText('synthetic-preview-only',{exact:true}).first().isVisible());
  assert.equal(await page.locator('.events .wire details[open]').count(),0);
  await shot('packet');
  await page.setViewportSize({width:320,height:710});await shot('narrow');
  await button('View saved message').click();
  await button('Back to conversation').waitFor();
  await connection('Messages');
  assert.deepEqual(await canvas(),lightCanvas);
  assert.equal(await rawLines.count(),0);
  assert.equal(await page.locator('.hist-body').count(),1);
  await button('Back to conversation').click();
  await button('Back to conversation').waitFor({state:'detached'});
  assert.equal(await page.locator('.hist-body').count(),7);
  await nav('Events').click();
  await page.locator('button.event-row').first().click();
  await page.getByText('SHA-256 of the original body',{exact:true}).first().waitFor({state:'attached'});
  await button('All connections').click();
  await overview();
  assert.deepEqual(await canvas(),lightCanvas);
  await page.locator('.channel').filter({hasText:'Book club'}).click();
  await page.getByText('No messages saved here yet.',{exact:true}).waitFor();
  assert.doesNotMatch(await page.locator('main').textContent(),samplePrivate);
  await nav('Permissions').click();
  await button('Revoke sharing').waitFor();
  await checkPermissions(guidance);
  const approved=page.getByText('Share only the title of the book we chose for the next meeting.',{exact:true}).first();
  assert.ok(await approved.isVisible());
  await button('Revoke sharing').click();
  await modal.waitFor();
  assert.equal(await modal.evaluate(el=>el.matches('dialog:modal')),true);
  assert.ok(await modal.getByRole('button',{name:'Confirm removal'}).isVisible());
  await button('Confirm removal').scrollIntoViewIfNeeded();
  await shot('review');
  await button('Confirm removal').click();
  await approved.waitFor({state:'detached'});
  assert.equal(await button('Revoke sharing').count(),0);
  assert.equal(await button('Add rule').count(),0);
  assert.equal(await instructions.inputValue(),guidance);
  await button('All connections').click();
  await overview();
  // Reload only restores the view. The offline fixture starts with pristine
  // records on each load, so old editor text and expanded packets must go.
  await weekend.click();
  for(const tab of ['Messages','Events','Permissions','Details']){
    if(tab!=='Messages')await nav(tab).click();
    await connection(tab);
    if(tab==='Events'){
      await page.locator('button.event-row').first().click();
      await page.getByText('SHA-256 of the original body',{exact:true}).first().waitFor({state:'attached'});
    }
    if(tab==='Permissions')await instructions.fill('Unsent synthetic draft');
    await page.reload();
    await connection(tab);
    assert.equal(await page.locator('.peer-title').textContent(),'Weekend plans');
    if(tab==='Messages')assert.equal(await page.locator('.hist-body').count(),7);
    if(tab==='Events'){
      assert.equal(await rawLines.count(),3);
      assert.equal(await page.locator('.event-row[aria-expanded=true]').count(),0);
    }
    if(tab==='Permissions')assert.equal(await instructions.inputValue(),'Keep suggestions short and ask me about weather changes.');
    await page.goBack();
    await overview();
    await page.goForward();
    await connection(tab);
  }
  // A simulated focus transition must clear private content synchronously
  // and re-enter the same view only after a fresh snapshot.
  await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
  assert.equal(await page.locator('#list > *,link[rel=icon]').count(),0);
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await connection('Details');
  // A pre-upgrade hash navigation with its intact opaque state migrates once.
  const legacy=createHash('sha256').update(JSON.stringify(['dashboard-view/1','demo-0','Messages'])).digest().subarray(0,16);
  legacy[6]=(legacy[6]&15)|64;
  legacy[8]=(legacy[8]&63)|128;
  const oldKey=legacy.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5');
  await page.evaluate(connection=>history.replaceState({connection},'','/admin#connection'),oldKey);
  await page.reload();
  await connection('Messages');
  assert.notEqual(await opaqueRoute('Messages'),oldKey);
  for(const state of [null,{connection:'demo-0'},{connection:crypto.randomUUID()}]){
    await page.evaluate(state=>history.replaceState(state,'','/admin#connection'),state);
    await page.reload();
    await overview();
    assert.equal(await page.evaluate(()=>history.state),null);
  }
  assert.deepEqual(errors,[]);
  console.log('Offline visitor, owner, invitation, keyboard, connection navigation, history and packet checks passed.',folder);
}finally{await browser.close();env.DB.sql.close();}
