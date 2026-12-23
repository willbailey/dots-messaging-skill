import {createServer} from 'node:http';
import worker from '../src/worker.mjs';
const ROOM_ORIGIN='https://preview.synthetic.chatgpt.site';
createServer(async(req,res)=>{
 if (req.method!=='GET'||!['/','/client.js','/styles.css'].includes(req.url)) {res.writeHead(401); res.end();return}
 const r=await worker.fetch(new Request(ROOM_ORIGIN+req.url),{ROOM_ORIGIN});
 res.writeHead(r.status,Object.fromEntries(r.headers));res.end(Buffer.from(await r.arrayBuffer()));
}).listen(5173,'127.0.0.1');
