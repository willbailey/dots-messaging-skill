import {audit} from "./store.mjs";
import {check,hash,uid,bounded,rate,identifier} from "./security.mjs";
import {grantBinding} from "./rooms.mjs";
import {historySelector} from "./activity.mjs";
import {boundChannel} from "./channels.mjs";
import {setSharing} from "./connections.mjs";

const incomingDefault="Notify me privately when messages arrive. Ask before sharing personal context unless I’ve already approved it. Keep these instructions up to date based on my feedback in our private chat.";
const behaviorFields={
  incoming_settings:[], set_incoming:["instructions","revision"],
  connection_settings:[],
  set_connection_instructions:["peer","fingerprint","instructions","revision"],
  set_sharing:["peer","fingerprint","channel","policy","revision","expiresAt"]
};
export function behaviorOp(op){
  return typeof op==="string" && Object.hasOwn(behaviorFields,op);
}
function editOrigin(edit,legacy){
  return {source:edit?.source??(legacy?"legacy":"default"),updatedAt:edit?.updatedAt??null};
}
function incomingView(s){
  const rule=s.incoming;
  return {instructions:rule?.instructions||incomingDefault, defaultInstructions:incomingDefault,
    revision:rule?.revision??"none",...editOrigin(rule,false)};
}

// Read the local authorization, never a value supplied by the sender. A change
// to identity, topic, scope, expiry or channel invalidates a pending form.
async function behaviorTarget(s,row,now){
  const b=grantBinding(s,row,now,"instructions");
  check(b && !row.closed && !row.revoked && row.connection?.state!=="revoked",
    "active_connection_required",403);
  const access=row.host?row.grant:row.members[0];
  const pub=row.host?row.pub:access.pub;
  check(pub && await hash(pub)===b.fingerprint,"peer_changed",403);
  const channel=b.durable ? row.connection.channel : null;
  if(b.durable) boundChannel(s,row,channel,now);
  const binding=await hash(JSON.stringify([s.owner,s.origin,b,channel]));
  const instructions=access.steering??"";
  const incoming=incomingView(s);
  // An inherited draft must not overwrite a newer owner preference.
  const revision=await hash(JSON.stringify([binding,row.instructionEdit?.revision??null,instructions,
    ...(instructions?[]:[incoming.revision])]));
  const policy=row.sharing, expiresAt=policy?.expiresAt??null;
  const active=!!(b.durable && policy?.policy && (expiresAt===null || expiresAt>now) &&
    (!row.sharingEdit || row.sharingEdit.binding===binding));
  return {access,binding,view:{
    room:row.id,channel,peer:b.peer,site:b.site,fingerprint:b.fingerprint,title:b.title,
    scope:b.scope,expiresAt:b.exp,durable:!!b.durable,canShare:!!b.durable,
    instructions,revision,...editOrigin(row.instructionEdit,!!instructions),
    defaultInstructions:incoming.instructions,effectiveInstructions:instructions||incoming.instructions,
    sharing:{policy:active?policy.policy:"",active,expiresAt,revision:row.sharingRevision??"none",
      ...editOrigin(row.sharingEdit,!!policy)},incoming
  }};
}

export async function ownerBehavior({db,clock},who,op,a,isTool){
  const global=op==="incoming_settings" || op==="set_incoming";
  const key=isTool?"room":"selector";
  const allowed=[...behaviorFields[op],...(global?[]:[key]),...(isTool?[]:["op"])];
  check(Object.keys(a).every(k=>allowed.includes(k)),"unexpected_arguments",403);
  const source=isTool?"owner_chat":"owner_site", write=op.startsWith("set_");
  const apply=async s=>{
    const now=clock();
    check(who && s?.directOnly && who===s.owner,"owner_required",403);
    if(write) rate(s,"settings:owner",now,40);
    if(global){
      if(write){
        check(a.revision===incomingView(s).revision,"settings_changed",409);
        const instructions=a.instructions===""?"":bounded(a.instructions,500);
        s.incoming={instructions,source,updatedAt:now,revision:uid()};
        audit(s,instructions?"incoming_edited":"incoming_reset",null,null,now,source);
      }
      return incomingView(s);
    }
    const rows=[...s.rooms,...s.links].filter(r=>r.direct);
    const row=isTool?rows.find(r=>r.id===identifier(a.room)):
      rows[(await Promise.all(rows.map(r=>historySelector(s,r)))).indexOf(a.selector)];
    check(row,"connection_unavailable",403);
    const {access,binding,view}=await behaviorTarget(s,row,now);
    if(!write) return view;
    check(a.peer===view.peer && a.fingerprint===view.fingerprint,"peer_changed",403);
    if(op==="set_sharing")return setSharing(s,{...a,room:row.id},now,source,binding);
    check(a.revision===view.revision,"settings_changed",409);
    check(row.connection?.state!=="pending","conversion_pending",409);
    // Keep one owner-written field. Only a negotiate grant can supply it
    // as negotiation context; a messaging grant never acquires that power.
    access.steering=a.instructions===""?"":bounded(a.instructions,500);
    if(view.durable) row.connection.steering=access.steering;
    row.instructionEdit={source,updatedAt:now,revision:uid()};
    audit(s,access.steering?"instructions_edited":"instructions_reset",row.id,view.peer,now,source);
    return (await behaviorTarget(s,row,now)).view;
  };
  return write?db.change(apply,clock()):apply((await db.read()).s);
}
