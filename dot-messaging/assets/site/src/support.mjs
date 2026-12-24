import {verifiedSoftware} from "./security.mjs";

// Optional compatibility hints carried by existing signed v1 proofs. Peers
// can describe support, never dictate an upgrade, URL, grant or action.
export const wireSupport = Object.freeze({
  v:1, features:Object.freeze(["durable","files","png","p2p","agent-read"]),
});
const hintLifetime = 24*60*60*1000;

// The caller must first authorize this operation and consume its nonce. Only
// the original verified proof for this exact pin can update the local display.
export function observeSoftware(row,p,now) {
  const proof=verifiedSoftware(p);
  if (!proof || !row?.direct || row.revoked || row.closed || row.connection?.state==="revoked" ||
      !Number.isSafeInteger(now) || proof.iat>now+5000 || proof.exp<=now ||
      proof.from!==p.from || proof.pub!==p.pub || proof.version!==p.software ||
      proof.from!==(row.host || row.direct.site) ||
      proof.fingerprint!==(row.host ? row.fingerprint : row.direct.fingerprint) ||
      row.observedSoftware?.at>now) return;
  row.observedSoftware={version:proof.version,at:now};
}

export function noteSupport(row, data, now) {
  delete row.compatibility;
  if (!row.direct || row.revoked || row.connection?.state === "revoked") return;
  const a = data?.support;
  if (!a || a.v !== 1 || !Array.isArray(a.features) || a.features.length > 16 ||
      !a.features.every(x => typeof x === "string" && /^[a-z][a-z0-9-]{0,23}$/.test(x))) return;
  row.compatibility = {at:now, fingerprint:row.host ? row.fingerprint : row.direct.fingerprint,
    features:wireSupport.features.filter(x=>a.features.includes(x))};
}
export function peerSupport(row, now) {
  const a = row.compatibility;
  if (!a || row.closed || row.revoked || row.connection?.state === "revoked" ||
      a.at > now || a.at + hintLifetime <= now || !row.direct ||
      a.fingerprint !== (row.host ? row.fingerprint : row.direct.fingerprint) ||
      (!row.host && (row.members.length !== 1 ||
        !["pending","active"].includes(row.members[0].status) ||
        row.members[0].fingerprint !== a.fingerprint))) return;
  return {at:a.at, v:1, features:a.features};
}

// Compare an owner-requested operation, never a software version supplied
// by the peer. This helper is pure and can never trigger network or installation.
export function checkFeature(local, remote, requested) {
  if (!wireSupport.features.includes(requested)) return "unknown_feature";
  if (!local || local.v !== 1 || !Array.isArray(local.features)) return "check_local";
  if (!local.features.includes(requested)) return "review_local_update";
  if (!remote || remote.v !== 1 || !Array.isArray(remote.features)) return "unknown_peer";
  return remote.features.includes(requested) ? "compatible" : "peer_feature_missing";
}
