// Generates a private, offline, synthetic preview. Never packaged in the skill or Worker.
import {writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {deflateSync,crc32} from 'node:zlib';
import {historyPanel,logStyles} from '../dot-messaging/assets/site/src/log.mjs';
import {identityPanel,inviteStyles} from '../dot-messaging/assets/site/src/inviteui.mjs';
import {attachmentControl} from '../dot-messaging/assets/site/src/savedfile.mjs';
import {shell,styles} from '../dot-messaging/assets/site/src/ui.mjs';
import {activityDashboard} from '../dot-messaging/assets/site/src/dashboard.mjs';
import {softwareVersion} from '../dot-messaging/assets/site/src/security.mjs';
const target = process.argv[2];
if (!target?.endsWith('.html')) throw Error('Choose a new HTML output path.');
// Deterministic image fixture for an offline attachment inspector.
function marker(){
  const word=n=>{const p=Buffer.alloc(4);p.writeUInt32BE(n);return p;};
  function part(name,data=Buffer.alloc(0)){
    const block=Buffer.concat([Buffer.from(name),data]);
    return Buffer.concat([word(data.length),block,word(crc32(block))]);
  }
  const n=96,bytes=Buffer.alloc(n*(n*3+1));
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const r=Math.hypot(x-47.5,y-47.5);
    const arrow=(Math.abs(x-48)<=4 && y>25 && y<71) ||
      (Math.abs(y-26-Math.abs(x-48))<6 && Math.abs(x-48)<20);
    const color=arrow || (r>39 && r<42)?[255,255,255]:r<42?[24,24,24]:[246,246,246];
    bytes.set(color,y*(n*3+1)+1+x*3);
  }
  const image=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
    part('IHDR',Buffer.concat([word(n),word(n),Buffer.of(8,2,0,0,0)])),
    part('IDAT',deflateSync(bytes)),part('IEND')]);
  return {data:image.toString('base64'),size:image.length,sha256:createHash('sha256').update(image).digest('hex')};
}
async function demo(dashboard,historyBrowser,attachmentControl,identityPanel,image,software) {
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
  const identity={name:'Birch',avatar:image.data,invite:{active:false,singleUse:false,revision:null,pending:false},pending:0};
  let invitationNumber=0;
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
  const saved=new Map();
  for(const [i,channel] of channels.entries()){
    if(channel.status!=='active')continue;
    const selector='demo-'+i;
    channel.history={selector,capacity:i===1?1000:null};
    saved.set(selector,{channel,rows:i===0?rows:[],revision:1});
  }
  channels[0].archive = 'sample-archive';
  const events=[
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
  ].map(([minutes,channel,kind,label,protocol])=>({at:ago(minutes),channel,kind,label,protocol}));
  const packetPage=(items,start=0)=>{
    const index=start ? packets.length-start : 0;
    const slice=items.slice(index,index+2);
    return {items:slice.map(({message,...meta})=>meta),next:index+2<items.length?packets.length-index-2:null};
  };
  const call=async (op,args={})=>{
    const kept=saved.get('demo-0').rows;
    const visible=packets.filter(p=>kept.some(m=>m.message===p.message));
    if(op==='dot_profile'){
      identity.name=args.name;
      if(Object.hasOwn(args,'avatar'))identity.avatar=args.avatar;
      return {updated:true,name:identity.name,avatar:identity.avatar};
    }
    if(op==='invite_create'){
      if(args.replace!==identity.invite.active || (args.replace?args.revision!==identity.invite.revision:'revision' in args))throw Error();
      const revision='10000000-0000-4000-8000-'+String(++invitationNumber).padStart(12,'0');
      identity.invite={active:true,singleUse:args.singleUse,revision,pending:false};
      const token=String.fromCharCode(97+invitationNumber%26).repeat(43);
      return {revision,url:location.origin+'/invite#'+token+'.'+'3'.repeat(64)};
    }
    if(op==='invite_revoke'){
      if(!args.revision || args.revision!==identity.invite.revision)throw Error();
      identity.invite={active:false,singleUse:false,revision:null,pending:false};
      return {revoked:true};
    }
    if(op==='activity'){
      const latest=visible.find(p=>p.kind==='agent.read');
      const agentRead=latest?{at:latest.at,direction:latest.direction}:undefined;
      return {identity:structuredClone(identity),channels:[{...channels[0],agentRead},...channels.slice(1)],
        events:events.filter(e=>!e.protocol || visible.some(p=>p.ref===e.protocol)),asOf:Date.now()};
    }
    if(op==='protocol_page' && args.archive==='sample-archive')return packetPage(visible,args.before);
    if(op==='protocol_detail'){
      const item=visible.find(row=>row.ref===args.ref);
      if(item){
        const message=kept.find(row=>row.message===item.message);
        const receipt=item.kind==='agent.read' || item.kind==='agent.read.ok';
        const data=receipt?{room:'3eb52887-cf14-4303-86db-8c033e18f564',channel:'49cef766-f05d-4fd5-8234-25db8cb106e3',
          peer:'d76d271d-03b3-40d5-ae3f-1c2ce80b3136',message:item.message}:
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
    const {channel,rows:messages}=state;
    const revision='preview-'+state.revision, capacity=channel.history.capacity, count=messages.length;
    const matches=messages.filter(m=>!args.message || args.message===m.message);
    if(op==='conversation_history'){
      const q=(args.query||'').toLowerCase();
      const items=matches.filter(m=>(m.text+' '+(m.attachment?.name||'')).toLowerCase().includes(q));
      return {enabled:true,count,capacity,items,next:null};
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
    const proposed=args.capacity,evict=proposed===null?0:Math.max(0,count-proposed);
    if(op==='history_limit')return {capacity,proposed,count,evict,revision,enabled:true};
    if(op==='set_history_limit' && args.revision===revision && (!evict || args.confirmEviction)){
      channel.history.capacity=proposed;
      state.rows=messages.slice(0,count-evict);
      state.revision++;
      return {enabled:true,capacity:proposed,evicted:evict,count:state.rows.length};
    }
    throw Error('Preview only');
  };
  await dashboard({call,add,historyBrowser,attachmentControl,identityPanel,list:document.querySelector('#list'),status:document.querySelector('#status'),
    when:ms=>new Date(ms).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'long'})});
}
// Scope invitations to an inert .example origin. Never invoke a device share sheet or write to the clipboard.
function previewEnvironment(){
  const location=Object.freeze({origin:'https://dot.birch.example',protocol:'https:'});
  const navigator={clipboard:{writeText:async value=>{
    if(!value.startsWith(location.origin+'/invite#')) throw Error('Demo only');
    document.querySelector('.sample').textContent='Preview · Copy simulated';
  }}};
  return {location,navigator};
}
const js='const {location,navigator}=('+previewEnvironment.toString()+')();await ('+demo.toString()+')('+
  [activityDashboard,historyPanel,attachmentControl,identityPanel].map(f=>f.toString()).join(',')+','+JSON.stringify(marker())+','+JSON.stringify(softwareVersion)+');';
const css=styles+(styles.includes(logStyles)?'':logStyles)+(styles.includes(inviteStyles)?'':inviteStyles)+
  ' .sample{margin-left:auto;background:#f1f1f1;color:#333;border-radius:.65rem;padding:.4rem .7rem;font-size:.82rem;letter-spacing:0}';
const digest=text=>"'sha256-"+createHash('sha256').update(text).digest('base64')+"'";
const policy="default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; img-src blob: data:; style-src "+digest(css)+"; script-src "+digest(js);
const html=shell.replace(/<section id="install"[\s\S]*?<\/section>/,'').replace(/<nav hidden[\s\S]*?<\/nav>/,'<span class="sample">Preview · Sample data only</span>')
  .replace('<title>Dot Messaging</title>','<title>Dot Messaging · Sample activity</title><meta http-equiv="Content-Security-Policy" content="'+policy+'">')
  .replace('<link rel="stylesheet" href="/styles.css">','<style>'+css+'</style>')
  .replace('<script type="module" src="/client.js"></script>','<script type="module">'+js+'</script>');
if (/\bfetch\s*\(|<(?:script|link|img|a)\b[^>]*\b(?:href|src)\s*=|chatgpt\.site|https?:\/\/(?=[\w.:-])(?![\w.-]+\.example\b)/i.test(html)) throw Error('Offline demo required');
writeFileSync(target,html);
