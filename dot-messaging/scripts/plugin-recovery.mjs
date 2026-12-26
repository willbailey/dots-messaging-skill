// Read-only, portable callback adapter for a confirmed personal installation.
// Bind only trusted, authenticated platform functions in this private context.
// No HTTP, tokens, owner writes, install prompts, timers or cross-chat data.
export async function recoverPlugin(plan, io) {
  const outcome=state=>({state});
  const mismatch=()=>outcome("reconcile_owner_site");
  const pin=x=>typeof x==="string" && /^[a-f0-9]{64}$/.test(x);
  const record=x=>x && typeof x==="object" && !Array.isArray(x) &&
    !x.error && !x.isError && !x.blocked && x.ok!==false && x.success!==false;
  try {
    const allowed=["context","intent","siteApproved","installed","origin","projectId","pluginId","fingerprint","freshTried"];
    if(!plan || typeof plan!=="object" || Array.isArray(plan) ||
       Reflect.ownKeys(plan).some(k=>!allowed.includes(k) || !("value" in Object.getOwnPropertyDescriptor(plan,k))) ||
       ["fingerprint","freshTried"].some(k=>k in plan && !Object.hasOwn(plan,k)) ||
       allowed.slice(0,7).some(k=>!Object.hasOwn(plan,k)) ||
       plan.context!=="private-owner" || !["setup","site-only","upgrade"].includes(plan.intent) ||
       plan.siteApproved!==true || plan.installed!==true ||
       ("freshTried" in plan && typeof plan.freshTried!=="boolean")) return outcome("invalid");
    const {origin,projectId,pluginId,fingerprint}=plan;
    if(typeof origin!=="string" || origin.length>150 ||
       !/^https:\/\/([a-z][a-z0-9]*(?:-[a-z0-9]+)*[.]){2}chatgpt[.]site$/.test(origin) ||
       origin.slice(8).split(".").some(label=>label.length>63) ||
       typeof projectId!=="string" || !/^appgprj_[A-Za-z0-9_-]{1,128}$/.test(projectId) ||
       typeof pluginId!=="string" || !/^plugin_[A-Za-z0-9_-]{1,200}$/.test(pluginId) ||
       ("fingerprint" in plan && !pin(fingerprint))) return outcome("invalid");
    if(typeof io?.get_site!=="function" || typeof io.discover!=="function") return outcome("missing_capability");
    // A negative discovery can be stale. Re-read Sites and the actual tool
    // catalog once. A denial, error or mismatch is never negative discovery.
    for(const refresh of (plan.freshTried ? [true] : [false,true])) {
      const s=await io.get_site({project_id:projectId,include_mcp_connection:true});
      if(!record(s)) return outcome("blocked");
      if(s.id!==projectId || s.current_user_role!=="owner" || s.disabled_by ||
         s.status!=="active" || ![origin,origin+"/"].includes(s.current_live_url)) return mismatch();
      const m=s.mcp_connection;
      if(m!=null && !record(m)) return outcome("blocked");
      if(m?.plugin_id==null && (!m || m.mcp_url===origin+"/mcp")) {
        if(!refresh) continue;
        return outcome("check_publication");
      }
      if(m.plugin_id!==pluginId || m.mcp_url!==origin+"/mcp") return mismatch();
      const tools=await io.discover(pluginId,{refresh});
      if(!record(tools) || ["setupCheck","connectionRequired","bindingAvailable"].some(
        key=>key in tools && typeof tools[key]!=="boolean")) return outcome("blocked");
      if(tools.pluginId!==pluginId) return mismatch();
      if(tools.connectionRequired===true) return outcome("connect_required");
      if(typeof tools.room_status!=="function") continue;
      if(tools.setupCheck!==true) return outcome("check_legacy_status");
      const status=await tools.room_status({setupCheck:true});
      if(!record(status)) return outcome("blocked");
      if(status.origin!==origin || !Object.hasOwn(status,"origin") || !Object.hasOwn(status,"enrolled") ||
         Reflect.ownKeys(status).some(k=>!["origin","enrolled","fingerprint"].includes(k))) return mismatch();
      if(status.enrolled===true) {
        if(!Object.hasOwn(status,"fingerprint") || !pin(status.fingerprint) || (fingerprint && fingerprint!==status.fingerprint)) return mismatch();
        return outcome(fingerprint?"verified":"compare_pin");
      }
      if(status.enrolled!==false || "fingerprint" in status || fingerprint || plan.intent==="upgrade" ||
         !["admins_only","custom"].includes(s.access_mode)) return mismatch();
      // Neither a catalog entry nor access_mode proves exclusive access.
      // The caller must independently recheck the private audience and grant.
      if(tools.bindingAvailable===true) return outcome("verify_private_enrollment");
    }
    return outcome(plan.freshTried?"resume_private":"fresh_context");
  } catch {
    // Untrusted tool errors may contain private records. Never retry them.
    return outcome("blocked");
  }
}
