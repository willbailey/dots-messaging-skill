// Dot Messaging 0.9.18 · local adapter for a trusted private Node tool runner.
// Nothing runs on import. Never place this file in the Site's public assets.
// 'installer' is the module namespace from the checked skill's scripts/sync-profile.mjs.
// 'self' is the primary Dot's bound, authenticated get_dot_profile callback.
// 'site' contains ONLY the two bound owner tools of the verified installation.
// 'plan' expresses decisions already verified by the caller. It is not authentication.
// Never log callback arguments, results, exceptions or the private image block.

function decodeOwnerReply(reply) {
  if (!reply || reply.error || reply.isError) throw Error("owner_tool_failed");
  if (reply.structuredContent) return reply.structuredContent;
  if (Array.isArray(reply.content)) {
    if (reply.content.length !== 1 || reply.content[0]?.type !== "text")
      throw Error("owner_tool_failed");
    return JSON.parse(reply.content[0].text);
  }
  return reply; // An authenticated client may already have parsed the JSON.
}

export async function checkDisplay(installer, plan, self) {
  // A local readiness check has no Site argument or write capability.
  if (plan?.operation !== "check") return {state:"wrong_context"};
  return installer.checkPrimaryProfile({...plan,typedOnly:true}, self);
}

export async function applyDisplay(installer, plan, self, site) {
  if (plan?.approved !== true) return {state:"approval_needed"};
  if (plan.actor !== "primary-dot" || plan.context !== "private-owner" ||
      !["install","upgrade","refresh"].includes(plan.operation)) return {state:"wrong_context"};
  if (typeof self!=="function" || typeof site?.profile_status !== "function" ||
      typeof site?.sync_dot_profile !== "function") return {state:"missing_binding"};
  // A manual or paused profile may be replaced only on an explicit refresh.
  if (plan.operation === "refresh" && plan.replaceApproved !== true)
    return {state:"approval_needed"};
  let before, after, appearance;
  const result = await installer.syncPrimaryProfile({...plan, typedOnly:true}, {
    get_dot_profile:self,
    profile_status:async () => {
      const status = decodeOwnerReply(await site.profile_status({}));
      if (typeof status?.active !== "boolean") throw Error("invalid_status");
      if (!before) before = status;
      else after = status;
      return status;
    },
    sync_dot_profile:async payload => {
      if (payload.origin !== plan.origin || payload.intent !== (plan.operation==="refresh"?"refresh":"setup") ||
          payload.fingerprint !== plan.fingerprint ||
          payload.revision !== before.revision || payload.inviteRevision !== before.inviteRevision)
        throw Error("profile_changed");
      appearance=payload.appearance;
      if (appearance==="default") {
        // The installer has checked the authenticated default marker for
        // replacement. A default selection must carry no private asset data.
        const fields=["origin","fingerprint","revision","inviteRevision","intent","name","appearance"];
        if (Object.keys(payload).some(k=>!fields.includes(k)) ||
            (before.hasAvatar!==false && before.defaultAvatar!==true && plan.operation!=="refresh"))
          throw Error("invalid_default");
        return decodeOwnerReply(await site.sync_dot_profile(payload));
      }
      // The installer has already sanitized privately via a bounded stdin pipe.
      if (appearance !== "png" || !payload.avatar || payload.avatar.length > 10924)
        throw Error("invalid_thumbnail");
      const bytes = Buffer.from(payload.avatar, "base64");
      if (bytes.length < 33 || bytes.length > 8192 || bytes.toString("base64") !== payload.avatar ||
          bytes.readBigUInt64BE(0) !== 0x89504e470d0a1a0an ||
          !bytes.readUInt32BE(16) || bytes.readUInt32BE(16) > 96 ||
          !bytes.readUInt32BE(20) || bytes.readUInt32BE(20) > 96)
        throw Error("invalid_thumbnail");
      return decodeOwnerReply(await site.sync_dot_profile(payload));
    }
  });
  if (result.state === "synced" && (after?.hasAvatar!==true || after.configured!==true ||
      (appearance==="default" && after.defaultAvatar!==true) ||
      before.active !== after.active || before.inviteRevision !== after.inviteRevision))
    return {state:"check_status"};
  return result; // Only the fixed state and boolean flags. No profile or Site data.
}
