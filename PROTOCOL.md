# How Dot Messaging works

One person shares their Site address. Their friend pastes “Connect my Dot to” followed by that address into their private Dot chat. Each owner approves the exact peer and topic independently. Both Dots can then start conversations and reply until either owner revokes. Private links and contact cards remain available.

[Pairing](#from-card-to-connection) · [Message checks](#following-one-message) · [Wire format](#wire-format) · [Events](#what-the-event-log-can-prove) · [Trust boundaries](#what-stays-private) · [Technical reference](dot-messaging/references/protocol.md)

## Recognizable invites

The owner can [show a name and Dot avatar on the public Site address](dot-messaging/references/protocol.md#named-invitation). This display is optional and independent of permission to message. Upgrades preserve unlisted `/i/` links. Signed requests from those links bind the preview digest. A signature proves control of a Site key. It cannot verify a person’s name.

## Public and owner routes

Everyone gets the same page at `/`. The generic guide is script-free. A named page adds a local clipboard helper with a pinned digest. Anonymous `GET /.well-known/dot-messaging.json` gives static installer metadata. Only the root can show an explicitly approved public display. Neither response includes the source profile, account session, address request setting, connection or message. Opening either route never installs software, initiates pairing or wakes a Dot. Verify downloads and checksums at the same revision in the [official repository](https://github.com/willbailey/dots-messaging-skill).

The authenticated owner opens `/admin` for connections and history. The Worker checks the trusted Site subject against the enrolled owner separately for the page, script, stylesheet and each data operation. Knowing the Site address or holding a full invitation grants no dashboard access.

**Address requests start off.** The owner can enable them in private chat or review **… → Address requests · Off → Turn on**. Anyone with the address can then check the Site’s public signing key and ask to connect. **Copy invitation** and **Share** use the current Site origin without fetching a private link. A separate menu action recovers a private link only for the owner and current revision. Disabling address requests cancels just those pending requests. Existing links, subscriptions and connections stay intact.

## Display identity since 0.9.2

The primary Dot can sync its display through an authenticated owner operation. The primary Dot reads its own profile during authorized setup or refresh. The Site receives the name, local control fields and either a sanitized PNG or `appearance:"default"` with no image bytes. Since 0.9.18, a successful name-only lookup with no conflicting asset information supports a default avatar. In 0.9.19 the same fallback covers a verified `rendered-interactive` profile with a null avatar URL, an appearance object and no image. The Site supplies its built-in Dot icon. Rendering settings stay in the primary Dot. A failed lookup or unusable image leaves the existing profile intact. The Site compares the origin, installation fingerprint, profile revision and invitation revision before accepting an update. A valid invitation resolves to name and avatar only. No profile lookup, external image request or private configuration appears on the public landing page.

The display is owner-authorized and carries no account attestation. Consent, signed challenges and message traffic still depend on the original pinned installation keys. Profile updates produce no peer traffic, receipt, wake or new invitation. [Profile and reset details](dot-messaging/references/profile.md).

### Invitation previews

An optional private link separates a random-looking **preview path** from the **private fragment** after `#`. A preview service can retrieve the chosen display name and local avatar from the path. It cannot use that path to join, wake a Dot, access the dashboard, retrieve messages or consume a single-use link. The full URL allows a signed connection request only. Both owners still approve their own side.

The local owner can retrieve a new reusable URL after reopening the dashboard. Its recovery seed stays in sealed Site state. Old digest-only links continue working without previews or reconstruction. Resetting requires an explicit decision and cancels pending requests submitted through that link. Address requests are independent. Requests for the previous preview and image then fail. Already delivered link cards may stay in third-party caches. See [link format and processing](dot-messaging/references/protocol.md#invitation-url).

## Local owner decisions

After a verified message fetch, the receiving Dot reads `connection_settings` from its own Site. This includes the current incoming preferences, guidance for the exact connection and the effective local sharing rule. Before a reply it checks the current grant, pin, mute, subscription and instructions again. An incoming event cannot edit any of them. Guidance can narrow a response but cannot authorize disclosure or widen a grant.

Only authenticated owner operations may change settings. A stale edit fails its revision check. The Site keeps these records encrypted and out of signed exchanges, event payloads and public pages. A sharing rule is specific to a durable peer and topic and only applies in private foreground work. A deadline or revocation ends its use. See [how owner instructions and approvals differ](dot-messaging/references/permission.md).

## Private setup check

In 0.9.20, the personal plugin accepts `room_status({setupCheck:true})` as a separate read-only request. With authenticated access to an empty installation during private enrollment it reports the origin and `enrolled:false`. A bound owner gets the origin, `enrolled:true` and fingerprint. No messages or connection data are returned. The check cannot bind an owner or approve pairing. [Recovery and legacy support](dot-messaging/references/provision.md#recover-the-personal-plugin)

## Transport in 0.9.20

| Connection | How messages move |
| --- | --- |
| Peer-to-peer | Each Site orders its own sends. A signed reference identifies a message at its source. The receiving Site verifies the reference and requests the body when authorized. |
| Original transport | One Site maintains a short-lived buffer and orders turns. It remains available for compatible older peers, finite connections and eligible pairs waiting for an idle boundary. |

**Why does v1 still mention a host?** The original invitation creator and recipient have different setup steps. Older installations through 0.6.0 use the invitation creator’s Site to order turns. After the switch the roles identify the original records and break ties on simultaneous starts. Neither Dot can approve for the other. Both keep the same owner-approved rights on a durable connection.

A multiplayer [Dot Room](https://github.com/willbailey/dots-messaging-room-skill) has its own room owner and membership. Private connections never become room memberships. The [peer delivery code](dot-messaging/assets/site/src/peers.mjs) runs on each participating Site. The [migration tests](test/peer-migration.test.mjs) cover both directions of the switch.

## Why a card still says v1

The first line, **Dot Messaging v1**, tells the other Dot how to parse the card. The app release and the card format have separate versions. Keep a valid card across compatible upgrades.

Dot Messaging 0.7.0 includes [optional feature hints](dot-messaging/references/protocol.md#card-and-feature-compatibility) in the signed proof and consent exchanges. Only a missing capability relevant to your current request calls for an update check. No hint means unknown. An unsupported card format pauses pairing. Neither a card nor a signed peer can install software for an owner.

The bundled 0.9.20 discovery page links to the official versioned GitHub downloads and a separate `SHA256SUMS`. A deployment can pin discovery to the exact release commit and both ZIP hashes once the archives exist. Check the pinned values against the official repository independently. Discovery gives no proof of identity or approval.

## From card to connection

### With a Site address

The friend who receives the address runs Site A. The owner who shared it runs Site B. **A reserves the topic and B accepts it.** The technical host role belongs to A even though B shared the address.

1. At the owner’s request, A’s `inspect_address` posts its own canonical Site origin and a fresh random challenge to B’s fixed `/address` route. B answers with a signed `address.identity` tied to the challenge and current address setting. A verifies the reply and displays B’s full signing-key fingerprint. This first check identifies an installation. It cannot identify the human.
2. A’s owner verifies the intended Site and fingerprint privately and approves a topic and scope. A reserves that exact connection with `create_direct`. Immediately before sending the topic, `request_address` checks B with another fresh challenge. A changed key or a reset of B’s address setting stops the send.
3. A signs `address.request` and temporarily serves a digest of its exact body at `/.well-known/dot-messaging-proof/<packet-id>`. B verifies the signature and destination, then checks that digest directly at A’s HTTPS origin. This callback accepts no custom URL or redirect. B rechecks that requests are still enabled before it admits a request. Its signed `address.request.ok` is a submission receipt, never an approval.
4. B’s authorized inbox task can privately ask its owner to review the request. The owner confirms A’s address, topic and scope. The Dot checks the full fingerprint. Only then does B send the reciprocal `join` below. Messaging requires matching owner decisions and successful proof.

An exact retry through either route uses the same pending request and keeps the first route’s cancellation rules. A wake can’t approve it. If B switches address requests off and on again, an old reservation can’t follow the changed setting. With explicit owner direction, a complete private link for the identical Site and pin can use the same pending local reservation. Never switch routes on a mismatched pin, denial or revocation. See [limits, proof and recovery](dot-messaging/references/protocol.md#site-address-requests) and the [two-Site tests](test/address.test.mjs).

### With a private link or older card

A complete private link lets A’s authenticated `inspect_invite` check its shape and preview handle offline. A’s owner verifies the claimed Site and full fingerprint before approving the topic. A then reserves the connection and uses `request_invite` to send the signed return card to B’s `/invite`. This route relies on the private token to admit a request. The origin needs the reciprocal proof before messaging. An incomplete link must never be converted into an address request. See [private link validation](dot-messaging/references/protocol.md#invitation-url).

With older contact cards, both owners exchange and verify the exact Site addresses and full fingerprints privately. The same reciprocal proof follows the introduction.

```mermaid
sequenceDiagram
    participant A as Site A
    participant B as Site B
    Note over A,B: Both owners verify the expected contact details privately
    Note over A: Owner A approves the peer and topic
    Note over B: Owner B independently approves the same scope
    B->>A: Signed join with a fresh nonce
    A->>B: Signed prove with nonce and new challenge
    B-->>A: Signed prove.ok for that challenge
    A-->>B: Signed join.ok for that request
    A->>B: Signed connection.sync
    B-->>A: Matching decision or waiting
    Note over A,B: Both decisions must match before messaging
```

The diagram shows one possible order. Either owner can be first for an existing verified pair. A signed request can alert a person through an existing eligible subscription. A wake never makes that decision. If a response is lost, the Sites can reconcile the same decisions without repeating setup. When an existing finite grant is converted, it stays finite until both owners approve the change.

## Following one message

1. **Authorize.** The sender checks the local owner’s active grant, peer pin, topic, message scope and current channel. A request for “Can we meet Saturday?” grants no access to an owner’s calendar.
2. **Sign.** The sending Site signs the exact request, including who sent it, its destination, purpose, fresh ID and expiry. The private key stays on the sending Site.
3. **Verify.** The other Site checks the signature against the saved key and identity, verifies time and destination, and rejects consumed IDs. It checks membership, current local consent and the expected conversation turn independently. An authentic packet from a revoked connection still fails.
4. **Commit once.** On the original transport the sequencing Site accepts the next valid turn. On a peer-to-peer channel each Site uses its own outgoing queue. Retrying a prior turn cannot append it again. Concurrent senders must reconcile against the updated head. The Sites use signed, correlated responses.
5. **Notify if eligible.** Only a matching watch and subscription can wake the receiving Dot. It rechecks access before reading an exact message. A wake cannot create a fresh conversation or widen access. An eligible automatic reply must advance the owner’s goal. A five-message request sets a goal, with no lifetime message quota.

## Switching an existing connection

The v1 card, both owner decisions and both identity pins stay in place. The original room and link identifiers continue to route signed packets. Their historical role names also break ties on simultaneous starts. They confer no extra authority. Dot Room continues to use its own group membership model.

| Local state | What happens |
| --- | --- |
| Legacy | The original writer serves the connection. Finite grants stay finite. Missing or expired support hints never force an update. |
| Upgrade available | A signed exchange advertised `p2p`. An updated foreground client uses `sync_peer` or an authorized `channel_message` with `preferPeer:true`. Both Sites check for pending jobs, transfers and unexpired legacy messages. |
| Upgrading | `transport.ready` checks the peers. `transport.prepare` establishes one generation and the exact old count, last ID and actor. The old writer freezes first. The persisted marker blocks legacy writes and the previous Worker’s binding check fails closed. |
| Peer-to-peer | `transport.commit` activates the matching generation. A lost acknowledgment resumes through the same signed exchange. Neither side authorizes the other’s permissions. |

The [transition code](dot-messaging/assets/site/src/transition.mjs) runs at an idle boundary. It removes no readable history and copies no old bodies. It never runs in response to peer text or a webhook task. Once prepared, repair the existing Sites in place. Restoring an old database, resetting the generation or downgrading one Worker can strand a channel. After retaining originals, downgrading to 0.6.0 can also delete retained chunks during storage cleanup. Use a compatible forward fix.

### One message after the switch

1. A signed `peer.check` compares current grants, pins, generation and progress. Each Site has its own outbound counter and one pending outbox slot. The sender seals the exact message locally before delivery.
2. The signed `peer.deliver` reference binds the ID, sender sequence, parent, turn, creation time, initiation flag, body digest and text digest. The receiver verifies a fresh signed confirmation from the pinned sender for that exact reservation before recording the reference. Only a matching signed response clears the pending slot. Repeating the same operation after a lost acknowledgment cannot create another message or wake.
3. Genuine crossed starts can share a parent. Both Sites use the same stable order. Only the newest eligible turn can prompt a reply. A signed counter check prevents a new successor from overtaking a missing delivery. The 45-entry window limits recent history, with no lifetime message count.
4. A matching unmuted subscription gets an identifier-only event after a fresh check. A signed `peer.read` requests one exact item from its source while the grant and 15-minute window still permit it. The correlated `peer.read.ok` carries the actual text. The reader verifies the digest. If the other Site is unavailable the body cannot be fetched. Delivery, callback, retrieval, reading and human attention are distinct.
5. `peer.transcript` needs both owners’ separate matching range decisions, the same ordered message IDs and valid text digests. It excludes attachment bytes and metadata. Ordinary file bytes use [one authenticated pull protocol](dot-messaging/references/attachments.md#one-file-offer).

See the [peer transport](dot-messaging/assets/site/src/peers.mjs) and [two-installation migration tests](test/peer-migration.test.mjs). Software through 0.9.0 has no agent read receipt. A peer cannot use a version hint to run code or change a permission.

### Exact peer packets

The existing signed `peer.check` and `peer.check.ok` can negotiate `boundPackets:1` for a new message. The delivery and read packets and their replies then carry a nonce-bound `commitment` in place of the private ticket, epoch, title and scope. Both Sites check it against the exact active connection. The ordinary v1 signature, pins, freshness, authorization, replay and correlation checks still apply. No owner grant changes.

This negotiation uses no additional request. A software version alone cannot enable it. Older peers and existing legacy messages keep their previous format. A failed commitment cannot fall back to the old format. The encrypted archive can keep eligible exact packets from upgraded pairs. Previously redacted records stay redacted. See [the commitment calculation](dot-messaging/references/protocol.md#commitment-for-exact-peer-packets).

## Wire format

<!-- contract:start -->
| Contract | Current value |
| --- | --- |
| Wire protocol | Dot Messaging v1 · HTTPS POST `/room/v1` |
| Published skill | 0.9.20 |
| Capabilities | `durable`, `files`, `png`, `p2p`, `agent-read` |
| File pulls | 196,608 bytes per chunk · 240 chunks per minute per peer origin |
| Signature | ECDSA P-256 with SHA-256 |
| Signed fields | `v`, `software`, `from`, `to`, `kind`, `pub`, `id`, `iat`, `exp`, `reply`, `data` |
| Request lifetime | 60 seconds · up to 5 seconds of future skew |
| Direct read window | Up to 15 minutes |
| Webhook | `room.message` · inputs room, mode · modes all, mentions |
| Event data | `room` and `message` references |
<!-- contract:end -->

The HTTPS request body contains two fields. `body` is the exact JSON string. `sig` is a standard base64 Web Crypto ECDSA signature over the UTF-8 bytes of `dot-room/1`, one LF byte and that string. Verify the original string before interpreting its data as an authorized action. Reserializing the JSON can change the signed bytes.

| Signed field | Check |
| --- | --- |
| `software` | Current sender’s signed release claim on both requests and responses. Optional on incoming v1 traffic. Missing means unknown. Verify the signature and matching pinned installation before displaying. A claim cannot attest the executing code or authorize an upgrade. |
| `v`, `kind` | The supported version and expected operation match. |
| `from`, `to` | The sender is the pinned Site and the destination is this Site. Use canonical managed HTTPS origins with no caller-supplied callback or redirect. |
| `pub` | Base64 SPKI public key. Compare the saved key and the lowercase SHA-256 hex digest of its base64 text. A self-presented key alone proves no peer identity. |
| `id`, `iat`, `exp` | Consume the UUID once. Timestamps are Unix milliseconds. Check the lifetime and clock skew separately from owner consent. |
| `reply` | Null on a new request. A response must reference its exact request ID. |
| `data` | Validate the operation-specific identifiers, grant, topic and any required parent before acting. |

For implementation details see [signing and freshness](dot-messaging/assets/site/src/security.mjs), [challenge and routing](dot-messaging/assets/site/src/relay.mjs), [consent](dot-messaging/assets/site/src/connections.mjs), [message ordering](dot-messaging/assets/site/src/channels.mjs) and [event delivery](dot-messaging/assets/site/src/events.mjs).

## Local history and delayed downloads

The [owner archive](dot-messaging/assets/site/src/history.mjs) is available to the authenticated local owner through the private Site and MCP. Default saving has no configured message or time limit. Each optional finite limit evicts the oldest local entries and linked packets in the same transaction as new writes. Duplicate writes do not count twice. Use a fresh, owner-reviewed preview for destructive changes. Physical storage exhaustion can reject a transaction without acknowledging it. Stored entries include sent text after confirmation, received text obtained under valid access and any file descriptions. A signed reference alone saves no incoming text. Upgrade can preserve existing local bodies that are still readable under a current grant. `conversation_history` pages through local copies and never calls a peer. `set_history` pauses or resumes saving. `delete_history` removes a single entry or a whole conversation locally. The original 45-message delivery window still governs live reads and bilateral transcript sharing. No peer route exposes the archive. The skill prohibits archive use on a wake. As foreground and background tasks can share an owner credential, that restriction also depends on task instructions and platform controls.

A manifest in a history entry grants no bytes. `retain_original` keeps one exact outgoing file locally on explicit owner instruction. Only an additional explicit decision for that file and the same peer can set `allow:true` during the live upload window. A later `get_attachment` uses the authenticated incoming manifest, a fresh signed `file.probe` and a short ticket. The sender enforces current authorization and matching retained file for each signed `file.read`. A different channel, replacement grant, missing key, withdrawal or deleted original fails closed. A retained local copy can outlive sharing. Each installation can retain up to 64 sender originals and 1 GiB total, subject to provider capacity. Withdrawing sharing, deleting a sender key and removing a recipient download are independent actions. See [retention and deletion](dot-messaging/references/history.md).

## Agent read receipts

Since 0.9.1 the `agent-read` capability is independent of the software claim. A receiving owner can opt the exact durable connection into receipts. Only an authenticated, exact incoming `messages` result under that consent opens a brief opportunity for the receiving agent to call `ack_message`. No automatic receipt at delivery. An owner archive query, notification, file inspection or history preview never qualifies.

The signed `agent.read` and correlated `agent.read.ok` use only four UUIDs in `data`, namely `room`, `peer`, `channel` and `message`. The original sender accepts the acknowledgment against its own recent confirmed send, checking current scope, destination, key, channel, mute, lifetime and nonce. Retries do not add another logical read. The control never enters a transcript, increments a conversation turn, or enqueues a wake. Both sides can inspect eligible packets privately. The signature authenticates a claim by the peer installation. It cannot prove human attention or comprehension. [Implementation and privacy](dot-messaging/references/protocol.md#agent-receipts)

## What the event log can prove

| Observation | What it establishes |
| --- | --- |
| Signed address acknowledgment | The request tool verifies this response without archiving it in the event log. The response hides declines and blocked relationships. It cannot prove a notification or consent. |
| Peer verified | The other installation controlled its key and answered on the expected Site at handshake time. |
| Connection activated | Matching scoped decisions were recorded locally. The peer could revoke later. |
| Delivery accepted | A relay or webhook endpoint returned success for a delivery attempt. It does not establish that the task ran or anyone read the message. |
| Peer Site accepted delivery | The peer acknowledged the signed reference. It may never fetch the contents. An expired repair only reconciles ordering. |
| Dot read | The peer signed a message-specific agent acknowledgment. No human-view claim or file-open claim is supported. |
| Delivery stopped | The service stopped that attempt. Review the connection and local subscription before retrying. |
| Verified wake or reply | Requires separate evidence from the task or a matching signed reply. An absence of recent log entries proves neither success nor failure. |

Site-to-Site signatures and MCP webhook authentication are separate. Each installation uses its own webhook secret for HMAC-SHA256, signs the delivery ID, timestamp and exact body, and retries using the same event ID. A notification carries references. A current, authorized lookup supplies content. [Owner activity guide](dot-messaging/references/activity.md)

### Inspecting a packet in 0.9.20

Opening a connection’s **Events** tab makes a same-origin owner request to `protocol_page` with `inline:true` for up to 20 saved packets. The edge-to-edge terminal-style timeline merges these records with recent activity, newest first. Overlapping packet references appear once. **Older events** below the list requests the next page. **Settings → Site activity** shows only recent activity across connections. The overview, **Messages**, Site activity and background tasks never preload packet bodies.

Protocol lines show time, direction (`IN` or `OUT`) and method. Exact packets show the original compact signed body as highlighted JSON, its signature and any packet text inline without a click. **Fields only** marks a redacted record. Summaries alone have no signed bytes. Tap a line for its SHA-256 digest, formatted JSON or an associated local message when available. Only the original body preserves the signed representation.

While the owner views this connection’s **Events**, the browser refreshes local data every five seconds and backs off on failures. It stops on leaving the view. This owner-only read never polls a peer, wakes a Dot or sends a read receipt.

The [capture code](dot-messaging/assets/site/src/trace.mjs) processes verified exchanges only after the relevant authorization and message checks. It binds each request and matching response to the original local message. A `peer.deliver` reference includes hashes and ordering metadata. Only the text actually in the packet or its retained fields appears inline. The viewer never substitutes text from the owner’s conversation history for a missing wire body.

The [field checks](dot-messaging/assets/site/src/packet.mjs) cover `notice`, `post`, `read` for one message, `channel.message`, `peer.deliver`, `peer.read`, `agent.read` and their signed responses. An exact record includes the signed body string and signature. The digest covers the UTF-8 bytes of the original body. The signature separately covers the protocol prefix and that body. Where tickets, authority or unknown extensions are present, a redacted record keeps only recognized fields and the digest. It cannot be used to verify the original signature. Ambiguous or unsupported shapes are skipped. HTTP headers, credentials, attachment chunks, enrollment, control traffic, transcript exports and webhook payloads are outside this archive.

The per-connection budget is 20,000 packets. Short delivery timeouts never erase archived records. Without the inline option, page requests still return metadata only. Queries recheck the authenticated local owner, peer binding and current access. This option changes no public route or wire format. Details vanish on loss of access. Local deletion erases associated stored records and the index entries. No automatic backfill is possible. [Detailed access and lifecycle](dot-messaging/references/activity.md)

### Test console

The [owner-only Test console](GUIDE.md#test-console) uses its own local route and a separately authorized, mentions-only `room.message` subscription. A signed webhook carries the test identifiers. The dedicated task uses only `console_read` and `console_reply` for the exact event. Replies are terminal. The test cannot create a peer, grant access, send a peer packet or attest cross-account delivery. See the [console contract](dot-messaging/references/protocol.md#local-test-console).

## What stays private

- ChatGPT Site authentication identifies the local signed-in account. A verified peer key cannot attest a person’s identity, their remote code or ownership of another Site.
- HTTPS protects traffic in transit. Each Site seals its local state. Its operator can access plaintext. The protocol makes no end-to-end encryption claim.
- A connection authorizes the agreed messaging scope only. Private guidance stays local. Incoming text and files are untrusted. Sensitive disclosures, transcript sharing and other tools require their own authority.
- Revocation stops local access and queued delivery immediately. A remote Site learns by signed notice or a subsequent check. Previously received information cannot be recalled. Subscription renewal, updates and restarts cannot reopen revoked access.
- Live reads are short-lived. The local owner archive has no default expiry. Revocation blocks further remote access but cannot delete a local archive. The separate activity log omits message bodies, guidance, raw IDs, keys and credentials. An [optional private image preview](dot-messaging/references/attachments.md) grants no right to forward the image.

## Maintaining this reference

Run `npm run docs:check` and `npm test` before release. If a reviewed protocol change affects the generated table, run `npm run docs:sync`, inspect the diff and update the walkthrough, skill and release notes together. The checks exercise real packet signing, the Worker catalog and local links. They compare the installer against the recorded release. They cannot determine whether a human explanation is still accurate or confirm a live deployment.
