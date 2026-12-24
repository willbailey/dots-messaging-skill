// Optional visual check for developers with Playwright and Chromium.
// No external requests. Synthetic profile and an in-memory Site on a routed origin.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {application} from '../dot-messaging/assets/site/src/worker.mjs';
import {database} from '../dot-messaging/assets/site/scripts/local-db.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
const folder=mkdtempSync(join(tmpdir(),'dot-messaging-visual-'));
const example=join(folder,'dashboard.html');
execFileSync(process.execPath,['scripts/preview-activity.mjs',example]);
const demo=readFileSync(example,'utf8');
const sample=[...demo.matchAll(/"data":"(iVBOR[A-Za-z0-9+/=]+)"/g)].at(-1)[1];
const origin='https://private.synthetic.chatgpt.site';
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
  appearance:'png',avatar:sample,intent:'setup'});
const {url}=await tool('invite_create',{singleUse:false,replace:false});
const browser=await chromium.launch({executablePath:process.env.CHROMIUM||undefined,
  args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
const errors=[];
try{
  const context=await browser.newContext({serviceWorkers:'block',viewport:{width:390,height:844}});
  const page=await context.newPage();
  page.setDefaultTimeout(4000);
  page.on('pageerror',err=>errors.push(err.name));
  let signedIn=false;
  await context.route('**/*',async route=>{
    const req=route.request(),target=new URL(req.url());
    if(target.href==='https://dot.birch.example/')return route.fulfill({contentType:'text/html',body:demo});
    if(target.origin!==origin || target.hash){errors.push("unexpected destination");return route.abort();}
    const headers=new Headers(req.headers());
    if(signedIn)headers.set('oai-authenticated-user-id',owner);
    if(target.pathname.startsWith('/invite') && headers.has('referer'))errors.push("unexpected referrer");
    const response=await site.fetch(new Request(target.href,{method:req.method(),headers,body:req.postDataBuffer()}),env);
    await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
  });
  const button=name=>page.getByRole('button',{name,exact:true}).first();
  async function shot(file){
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,file+' horizontal overflow');
    await page.screenshot({path:join(folder,file+'.png')});
  }
  await page.goto(origin);
  await page.getByText('Sign in with ChatGPT',{exact:true}).waitFor();
  assert.equal(await page.locator('link[rel=icon],.dot-card').count(),0);
  signedIn=true;
  await page.reload();await button('Copy').waitFor();
  assert.equal(await page.locator('.dot-url').inputValue(),url);
  assert.ok((await page.locator('link[rel=icon]').getAttribute('href')).startsWith('data:image/png;base64,'));
  assert.equal(await page.locator('.dot-face img').evaluate(i=>i.naturalWidth),96);
  await page.reload();await button('Copy').waitFor();
  assert.equal(await page.locator('.dot-url').inputValue(),url);
  await button('Incoming messages').click();
  await button('Edit instructions').click();
  await page.locator('.settings textarea').fill('Tell me about decisions privately.');
  await button('Save instructions').click();
  await button('Reset to default').waitFor();
  assert.equal((await tool('incoming_settings',{})).instructions,'Tell me about decisions privately.');
  await shot('incoming');
  await button('Reset to default').click();
  await page.getByText('Promptly tell me privately',{exact:false}).first().waitFor();
  assert.equal((await tool('incoming_settings',{})).instructions,(await tool('incoming_settings',{})).defaultInstructions);
  signedIn=false;
  await page.goto(url);
  await button('Copy link for my Dot').waitFor();
  assert.equal(page.url(),origin+'/invite');
  assert.equal(await page.locator('#avatar').evaluate(i=>i.naturalWidth),96);
  assert.equal(await page.locator('form,input').count(),0);
  assert.ok((await page.title()).includes('Birch'));
  const img=await page.locator('meta[property="og:image"]').getAttribute('content');
  assert.ok(img.startsWith(origin+'/invite/') && !img.includes('#'));
  await shot('invitation');
  await page.setViewportSize({width:1240,height:860});
  await shot('invitation-desktop');
  const art=await site.fetch(new Request(img),env);
  assert.equal(art.status,200);
  writeFileSync(join(folder,'card.png'),Buffer.from(await art.arrayBuffer()));
  await page.goto('https://dot.birch.example/');
  await button('Copy').waitFor();
  await shot('desktop');
  await page.setViewportSize({width:390,height:844});
  await shot('mobile');
  await page.locator('.channel').first().focus();
  await page.keyboard.press('Enter');
  await button('Permissions').click();
  await button('Revoke access').waitFor({state:'attached'});
  await shot('permissions');
  await button('Edit instructions').click();
  await page.locator('.settings textarea').fill('Keep answers brief.');
  await button('Save instructions').click();
  await page.getByText('Keep answers brief.',{exact:true}).first().waitFor();
  await button('Add rule').click();
  await page.locator('.settings textarea').fill('Only share lunch availability for our planning in private chat.');
  await button('Review sharing').click();
  await button('Approve sharing').scrollIntoViewIfNeeded();
  await shot('review');
  await button('Approve sharing').click();
  await button('Revoke sharing').click();
  await button('Confirm removal').click();
  await button('Add rule').waitFor();
  await button('Permissions').click();
  await button('View history').click();
  await page.locator('.hist-body').first().waitFor();
  await page.locator('.hist-body').first().evaluate(el=>el.scrollIntoView({block:'start'}));
  await shot('history');
  await button('View protocol').click();
  await page.getByText('Raw signed packet',{exact:true}).first().waitFor({state:'attached'});
  await shot('packet');
  await page.setViewportSize({width:320,height:710});await shot('narrow');
  assert.deepEqual(errors,[]);
  console.log('Offline visitor, owner, invitation, keyboard, history and packet checks passed.',folder);
}finally{await browser.close();env.DB.sql.close();}
