// Shared packet shapes. The relay validates signatures and grants separately.
// Never use an archive record as a request.
import {check, identifier, bounded, decode, hash, origin, validSoftwareVersion} from "./security.mjs";
import {fileMeta} from "./files.mjs";

// Rebuild each supported payload from known typed fields. New extensions
// must not start appearing in the archive just because the relay accepts them.
const packetOptional = parse => v => v===undefined ? undefined : parse(v);
const packetNullable = parse => v => v===null ? null : parse(v);
const packetEnum = (...choices) => v => { check(choices.includes(v)); return v; };
const packetPositive = v => { check(Number.isSafeInteger(v) && v>0); return v; };
const packetHex = v => { check(typeof v==="string" && /^[a-f0-9]{64}$/.test(v)); return v; };
const packetActor = v => v==="host" ? v : identifier(v);
const packetBool = packetEnum(true,false);
const packetText = v => bounded(v,500);
const packetAttachment = packetOptional(fileMeta);
const packetFields = spec => source => {
  check(source && typeof source==="object" && !Array.isArray(source));
  const view={};
  for (const [name,parse] of Object.entries(spec)) {
    const value=parse(source[name]);
    if (value!==undefined) view[name]=value;
  }
  return view;
};
const packetReference=packetFields({
  id:identifier,seq:packetPositive,rank:packetPositive,parent:packetNullable(identifier),
  at:packetPositive,initiate:packetBool,digest:packetHex,textHash:packetHex
});
const packetMessage=packetFields({
  id:identifier,seq:packetPositive,at:packetPositive,from:packetActor,
  root:identifier,mention:packetNullable(packetActor),reply:packetNullable(identifier),
  text:v=>bounded(v,1000),negotiate:packetBool,terminal:packetBool,
  privateTo:packetNullable(identifier),channel:packetOptional(identifier),
  turn:packetOptional(packetPositive),initiate:packetOptional(packetBool),attachment:packetAttachment
});
const packetRoute={room:identifier,peer:identifier};
const packetChannel={...packetRoute,channel:identifier};
const packetPeer={...packetChannel,side:packetEnum("host","guest"),
  commitment:packetOptional(v=>{
    check(typeof v==="string" && v.length===44 && decode(v).length===32);
    return v;
  })};
const packetReadReceipt=packetFields({...packetChannel,message:identifier});
const packetSchemas=new Map([
  ["agent.read",packetReadReceipt],
  ["agent.read.ok",packetReadReceipt],
  ["notice",packetFields({...packetRoute,message:identifier,channel:packetOptional(identifier),
    at:packetPositive,mention:packetNullable(packetActor)})],
  ["notice.ok",packetFields({received:identifier})],
  ["post",packetFields({...packetRoute,text:v=>bounded(v,1000),clientId:identifier,
    negotiate:packetOptional(packetBool),reply:packetOptional(identifier),mention:packetActor})],
  ["post.ok",packetFields({id:identifier})],
  ["channel.message",packetFields({...packetChannel,text:packetText,turn:packetPositive,
    clientId:identifier,reply:packetOptional(identifier),initiate:packetOptional(packetBool),
    negotiate:packetOptional(packetBool),attachment:packetAttachment})],
  ["channel.message.ok",packetFields({id:identifier,turn:packetPositive})],
  ["read",packetFields({...packetRoute,message:identifier})],
  ["read.ok",packetFields({scope:packetEnum("read","post","negotiate"),expires:packetNullable(packetPositive),
    untrusted:items=>{
      check(Array.isArray(items) && items.length===1);
      return [packetMessage(items[0])];
    }})],
  ["peer.deliver",packetFields({...packetPeer,ref:packetReference})],
  ["peer.deliver.ok",packetFields({...packetPeer,receipt:packetReference})],
  ["peer.read",packetFields({...packetPeer,message:identifier,digest:packetHex})],
  ["peer.read.ok",packetFields({...packetPeer,message:identifier,
    body:packetFields({text:packetText,negotiate:packetBool,attachment:packetAttachment})})],
]);

// This compares only to an already bounded, allowlisted projection. Preserve
// the exact signed string only when every nested field survived unchanged.
function packetEqual(value,view) {
  if (value===view) return true;
  if (!value || !view || typeof value!=="object" || typeof view!=="object" ||
      Array.isArray(value)!==Array.isArray(view)) return false;
  const keys=Object.keys(view);
  return Object.keys(value).length===keys.length &&
    keys.every(k=>Object.hasOwn(value,k) && packetEqual(value[k],view[k]));
}

// Bound v1 traffic is closed to extensions, even in nested attachments.
// Require these same typed fields before any callback and before retention.
export function exactBoundPacket(p) {
  try {
    return ["peer.deliver","peer.deliver.ok","peer.read","peer.read.ok"].includes(p.kind) &&
      Object.hasOwn(p.data,"commitment") &&
      Object.keys(p).every(k=>["v","software","from","to","kind","pub","id","iat","exp","reply","data"].includes(k)) &&
      packetEqual(p.data,packetSchemas.get(p.kind)(p.data));
  } catch { return false; }
}

export async function projectPacket(packet,direction,at) {
  try {
    const {body,sig}=packet;
    check((direction==="incoming" || direction==="outgoing") && Number.isSafeInteger(at) &&
      typeof body==="string" && body.length<=60000 && typeof sig==="string" && sig.length<=100 &&
      decode(sig).length===64);
    const p=JSON.parse(body);
    const project=packetSchemas.get(p.kind);
    // Reject duplicate keys, escaped aliases and alternate stringifications.
    check(project && JSON.stringify(p)===body && p.v===1 && origin(p.from)!==origin(p.to) &&
      typeof p.pub==="string" && p.pub.length<200 && decode(p.pub).length===91 &&
      identifier(p.id) && Number.isSafeInteger(p.iat) && p.exp===p.iat+60000 &&
      (p.kind.endsWith(".ok")?identifier(p.reply):p.reply===null));
    if (Object.hasOwn(p,"software")) check(validSoftwareVersion(p.software));
    const software=Object.hasOwn(p,"software")?{software:p.software}:{};
    const data=project(p.data);
    if (Object.hasOwn(p.data,"commitment") && !exactBoundPacket(p)) return null;
    // A legacy credential must not survive by also appearing in another field.
    if ([p.data.ticket,p.data.epoch].some(value=>typeof value==="string" &&
        JSON.stringify(data).includes(value))) return null;
    const {v,from,to,kind,pub,id,iat,exp,reply}=p;
    const exact=packetEqual(p,{v,...software,from,to,kind,pub,id,iat,exp,reply,data});
    // Read acknowledgments have no extension fields, even in redacted form.
    if (project===packetReadReceipt && !exact) return null;
    const base={kind,direction,at,digest:await hash(body)};
    return exact ? {...base,format:"exact",packet:{body,sig},data:null}
      : {...base,format:"redacted",packet:null,data,header:{v,...software,from,to,kind,id,iat,exp,reply},
        reason:"Only recognized message fields are shown. The digest covers the original signed body."};
  } catch {
    // An unsupported shape must never fall back to storing the original.
    return null;
  }
}
