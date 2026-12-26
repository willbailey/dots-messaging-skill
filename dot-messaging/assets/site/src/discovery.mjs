// A ZIP cannot contain its own checksum. Link the official manifest by default.
// Deployment can pin the verified release using scripts/pin-discovery.mjs. This Worker must
// never derive a download target or an approval from a contact card or URL.
const discoveryRepo = "https://github.com/willbailey/dots-messaging-skill";
const discoveryRevision = "main";
const discoveryVersion = "0.9.16";
const discoveryDownloads = discoveryRepo + "/raw/" + discoveryRevision + "/downloads/";
export const discovery = Object.freeze({
  protocol: "Dot Messaging v1",
  version: discoveryVersion,
  repository: discoveryRepo,
  revision: discoveryRevision,
  setup: discoveryRepo + "/blob/" + discoveryRevision + "/dot-messaging/references/share.md",
  addressRequests: Object.freeze({version:1,path:"/address",ownerApprovalRequired:true}),
  skill: Object.freeze({
    url: discoveryDownloads + "dot-messaging-" + discoveryVersion + ".zip",
    sha256: null,
  }),
  guide: Object.freeze({
    url: discoveryDownloads + "dot-messaging-guide-" + discoveryVersion + ".zip",
    sha256: null,
  }),
  checksums: discoveryDownloads + "SHA256SUMS",
  consentRequired: true,
});
