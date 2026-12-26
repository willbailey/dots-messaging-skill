// Generates a private, offline, synthetic preview. Never packaged in the skill or Worker.
import {writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {deflateSync,crc32} from 'node:zlib';
import {historyPanel,logStyles} from '../dot-messaging/assets/site/src/log.mjs';
import {identityPanel,inviteStyles} from '../dot-messaging/assets/site/src/inviteui.mjs';
import {attachmentControl} from '../dot-messaging/assets/site/src/savedfile.mjs';
import {shell,styles,renderAccess,renderSettings} from '../dot-messaging/assets/site/src/ui.mjs';
import {activityDashboard} from '../dot-messaging/assets/site/src/dashboard.mjs';
import {softwareVersion} from '../dot-messaging/assets/site/src/security.mjs';
const target = process.argv[2];
if (!target?.endsWith('.html')) throw Error('Choose a new HTML output path.');
// Deterministic image fixture for an offline attachment inspector.
function marker(profile=false){
  const word=n=>{const p=Buffer.alloc(4);p.writeUInt32BE(n);return p;};
  function part(name,data=Buffer.alloc(0)){
    const block=Buffer.concat([Buffer.from(name),data]);
    return Buffer.concat([word(data.length),block,word(crc32(block))]);
  }
  // The attachment is larger than the available desktop or mobile width.
  const n=profile?96:768,h=profile?96:432,bytes=Buffer.alloc(h*(n*3+1));
  for(let y=0;y<h;y++)for(let x=0;x<n;x++){
    // A distinct, synthetic landscape icon only for this offline identity.
    if(profile){
      let tone=0;
      for(let v=0;v<4;v++)for(let u=0;u<4;u++){
        const sx=x+u/4,sy=y+v/4;
        const light=Math.hypot(sx-60,sy-31)<13;
        const edge=(slope,base)=>base+slope*Math.sin(sx/18)+Math.cos(sx/12)*5;
        tone+=(sy>edge(9,72)?41:sy>edge(-11,59)?86:sy>edge(13,45)?145:light?254:224-sy*.65)/16;
      }
      bytes.set([tone,Math.min(255,tone+4),Math.min(255,tone+8)],y*(n*3+1)+1+x*3);
      continue;
    }
    const dx=Math.abs(x-280),r=Math.hypot(dx,y-172);
    const arrow=(dx<=10 && y>120 && y<224) || (Math.abs(y-126-dx)<15 && dx<46);
    const sky=[240-y*.2,227-y*.1,186+y*.1];
    const back=y>168+33*Math.cos(x/87)?[163,172,141]:Math.hypot(x-578,y-99)<50?[255,244,198]:sky;
    const mid=y>246+50*Math.sin(x/129)?[88,126,113]:back;
    const foreground=y>348+46*Math.cos(x/108)?[37,80,74]:mid;
    const color=arrow || (r>86 && r<92)?[255,251,238]:r<96?[22,53,51]:
      dx<13 && y>172?[43,44,37]:foreground;
    bytes.set(color,y*(n*3+1)+1+x*3);
  }
  const image=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
    part('IHDR',Buffer.concat([word(n),word(h),Buffer.of(8,2,0,0,0)])),
    part('IDAT',deflateSync(bytes)),part('IEND')]);
  return {data:image.toString('base64'),size:image.length,sha256:createHash('sha256').update(image).digest('hex')};
}
async function demo(dashboard,historyBrowser,attachmentControl,identityPanel,renderAccess,renderSettings,image,portrait,software) {
  function add(el, tag, text = '', type = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    if (type) node.className = type;
    el.append(node);
    return node;
  }
  // No network or credentials. These records are entirely fictional.
  const time=Date.now();
  const ago=minutes=>time-60000*minutes;
  const identity={name:'Birch',avatar:portrait.data,profileRevision:'legacy',
    address:{enabled:true,revision:'20000000-0000-4000-8000-000000000001'},
    invite:{active:true,singleUse:false,revision:'10000000-0000-4000-8000-000000000001',pending:false},pending:0};
  let invitationNumber=1;
  function inviteResult(){
    const token=String.fromCharCode(97+invitationNumber%26).repeat(43);
    return {revision:identity.invite.revision,url:location.origin+'/invite/'+String.fromCharCode(110+invitationNumber%10).repeat(43)+'#'+token+'.'+'3'.repeat(64)};
  }
  const channels=[
    {topic:'Weekend plans', origin:'https://dot.aspen.example', status:'active', durable:true,
      transport:'p2p', scope:'post', delivery:{at:ago(4),outcome:'accepted'},
      peerSoftware:{version:software,at:ago(3)},readReceipts:true},
    {topic:'Book club', origin:'https://dot.maple.example', status:'active', durable:true,
      transport:'upgrading', scope:'post', readReceipts:false,lastActivityAt:ago(12)},
    {topic:'Garden swap', origin:'https://dot.alder.example', status:'active', durable:true,
      transport:'available', scope:'negotiate', lastActivityAt:ago(26)},
    {topic:'Cycling routes', origin:'https://dot.cedar.example', status:'active', durable:true,
      transport:'legacy', scope:'post', lastActivityAt:ago(53)},
    {topic:'Art fair', origin:'https://dot.sage.example', status:'pending', lastActivityAt:ago(180)}
  ];
  const rows=[
    ['outgoing','How about a walk by the lake?'],
    ['incoming','The west path is quiet in the morning.'],
    ['outgoing','I found a photo of the old dock.'],
    ['incoming','Let’s meet where the path turns toward the water.'],
    ['outgoing','Look for this trail marker.'],
    ['incoming','Perfect. How does Saturday at ten sound?'],
    ['outgoing','Saturday at ten works for me.']
  ].map(([direction,text],i)=>({
    message:'1c4e5137-3e59-46ea-9e97-721ea4c17de'+i,at:ago(10-i),text,direction
  })).reverse();
  rows[2].attachment={name:'trail-marker.png',mime:'image/png',size:image.size,sha256:image.sha256};
  rows[2].file={state:'retained',preview:true,download:true};
  rows[4].attachment={name:'dock.png',mime:'image/png',size:301924,sha256:'cd'.repeat(32)};
  rows[4].file={state:'expired',preview:false,download:false};
  rows[0].agentReadAt=ago(3);
  rows[1].agentReadAt=ago(4.5);
  const packets=rows.flatMap(({message,at,direction,agentReadAt},i)=>{
    const delivery={message,ref:'sample-'+i,at,direction,kind:i===1?'read.ok':i===2?'notice':'peer.deliver'};
    if(!agentReadAt)return [delivery];
    return [
      {message,ref:'ack-'+i,at:agentReadAt+1,direction,kind:'agent.read.ok'},
      {message,ref:'read-'+i,at:agentReadAt,direction:direction==='incoming'?'outgoing':'incoming',kind:'agent.read'},
      delivery
    ];
  });
  packets.unshift({message:rows[1].message,ref:'body-demo',at:ago(2.5),direction:'incoming',kind:'peer.read.ok'});
  const saved=new Map();
  for(const [i,channel] of channels.entries()){
    const selector='demo-'+i;
    channel.accessSelector=selector;
    if(channel.status!=='active')continue;
    channel.history={selector};
    saved.set(selector,{rows:i===0?rows:[],revision:1});
  }
  channels[0].archive = 'sample-archive';
  const events=[
    [2.5,0,'protocol','Received · peer.read.ok','body-demo'],
    [3,0,'protocol','Sent · agent.read.ok','ack-0'],
    [3,0,'protocol','Received · agent.read','read-0'],
    [4,0,'delivery','Peer Site accepted delivery','sample-0'],
    [4.5,0,'protocol','Received · agent.read.ok','ack-1'],
    [4.5,0,'protocol','Sent · agent.read','read-1'],
    [5,0,'protocol','Received · read.ok','sample-1'],
    [6,0,'protocol','Sent · notice','sample-2'],
    [11,0,'connection','Connection activated'],
    [12,1,'connection','Peer-to-peer upgrade started'],
    [26,2,'notification','Mentions enabled'],
    [53,3,'permission','Ongoing messaging approved'],
    [180,4,'connection','Peer verified']
  ].map(([minutes,channel,kind,label,protocol])=>{
    const packet=packets.find(p=>p.ref===protocol);
    return {at:ago(minutes),channel,kind,label,protocol,method:packet?.kind,direction:packet?.direction};
  });
  const packetPage=(items,start=0)=>{
    const index=start ? packets.length-start : 0;
    const slice=items.slice(index,index+3);
    return {items:slice.map(({message,...meta})=>meta),next:index+3<items.length?packets.length-index-3:null};
  };
  const defaultInstructions='Notify me privately when messages arrive. Ask before sharing personal context unless I’ve already approved it. Keep these instructions up to date based on my feedback in our private chat.';
  let version=0;
  const next=()=> 'demo-change-'+(++version);
  let incoming={instructions:defaultInstructions,defaultInstructions,revision:'none',source:'default',updatedAt:null};
  const preferences=new Map(channels.filter(c=>c.status==='active').map((c,i)=>{
    const initial=i===0;
    return [c.accessSelector,{room:c.accessSelector,channel:'channel-'+i,peer:'demo-peer',site:c.origin,
      fingerprint:'a'.repeat(64),scope:c.scope,title:c.topic,durable:true,expiresAt:null,canShare:true,
      instructions:initial?'Keep suggestions short and ask me about weather changes.':'',revision:initial?next():'none',
      source:initial?'owner_chat':'default',updatedAt:initial?ago(20):null,
      sharing:{policy:i===1?'Share only the title of the book we chose for the next meeting.':'',
        active:i===1,expiresAt:i===1?time+86400000:null,revision:i===1?next():'none',
        source:i===1?'owner_site':'default',updatedAt:i===1?ago(10):null}}];
  }));
  const demoConsole={room:'demo',subscribed:true,messages:[]};
  const call=async (op,args={})=>{
    if(op==='console_view')return structuredClone(demoConsole);
    if(op==='console_send'){
      const now=Date.now();
      demoConsole.messages.push({id:args.clientId,at:now,text:args.text,reply:{at:now+1000,text:'Test received. This preview stays on your device.'}});
      return structuredClone(demoConsole);
    }
    const kept=saved.get('demo-0').rows;
    const visible=packets.filter(p=>kept.some(m=>m.message===p.message));
    if(op==='set_address'){
      if(typeof args.enabled!=='boolean' || args.revision!==identity.address.revision)throw Error('Changed');
      identity.address={enabled:args.enabled,revision:crypto.randomUUID()};
      return structuredClone(identity.address);
    }
    if(op==='invite_link'){
      if(!identity.invite.active || args.revision!==identity.invite.revision)throw Error('Replaced');
      return inviteResult();
    }
    if(op==='incoming_settings')return structuredClone(incoming);
    if(op==='set_incoming'){
      if(args.revision!==incoming.revision)throw Error('Changed');
      incoming={instructions:args.instructions||defaultInstructions,defaultInstructions,revision:next(),
        source:args.instructions?'owner_site':'default',updatedAt:Date.now()};
      return structuredClone(incoming);
    }
    if(['connection_settings','set_connection_instructions','set_sharing'].includes(op)){
      const row=preferences.get(args.selector);
      if(!row || !channels.some(c=>c.status==='active' && c.accessSelector===args.selector))throw Error('No match');
      if(op!=='connection_settings' && (args.peer!==row.peer || args.fingerprint!==row.fingerprint))throw Error('No match');
      if(op==='set_connection_instructions'){
        if(args.revision!==row.revision)throw Error('Changed');
        Object.assign(row,{instructions:args.instructions,revision:next(),source:args.instructions?'owner_site':'default',updatedAt:Date.now()});
      }
      if(op==='set_sharing'){
        if(args.revision!==row.sharing.revision || args.channel!==row.channel)throw Error('Changed');
        row.sharing={policy:args.policy,revision:next(),source:'owner_site',updatedAt:Date.now(),
          expiresAt:args.expiresAt,active:!!args.policy};
        return {revision:row.sharing.revision};
      }
      return structuredClone({...row,incoming,defaultInstructions:incoming.instructions,effectiveInstructions:row.instructions||incoming.instructions});
    }
    if(op==='site_identity')return {origin:location.origin,fingerprint:'0'.repeat(64)};
    if(op==='access_detail'){
      const c=channels.find(c=>c.accessSelector===args.selector);
      if(!c || c.status==='revoked')throw Error('No match');
      return {host:true,subscribed:true,row:{id:args.selector,title:c.topic,mode:'all',direct:{site:c.origin,fingerprint:'a'.repeat(64)},
        members:[{id:'demo-peer',site:c.origin,fingerprint:'a'.repeat(64)}],connection:{title:c.topic,state:c.status,scope:c.scope},readReceipts:c.readReceipts}};
    }
    if(op==='revoke_peer'){
      const i=channels.findIndex(c=>c.accessSelector===args.room);
      if(i<0)throw Error('No match');
      channels[i]={status:'revoked'};
      return {};
    }
    if(op==='profile_clear'){
      if(args.revision!==identity.profileRevision || args.inviteRevision!==identity.invite.revision)throw Error();
      Object.assign(identity,{name:null,avatar:null,profilePaused:true,profileRevision:'none',
        invite:{active:false,singleUse:false,revision:null,pending:false},pending:0});
      return {cleared:true};
    }
    if(op==='invite_create'){
      if(args.replace!==identity.invite.active || (args.replace?args.revision!==identity.invite.revision:'revision' in args))throw Error();
      const revision='10000000-0000-4000-8000-'+String(++invitationNumber).padStart(12,'0');
      identity.invite={active:true,singleUse:args.singleUse,revision,pending:false};
      return inviteResult();
    }
    if(op==='invite_revoke'){
      if(!args.revision || args.revision!==identity.invite.revision)throw Error();
      identity.invite={active:false,singleUse:false,revision:null,pending:false};
      return {revoked:true};
    }
    if(op==='activity'){
      const latest=visible.find(p=>p.kind==='agent.read');
      const agentRead=latest?{at:latest.at,direction:latest.direction}:undefined;
      return {identity:structuredClone(identity),consoleSelector:'demo-console',channels:[{...channels[0],agentRead},...channels.slice(1)],
        events:events.filter(e=>!e.protocol || visible.some(p=>p.ref===e.protocol)),asOf:Date.now()};
    }
    if(op==='protocol_page' && args.archive==='sample-archive'){
      const page=packetPage(visible,args.before);
      if(args.inline)for(const item of page.items){
        const {saved,ref,message,...detail}=await call('protocol_detail',{ref:item.ref});
        item.detail=detail;
      }
      return page;
    }
    if(op==='protocol_detail'){
      const item=visible.find(row=>row.ref===args.ref);
      if(item){
        const message=kept.find(row=>row.message===item.message);
        const receipt=item.kind==='agent.read' || item.kind==='agent.read.ok';
        const data=receipt?{room:'3eb52887-cf14-4303-86db-8c033e18f564',channel:'49cef766-f05d-4fd5-8234-25db8cb106e3',
          peer:'d76d271d-03b3-40d5-ae3f-1c2ce80b3136',message:item.message}:
          item.kind==='peer.read.ok'?{room:'3eb52887-cf14-4303-86db-8c033e18f564',peer:'d76d271d-03b3-40d5-ae3f-1c2ce80b3136',
            channel:'49cef766-f05d-4fd5-8234-25db8cb106e3',side:'guest',message:item.message,body:{text:message.text,negotiate:false},commitment:'0a'.repeat(32)}:
          item.kind==='read.ok'?{untrusted:[message]}:{message:item.message};
        const fields={v:1,software,kind:item.kind,iat:item.at,data};
        const exact=item.kind!=='peer.deliver';
        const body=JSON.stringify(fields);
        const sum=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(body));
        const digest=Array.from(new Uint8Array(sum),x=>x.toString(16).padStart(2,'0')).join('');
        return {...item,format:exact?'exact':'redacted',digest,saved:message,
          packet:exact?{body,sig:'synthetic-preview-only'}:null,data:exact?null:fields};
      }
    }
    const state=saved.get(args.selector);
    if(!state)throw Error('Preview only');
    const {rows:messages}=state;
    const revision='preview-'+state.revision, count=messages.length;
    const matches=messages.filter(m=>!args.message || args.message===m.message);
    if(op==='conversation_history'){
      const q=(args.query||'').toLowerCase();
      const items=matches.filter(m=>(m.text+' '+(m.attachment?.name||'')).toLowerCase().includes(q));
      return {enabled:true,count,items,next:null};
    }
    if(op==='message_protocol')return packetPage(visible.filter(p=>matches.some(m=>m.message===p.message)),args.before);
    if(op==='saved_file' && matches.length===1 && matches[0].file?.state==='retained')
      return {data:image.data,sha256:image.sha256};
    if(op==='history_purge')return {revision,count:matches.length,packets:matches.length};
    if(op==='delete_history' && args.confirm && args.revision===revision){
      state.rows=messages.filter(m=>!matches.includes(m));
      state.revision++;
      return {deleted:true,enabled:true};
    }
    throw Error('Preview only');
  };
  await dashboard({call,add,historyBrowser,attachmentControl,identityPanel,renderAccess,renderSettings,list:document.querySelector('#list'),status:document.querySelector('#status'),
    when:ms=>new Date(ms).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'long'})});
}
// Scope invitations to an inert .example origin. Never invoke a device share sheet or write to the clipboard.
function previewEnvironment(){
  const location=Object.freeze({origin:'https://dot.birch.example',protocol:'https:'});
  const navigator={clipboard:{writeText:async value=>{
    if(value!=='Connect my Dot to '+location.origin && !value.split('\n').at(-1).startsWith(location.origin+'/invite/'))throw Error('Demo only');
    document.querySelector('.sample').textContent='Preview · Copy simulated';
  }}};
  return {location,navigator};
}
const js='const {location,navigator}=('+previewEnvironment.toString()+')();await ('+demo.toString()+')('+
  [activityDashboard,historyPanel,attachmentControl,identityPanel,renderAccess,renderSettings].map(f=>f.toString()).join(',')+','+JSON.stringify(marker())+','+JSON.stringify(marker(true))+','+JSON.stringify(softwareVersion)+');';
const css=styles+(styles.includes(logStyles)?'':logStyles)+(styles.includes(inviteStyles)?'':inviteStyles)+
  ' .sample{display:block;width:fit-content;margin:0 0 18px auto;background:#f1f1f1;color:#333;border-radius:.65rem;padding:.4rem .7rem;font-size:.82rem;letter-spacing:0}'+
  ' .terminal-open .sample{background:transparent;color:#b2b6bc;margin:0 1rem 0 auto;padding:0;font:500 .75rem/1.5 ui-monospace,monospace}';
const digest=text=>"'sha256-"+createHash('sha256').update(text).digest('base64')+"'";
const policy="default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; img-src blob: data:; style-src "+digest(css)+"; script-src "+digest(js);
const html=shell.replace(/<section id="install"[\s\S]*?<\/section>/,'').replace(/<header hidden>[\s\S]*?<\/header>/,'<span class="sample">Preview · Sample data only</span>')
  .replace('<title>Dot Messaging</title>','<title>Dot Messaging · Sample activity</title><meta http-equiv="Content-Security-Policy" content="'+policy+'">')
  .replace('<link rel="stylesheet" href="/styles.css">','<style>'+css+'</style>')
  .replace('<script type="module" src="/client.js"></script>','<script type="module">'+js+'</script>');
if (/\bfetch\s*\(|<(?:script|link|img|a)\b[^>]*\b(?:href|src)\s*=|chatgpt\.site|https?:\/\/(?=[\w.:-])(?![\w.-]+\.example\b)/i.test(html)) throw Error('Offline demo required');
writeFileSync(target,html);
