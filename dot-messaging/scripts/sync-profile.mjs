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
// Accept only a trusted self-lookup. A tool may return its documented native
// fields or an MCP result with structured fields and ONE image content block.
// Display text, file references and any other tool output are never parsed.
async function readPrimaryDisplay(lookup){
  let result,profile;
  try{
    result=await lookup();
    if(!result || result.isError || result.error)return {};
    profile=result.structuredContent??result;
    if(profile.isError || profile.error)return {};
  }catch{return {};}
  let name;
  try{
    name=bounded(profile.name,48);
    if(name!==profile.name || /[\p{Cc}\p{Cs}\u200b\u200e\u200f\u061c\ufeff<>:@/?#\\=]|\S\.\S|[0-9a-f]{24}/iu.test(name))
      return {};
  }catch{return {};}
  let avatar,removed=false;
  try{
    const blocks=Array.isArray(result.content)?result.content.filter(c=>c?.type==="image"):[];
    // Avoid picking among multiple images, even if one looks plausible.
    const images=[...blocks,...(profile.image!=null?[profile.image]:[])];
    if(images.length===1)avatar=prepare(images[0]);
    // Only the normalized native callback may confirm deliberate removal.
    removed=profile===result && profile.avatarRemoved===true &&
      !profile.avatar_url && !images.length && !result.content;
  }catch{/* Keep the existing picture if private bytes are inaccessible. */}
  return {name,avatar,appearance:avatar?"png":removed?"none":"keep"};
}

// No Site tools, site state, identifiers or write callback. Return a fixed
// verdict without disclosing the display name, image, source or tool error.
export async function checkPrimaryProfile(plan,lookup){
  if(plan?.context!=="private-owner" || plan?.actor!=="primary-dot" ||
     plan?.operation!=="check")return {state:"wrong_context"};
  if(plan.approved!==true)return {state:"approval_needed"};
  if(typeof lookup!=="function")return {state:"lookup_unavailable"};
  const {name,appearance}=await readPrimaryDisplay(lookup);
  if(!name)return {state:"profile_unavailable"};
  return {state:appearance==="png"?"name_and_avatar_ready":"name_only"};
}
function validTarget(plan,local){
  return local?.origin===plan.origin && local?.fingerprint===plan.fingerprint &&
    ["primary","manual","paused","unset"].includes(local.mode) &&
    typeof local.revision==="string" && typeof local.inviteRevision==="string";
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
  if(plan.approved!==true)return {state:"approval_needed"};
  const {name,appearance,avatar}=await readPrimaryDisplay(()=>tools.get_dot_profile());
  if(!name)return {state:"profile_unavailable"};
  if(plan.requireAvatar===true && !avatar)return {state:"avatar_required"};
  const payload={origin:plan.origin,fingerprint:plan.fingerprint,revision:status.revision,
    inviteRevision:status.inviteRevision,intent:refresh?"refresh":"setup",name,appearance,
    ...(avatar?{avatar}:{})};
  let saved,after;
  try{
    saved=await tools.sync_dot_profile(payload);
    after=await tools.profile_status({});
  }catch{
    // Reconcile an uncertain response locally without retrying the write.
    try{await tools.profile_status({});}catch{}
    return {state:"check_status"};
  }
  if(!validTarget(plan,after) || !saved?.saved || saved.revision!==after.revision ||
    after.mode!=="primary" || saved.hasAvatar!==after.hasAvatar ||
    after.inviteRevision!==status.inviteRevision || (appearance==="png" && !after.hasAvatar) ||
    (appearance==="none" && after.hasAvatar) ||
    (appearance==="keep" && after.hasAvatar!==status.hasAvatar))return {state:"check_status"};
  return {state:appearance==="keep"?"avatar_unavailable":"synced",changed:saved.changed===true,
    hasAvatar:after.hasAvatar===true};
}
