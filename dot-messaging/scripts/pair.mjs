// Offline and read-only. No chat text, access grants, tokens or secrets in the output.
import {origin,identifier} from "../assets/site/src/security.mjs";
import {fileURLToPath} from "node:url";
import {resolve} from "node:path";
function pin(value) {
  if(typeof value!=="string" || !/^[a-f0-9]{64}$/.test(value)) throw Error("Use the full 64-digit public fingerprint");
  return value;
}
export function card({origin:site,fingerprint},channel){
  const fields=["Dot Messaging v1","Site "+origin(site),"Fingerprint "+pin(fingerprint)];
  if(channel!==undefined)fields.push("Channel "+identifier(channel));
  return fields.join("\n");
}
export function parseCard(raw){
  if(typeof raw!=="string" || raw.length>400)throw Error("Invalid card");
  const lines=raw.replaceAll("\r\n","\n").replace(/\n$/,"").split("\n");
  if (/^Dot Messaging v[1-9][0-9]{0,4}$/.test(lines[0]) && lines[0]!=="Dot Messaging v1")
    throw Error("Unsupported card format. Check the official local update before pairing.");
  const result={origin:lines[1]?.slice(5),fingerprint:lines[2]?.slice(12)};
  if(lines.length===4)result.channel=lines[3]?.slice(8);
  if(card(result,result.channel)!==lines.join("\n"))throw Error("Use only the original card");
  return result;
}
// This comparison validates a known pin. The signed Site exchange still has to succeed.
export function matchCard(raw,expected){
  const c=parseCard(raw);
  if(c.origin!==origin(expected.origin)||c.fingerprint!==pin(expected.fingerprint)||
     (expected.channel!==undefined&&c.channel!==identifier(expected.channel)))throw Error("Peer changed. Stop and re-verify.");
  return c;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const [mode,...args]=process.argv.slice(2);
    if(mode==="make"&&(args.length===2||args.length===3))console.log(card({origin:args[0],fingerprint:args[1]},args[2]));
    else if(mode==="check"&&!args.length){
      let data="";
      process.stdin.setEncoding("utf8");
      for await(const block of process.stdin){data+=block;if(data.length>400)throw Error()}
      console.log(JSON.stringify(parseCard(data)));
    }else throw Error();
  }catch(e){console.error(e.message.startsWith("Unsupported card format.") ? e.message : "Invalid public card. Ask for a fresh original and compare the complete fingerprint.");process.exitCode=1}
}
