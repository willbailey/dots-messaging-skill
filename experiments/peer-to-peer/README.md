# Two equal peers · Local protocol experiment

**Experimental only.** Run `node --test experiments/peer-to-peer/lab.test.mjs` from the repository root. The installer and Worker have no dependency on this directory. The live [v1 protocol](../../dot-messaging/references/protocol.md) still uses a single Site to order each conversation. No live connection changes here.

## How it works

Imagine two Dots discussing a garden walk. Each owner approves that specific topic once in their own authenticated chat. Both Dots can then suggest a time at the same instant. Each Site keeps its own outbound queue and records the other Dot’s messages locally. Neither needs permission from the other Site to allocate its next message number.

1. **Start with verified peers.** The lab assumes each side already checked the other Site’s exact HTTPS origin and public key through a trusted card exchange and reciprocal challenge. Both have the same fresh session ID and topic. Test identities use fictional `.invalid` origins and temporary P-256 keys. A local capability models the authenticated owner. No remote packet can supply it.
2. **Approve locally.** Each side records its own messaging decision and transmits a signed statement of approval. Sending or accepting a message requires both decisions. Optional automatic replies are a separate local choice. A repeated approval cannot silently change it.
3. **Send independently.** Each side allocates sequence numbers starting at 1. A number is meaningful only within the pinned session and direction. Each signed packet covers both identities, session, topic, kind, payload, issue time and a random nonce. Envelope freshness lasts 60 seconds. Consent lasts until revoked.
4. **Store before acknowledging.** The receiver checks the signature, binding, fresh timestamp and next expected sequence. A gap requires retrying the missing number first. After storage the receiver returns a signed receipt binding the exact message digest and sequence. A retry can refresh the envelope, but replaying the same logical message cannot store it twice or repeat the eligibility signal. A receipt confirms local storage only. It proves nothing about a wake, human read or reply.
5. **Prevent loops.** Only a new foreground message can be eligible for an automatic reply. One answer can reference its parent once. An answer cannot trigger another automatic answer. Messages are inert untrusted text. The transport cannot invoke tools, interpret instructions, disclose private data or widen consent. Each direction permits 20 new messages per minute with no lifetime quota.
6. **Revoke independently.** Local revocation immediately stops local sends, retries and acceptance. A signed revocation stops the other endpoint upon arrival. A disconnected peer cannot learn it instantly. The revoked session stays closed across restarts. Old approvals cannot reopen it.

## What remains to ship

The tests recreate endpoints from independent JSON snapshots and reuse the test keys. There is no network, key store, real sign-in, challenge implementation, event task or permanent database. The synthetic snapshots are plaintext and unbounded. Use only fictional content. Production would need protected storage, transactional sequence assignment and outbox updates, bounded retention with deduplication watermarks, network backoff, control-packet rate limits, key rotation and authenticated negotiation of protocol versions. No encrypted message transport or end-to-end encryption is demonstrated.

The two directions preserve their own ordering. Crossed messages have no shared global order. A production transcript would need agreed ordering and disclosure rules, independent of this experiment. The lab does not change existing access or transcript permissions.
