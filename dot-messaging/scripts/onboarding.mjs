// Advisory only. The authenticated primary Dot checks tools and owner intent.
// Never pass a card, task payload, status record, URL, name or credential here.
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";

const paths = ["delegate","manual","unavailable"];
const fields = {
  skill:["missing","older","current","unconfirmed"],
  direct:["available","unavailable"],
  work:paths,
  site:["missing","older","current","unbound","mismatch"],
  sites:["available","unavailable"],
  codex:[...paths,"pending"],
  profile:["ready","name_and_avatar_ready","default_avatar_ready","missing","stale","verified","manual","paused","unconfirmed","unavailable"],
  plugin:["missing","installed","stale","fresh-miss","connect-required","verified","unavailable","mismatch"],
  events:["missing","muted","registered","callback","verified","unavailable"]
};
const intents = ["check","install","setup","site-only","upgrade"];
const pluginRecovery = ["installed","stale","fresh-miss","connect-required"];
const approvals = ["installApproved","siteApproved","profileApproved","eventsApproved"];

// Restrict observations to closed sets. Reject unknown fields and inherited
// approvals. Never echo the supplied object, including on the CLI error path.
function normalize(input) {
  if (!input || Object.getPrototypeOf(input)!==Object.prototype) return;
  const plan=Object.create(null);
  for (const key of Reflect.ownKeys(input)) {
    const {value}=Object.getOwnPropertyDescriptor(input,key);
    if (Object.hasOwn(fields,key)) {
      if (!["unknown","blocked","failed",...fields[key]].includes(value)) return;
    } else if (approvals.includes(key)) {
      if (typeof value!=="boolean") return;
    } else if (key!=="intent" && key!=="context") return;
    plan[key]=value;
  }
  if (plan.context!=="private-owner" || !intents.includes(plan.intent)) return;
  for (const key of Object.keys(fields)) plan[key]??="unknown";
  // A private preflight result is enough to provision, never evidence of a
  // verified owner binding or a committed display on the new Site.
  if(["default_avatar_ready","name_and_avatar_ready"].includes(plan.profile))plan.profile="ready";
  return plan;
}

export function nextSetup(input) {
  const p=normalize(input);
  const skillVerified=p?.skill==="current";
  const siteVerified=p?.site==="current";
  const pluginVerified=siteVerified && p.plugin==="verified";
  const profileVerified=pluginVerified && p.profile==="verified";
  const wakeVerified=pluginVerified && p.events==="verified";
  const result=(state,step)=>({state,step,skillVerified,siteVerified,pluginVerified,profileVerified,wakeVerified});
  if (!p) return result("invalid","check_input");
  const blocked=key=>["blocked","failed"].includes(p[key]);
  const upgrade=p.intent==="upgrade";

  if (p.intent==="check") return result("check","report_observations");
  if (p.intent!=="install") {
    for (const key of ["site","plugin"]) if (blocked(key)) return result(p[key],key);
    if (p.site==="mismatch" || p.plugin==="mismatch" ||
        (p.site==="missing" && (!["missing","unknown"].includes(p.plugin) || p.profile==="verified" ||
          ["registered","callback","verified","muted"].includes(p.events))))
      return result("blocked","reconcile_owner_site");
    if (upgrade && p.site==="missing") return result("blocked","locate_existing_site");
  }

  // A rejected or unconfirmed package must never be rerouted as a template.
  if (blocked("skill")) return result(p.skill,"skill");
  if (!skillVerified) {
    for (const key of ["direct","work"]) if (blocked(key)) return result(p[key],key);
    if (p.skill==="unconfirmed" && (p.intent==="install" ||
        !pluginRecovery.includes(p.plugin)))
      return result("verify","verify_primary_skill");
  }

  // Site work starts in an authorized Codex thread whenever possible. The
  // primary Dot retains all profile data and independently verifies the result.
  if (p.intent!=="install") {
    // Do not reinstall, rebind, or infer absence from a stale post-deploy catalog.
    // Finish the existing authorized Site handoff even when discovery races it.
    if (pluginRecovery.includes(p.plugin)) {
      for (const key of ["sites","codex"]) if (blocked(key)) return result(p[key],key);
      if (p.site==="unknown") return result("check","find_existing_site");
      if (!p.siteApproved) return result("approval","resume_site_setup");
      if (p.plugin==="connect-required") return result("handoff","native_connect");
      if (p.plugin==="installed") return result("verify","recover_plugin");
      if (p.plugin==="fresh-miss") return result("unavailable","primary_plugin_tools");
      if (p.codex==="pending") return result("verify","resume_codex");
      if (p.codex==="unknown") return result("check","check_codex");
      if (p.codex==="delegate") return result("verify","fresh_owner_context");
      return result("handoff","resume_private");
    }
    if (p.site==="unbound") return result("verify","verify_existing_owner");
    if (p.plugin==="unavailable") return result("unavailable","personal_plugin");
    if (!siteVerified) {
      for (const key of ["sites","codex"]) if (blocked(key)) return result(p[key],key);
      if (p.codex==="pending") return result("verify","resume_codex");
      if (p.codex==="unknown") return result("check","check_codex");
      if (p.site==="unknown") {
        if (p.codex==="delegate" && p.siteApproved) return result("ready","discover_site_via_codex");
        return result("check","find_existing_site");
      }
      if (p.plugin==="unknown") return result("check","check_personal_plugin");
      if (p.codex!=="delegate" && p.sites==="unknown") return result("check","check_sites");
      if (p.codex==="unavailable" && p.sites==="unavailable")
        return result("unavailable","site_provisioning");
      const action=p.site==="older" ? "update_site_in_place" : "provision_site";
      if (!p.siteApproved) return result("approval",action);
      // Do not create a stranded fresh Site. The check takes only the private
      // self lookup, never a Site callback. Discard all bytes after the check.
      if (p.site==="missing") {
        if (blocked("profile")) return result(p.profile,"profile");
        if (["paused","manual","unconfirmed"].includes(p.profile))
          return result("blocked","reconcile_owner_site");
        if (p.profile==="unavailable") return result("unavailable","private_profile_sync");
        if (!p.profileApproved) return result("approval","display_profile");
        if (p.profile!=="ready") return result("check","check_primary_profile");
      }
      if (p.codex==="delegate") return result("ready",action+"_via_codex");
      if (p.sites==="available") return result("ready",action);
      return result("handoff",action+"_in_codex");
    }
    if (p.plugin==="unknown") return result("check","check_personal_plugin");
    if (!pluginVerified) return result("verify","connect_existing_plugin");

    // Only a fresh owner-plugin check is evidence of a saved primary profile.
    if (blocked("profile")) return result(p.profile,"profile");
    if (p.profile==="unavailable") return result("unavailable","private_profile_sync");
    if (p.profile==="manual" || p.profile==="paused") return result("partial","preserve_profile");
    if (p.profile==="unconfirmed") return result("verify","reconcile_profile");
    if (p.profile==="unknown" || p.profile==="ready") return result("check","check_profile_status");
    if (!profileVerified) {
      if (!p.profileApproved) return result("approval","display_profile");
      return result("ready","sync_primary_profile");
    }
  }

  // Standalone installs end here. For integrated setup, verify any separately
  // authorized account install without mistaking a Codex checkout for one.
  if (p.intent!=="site-only") {
    if (p.skill==="unknown") return result("check","check_primary_skill");
    if (!skillVerified && !(upgrade && p.skill==="missing")) {
      const action=p.skill==="older" ? "update" : "install";
      if (p.direct==="unknown") return result("check","check_direct_installer");
      if (p.direct==="unavailable") {
        if (p.work==="unknown") return result("check","check_work");
      }
      if (p.direct==="available" || p.work!=="unavailable") {
        if (!p.installApproved) return result("approval",action+"_skill");
        if (p.direct==="available") return result("ready",action+"_direct");
        if (p.work==="delegate") return result("ready",action+"_via_work");
        return result("handoff",action+"_in_work");
      }
      if (p.intent==="install") return result("unavailable","personal_installer");
    }
    if (p.intent==="install") return result("complete","skill_installed");
  }

  // Leave existing filters, approval records, tasks and subscriptions alone.
  // Event setup uses wake.mjs with fresh status and its own scoped authority.
  if (blocked("events")) return result(p.events,"events");
  if (p.events==="unknown") return result("check","check_event_route");
  if (p.events==="unavailable") return result("unavailable","event_route");
  if (p.events==="muted") return result("partial","preserve_mute");
  if (p.events==="missing") {
    if (upgrade) return result("partial","no_saved_route");
    if (!p.eventsApproved) return result("approval","scoped_events");
    return result("ready","review_wake_plan");
  }
  if (!wakeVerified) return result("verify","await_genuine_wake");
  return skillVerified ? result("complete","verified") : result("partial","site_only");
}

async function fromStdin() {
  if (process.argv.length!==2) return;
  const chunks=[];
  let size=0;
  for await (const chunk of process.stdin) {
    size+=chunk.length;
    if (size>4096) return;
    chunks.push(chunk);
  }
  const raw=new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks));
  const input=JSON.parse(raw);
  // Every valid field is scalar and its closed vocabulary contains no colon.
  // Reject duplicate keys before JSON's last value could decide authority.
  if (input && raw.split(":").length-1===Object.keys(input).length) return input;
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const advice=nextSetup(await fromStdin().catch(()=>undefined));
  if (advice.state==="invalid") process.exitCode=2;
  console.log(JSON.stringify(advice));
}
