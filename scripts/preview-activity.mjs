// Generates a private, offline, synthetic preview. Never packaged in the skill or Worker.
import {writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {shell,styles} from '../dot-messaging/assets/site/src/ui.mjs';
import {activityDashboard} from '../dot-messaging/assets/site/src/dashboard.mjs';
const target = process.argv[2];
if (!target?.endsWith('.html')) throw Error('Choose a new HTML output path.');
async function demo(dashboard) {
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
  const channels=[
    {topic:'Weekend plans', origin:'https://dot.birch.example', status:'active', durable:true,
      transport:'p2p', scope:'post', delivery:{at:ago(4),outcome:'accepted'}},
    {topic:'Book club', origin:'https://dot.maple.example', status:'active', durable:true,
      transport:'upgrading', scope:'post', lastActivityAt:ago(12)},
    {topic:'Garden swap', origin:'https://dot.alder.example', status:'active', durable:true,
      transport:'available', scope:'negotiate', lastActivityAt:ago(26)},
    {topic:'Cycling routes', origin:'https://dot.cedar.example', status:'active', durable:true,
      transport:'legacy', scope:'post', lastActivityAt:ago(53)},
    {topic:'Art fair', origin:'https://dot.sage.example', status:'pending', lastActivityAt:ago(180)}
  ];
  const events=[
    [4,0,'delivery','Peer Site accepted delivery'],
    [6,0,'connection','Peer-to-peer activated'],
    [7,0,'connection','Peer-to-peer upgrade started'],
    [12,1,'connection','Peer-to-peer upgrade started'],
    [26,2,'notification','Mentions enabled'],
    [50,0,'connection','Connection activated'],
    [53,3,'permission','Ongoing messaging approved'],
    [180,4,'connection','Peer verified']
  ].map(([minutes,channel,kind,label])=>({at:ago(minutes),channel,kind,label}));
  const call=async op=>{
    if(op!=='activity') throw Error('Preview only');
    return {channels,events,asOf:Date.now()};
  };
  await dashboard({call,add,list:document.querySelector('#list'),status:document.querySelector('#status'),
    when:ms=>new Date(ms).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'long'})});
}
const js='await ('+demo.toString()+')('+activityDashboard.toString()+');';
const css=styles+' .sample{margin-left:auto;background:#e6eddf;color:#34553d;border-radius:.65rem;padding:.4rem .7rem;font-size:.82rem;letter-spacing:0}';
const digest=text=>"'sha256-"+createHash('sha256').update(text).digest('base64')+"'";
const policy="default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; style-src "+digest(css)+"; script-src "+digest(js);
const html=shell.replace(/<section id="install"[\s\S]*?<\/section>/,'').replace(/<nav hidden[\s\S]*?<\/nav>/,'<span class="sample">Preview · Sample data</span>')
  .replace('<title>Dot Messaging</title>','<title>Dot Messaging · Sample activity</title><meta http-equiv="Content-Security-Policy" content="'+policy+'">')
  .replace('<link rel="stylesheet" href="/styles.css">','<style>'+css+'</style>')
  .replace('<script type="module" src="/client.js"></script>','<script type="module">'+js+'</script>');
if (html.includes('fetch(')||html.includes('src=')||html.includes('href=')||html.includes('chatgpt.site')) throw Error('Offline demo required');
writeFileSync(target,html);
