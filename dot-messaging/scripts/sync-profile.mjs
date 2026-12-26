// Local installer adapter, never bundled into a Worker. The primary Dot supplies
// its own supported, authenticated tool bindings. No profile URLs or tokens.
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {origin,bounded} from "../assets/site/src/security.mjs";

const maxInput=4194304;
const helper=fileURLToPath(new URL("./profile-avatar.py",import.meta.url));
function imageBytes(image){
  if(image instanceof Uint8Array && image.length && image.length<=maxInput)return image;
  // Only a binary result or canonical base64 in a typed image block. Reject
  // strings, remote files and every URI, including data: and file:.
  if(image?.type!=="image" || typeof image.data!=="string" || !image.data ||
    image.data.length>Math.ceil(maxInput/3)*4 ||
    !/^image\/(png|jpeg|webp)$/.test(image.mimeType))return;
  const bytes=Buffer.from(image.data,"base64");
  if(image.mimeType==="image/png" && bytes.subarray(0,8).toString("hex")!=="89504e470d0a1a0a")return;
  if(bytes.length<=maxInput && bytes.toString("base64")===image.data)return bytes;
}
function prepare(image){
  const bytes=imageBytes(image);
  if(!bytes)return;
  const out=spawnSync("python3",["-I",helper],{input:bytes,timeout:8000,
    maxBuffer:16384,windowsHide:true,stdio:["pipe","pipe","ignore"]});
  if(out.status!==0 || !out.stdout?.length || out.stdout.length>10924)return;
  const png=out.stdout.toString("ascii");
  if(png.startsWith("iVBORw0KGgo") && Buffer.from(png,"base64").toString("base64")===png)return png;
}
// The isolated V8 helper and Node use the same rules for a trusted self reply.
// Only parse the bound primary tool's result, never chat text or a user object.
function profileParts(reply) {
  function valid(obj) {
    return obj && typeof obj==="object" && !Array.isArray(obj) &&
      !obj.error && !obj.isError && !obj.is_error && obj.success!==false && obj.ok!==false;
  }
  if(!valid(reply)) throw Error("lookup_failed");
  const blocks=reply.content??[];
  if(!Array.isArray(blocks) || blocks.length>2) throw Error("invalid_blocks");
  const images=blocks.filter(b=>b?.type==="image");
  const texts=blocks.filter(b=>b?.type==="text");
  if(texts.length>1 || blocks.some(b=>!valid(b))) throw Error("invalid_blocks");
  let profile=reply.structuredContent??reply;
  if(!valid(profile) || (profile!==reply && ("name" in reply || "image" in reply)))
    throw Error("ambiguous_profile");
  const text=texts[0]?.text;
  if(texts.length && (typeof text!=="string" || text.length>16384)) throw Error("invalid_text");
  if(!Object.hasOwn(profile,"name")) {
    // One typed JSON object, optionally accompanied by one PNG in either order.
    if(profile!==reply || !text || images.length>1 || (images.length && images[0].mimeType!=="image/png") ||
       "image" in reply) throw Error("missing_profile");
    profile=JSON.parse(text);
    // JSON.parse silently drops duplicate fields, even when keys are escaped.
    // Count structural colons before and after parsing, ignoring string contents.
    const fields=s=>s.replace(/"(?:[^"\\]|\\.)*"/g,"").split(":").length;
    if(!valid(profile) || !Object.hasOwn(profile,"name") ||
       fields(text)!==fields(JSON.stringify(profile)) || profile.image!=null ||
       profile.images!=null || profile.avatar!=null) throw Error("ambiguous_profile");
  } else if(text && /^\s*[\[{]/.test(text)) {
    throw Error("ambiguous_profile");
  }
  const known=blocks.length===texts.length+images.length &&
    [reply,profile].every(p=>p.avatar==null && p.images==null && p.avatarRemoved!==true);
  if(profile.image!=null) images.push(profile.image);
  // Decide from absence of an asset before decoding. A failed conversion,
  // conflicting source or custom URL without bytes can never become a default.
  const explicit=typeof profile.avatar_type==="string" && /^default$/i.test(profile.avatar_type);
  // No pixels for this renderer. Keep appearance private and never
  // treat it as permission to replace a saved custom portrait.
  const interactive=Object.hasOwn(profile,"avatar_type") && profile.avatar_type==="rendered-interactive" &&
    Object.hasOwn(profile,"avatar_url") && profile.avatar_url===null &&
    Object.hasOwn(profile,"appearance") && profile.appearance!==null &&
    typeof profile.appearance==="object" && !Array.isArray(profile.appearance);
  const hint=/avatar|image|custom|photo|picture|portrait|thumbnail|asset|icon|url|uri$|^(src|data|bytes|file|resource|attachment|appearance)$/i;
  const hasHint=obj=>Object.keys(obj).some(k=>hint.test(k));
  const noAsset=known && !images.length && reply.content!==null && reply.structuredContent!==null &&
    (!texts.length || (profile!==reply && !reply.structuredContent && !hasHint(texts[0]))) &&
    (profile===reply || (!hasHint(reply) && !("content" in profile) && !("structuredContent" in profile))) &&
    Object.keys(profile).every(k=>!hint.test(k) ||
      (interactive && (k==="avatar_type" || k==="appearance")) ||
      (["avatar_type","image","avatar","images"].includes(k) && profile[k]===null) ||
      (k==="avatar_type" && explicit) || (k==="avatarRemoved" && profile[k]===false) ||
      (k==="avatar_url" && (profile[k]==null || typeof profile[k]==="string" && (!profile[k] || explicit))));
  return {name:profile.name,image:known && images.length===1 ? images[0] : undefined,
    defaultKind:noAsset ? (explicit?"explicit":"implicit") : undefined};
}
function allowDefault(status,kind,refresh) {
  return !!kind && (status.hasAvatar===false || status.hasAvatar===true &&
    (status.defaultAvatar===true || refresh && kind==="explicit"));
}
async function readPrimaryDisplay(lookup,typedOnly){
  let profile;
  try{
    profile=profileParts(await lookup({include_image:true}));
    const name=bounded(profile.name,48);
    if(name!==profile.name || /[\p{Cc}\p{Cs}\u200b\u200e\u200f\u061c\ufeff<>:@/?#\\=]|\S\.\S|[0-9a-f]{24}/iu.test(name))
      return {};
  }catch{return {};}
  const {name,image,defaultKind}=profile;
  if(defaultKind)return {name,defaultKind};
  try{
    if(typedOnly && (image?.type!=="image" || image.mimeType!=="image/png"))return {name};
    return {name,avatar:prepare(image)};
  }catch{return {name};}
}

// No Site tools, site state, identifiers or write callback. Return a fixed
// verdict without disclosing the display name, image, source or tool error.
export async function checkPrimaryProfile(plan,lookup){
  if(plan?.context!=="private-owner" || plan?.actor!=="primary-dot" ||
     plan?.operation!=="check")return {state:"wrong_context"};
  if(plan.approved!==true)return {state:"approval_needed"};
  if(typeof lookup!=="function")return {state:"lookup_unavailable"};
  const {name,avatar,defaultKind}=await readPrimaryDisplay(lookup,plan.typedOnly);
  if(!name)return {state:"profile_unavailable"};
  if(defaultKind)return {state:"default_avatar_ready"};
  return {state:avatar?"name_and_avatar_ready":"name_only"};
}
function validTarget(plan,local){
  return local?.origin===plan.origin && local?.fingerprint===plan.fingerprint &&
    ["primary","manual","paused","unset"].includes(local.mode) &&
    !local.isError && !local.error && typeof local.active==="boolean" &&
    [local.revision,local.inviteRevision].every(v=>typeof v==="string" && /^[a-zA-Z0-9_-]{1,128}$/.test(v));
}
// These callbacks are injected by the authorized caller. They are not globals,
// browser APIs, or an alternative way to authenticate to the Site.
export async function syncPrimaryProfile(plan,tools){
  if(plan?.context!=="private-owner" || plan?.actor!=="primary-dot" ||
    !["install","upgrade","refresh"].includes(plan.operation))return {state:"wrong_context"};
  try{
    if(origin(plan.origin)!==plan.origin || !/^[0-9a-f]{64}$/.test(plan.fingerprint))
      return {state:"check_site"};
  }catch{return {state:"check_site"};}
  let status;
  try{status=await tools.profile_status({});}catch{return {state:"check_site"};}
  if(!validTarget(plan,status))return {state:"check_site"};
  const refresh=plan.operation==="refresh";
  if(!refresh && status.mode==="paused")return {state:"paused"};
  if(!refresh && status.mode==="manual")return {state:"keep_manual"};
  // The caller resolves previously granted scope or the current instruction.
  // Existing bytes are not evidence of permission for a new disclosure.
  if(plan.approved!==true || (refresh && plan.replaceApproved!==true))return {state:"approval_needed"};
  const {name,avatar,defaultKind}=await readPrimaryDisplay(options=>tools.get_dot_profile(options),plan.typedOnly);
  if(!name)return {state:"profile_unavailable"};
  if(!avatar && !allowDefault(status,defaultKind,refresh))return {state:"avatar_required"};
  const payload={origin:plan.origin,fingerprint:plan.fingerprint,revision:status.revision,
    inviteRevision:status.inviteRevision,intent:refresh?"refresh":"setup",name,
    ...(avatar?{appearance:"png",avatar}:{appearance:"default"})};
  let saved,after;
  try{
    saved=await tools.sync_dot_profile(payload);
    after=await tools.profile_status({});
  }catch{
    // Reconcile an uncertain response locally without retrying the write.
    try{await tools.profile_status({});}catch{}
    return {state:"check_status"};
  }
  if(!validTarget(plan,after) || saved?.saved!==true || saved.isError || saved.error ||
    saved.revision!==after.revision || after.mode!=="primary" || saved.hasAvatar!==true ||
    after.hasAvatar!==true || (avatar?after.defaultAvatar===true:after.defaultAvatar!==true) ||
    after.configured!==true || after.active!==status.active ||
    after.inviteRevision!==status.inviteRevision)return {state:"check_status"};
  return {state:"synced",changed:saved.changed===true,hasAvatar:true};
}
