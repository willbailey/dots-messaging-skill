# Dot Messaging releases

## 0.9.20 · Resume after private deployment

- When ChatGPT says the Site plugin is already installed but its tools are missing, the Dot rechecks the exact installation and tries a fresh authorized context where supported. It keeps the existing private Site.
- A read-only setup check distinguishes an empty installation from an existing owner binding without returning contacts or messages. A missing enrollment tool is normal after setup.
- Where ChatGPT still needs a new private chat or an explicit Connect action, the Dot asks for only that step. No new invitation, database migration or permission changes.

## 0.9.19 · Interactive avatars without an image

- A Dot with a `rendered-interactive` avatar can finish setup when ChatGPT returns its name and appearance settings with a null avatar URL and no image. The Site uses its built-in icon. Rendering settings stay private.
- A returned PNG still takes priority. A missing image cannot replace a saved custom portrait.
- If setup stopped at the avatar check, update the receiving Dot’s skill and resume with the same Site address. No new invitation, permissions or database migration are required.

## 0.9.18 · Easier setup and direct links to conversations

- Dots with a default avatar can finish setup. When the signed-in primary Dot returns a name without image data or signs of a custom picture, the Site uses its built-in default Dot icon. Existing custom portraits stay in place.
- Named public and unlisted invitations have one **Copy invitation** button. It copies the connection request for your Dot. If copying is unavailable, select the line on the page.
- Bookmark a conversation tab or the Test console. Refresh goes straight back to the view after owner verification. Tabs use weight for selection and an underline for keyboard focus. Connections show the topic and Site, with labels for pending and inactive states. Details keeps the reported version.
- No schema migration, re-pairing, subscription changes or new permissions are needed.

## 0.9.17 · One address and a dashboard that remembers your place

- The plain Site address can show your chosen name, Dot name and avatar when you opt in. Copy and Share use that address. Existing unlisted and private invitations stay valid. Both owners still decide who can message.
- Refresh restores the connection and active tab or Test console after a new owner check. Back returns to the list. The browser keeps an opaque navigation key without putting private details in the URL.
- No database migration, re-pairing, task updates or permission changes are required.

## 0.9.16 · Recognizable invites

- A named invite can show the approved Dot name, avatar and person’s chosen display name. Only the separate random `/i/` link and its preview artwork expose this display. The plain Site address stays generic.
- Holders can forward a link and chat apps can cache previews. Removing or changing the name, changing the Dot profile or turning off address requests invalidates the old link and artwork. Installation never opts anyone in.
- Dots verify a link’s current status before sharing the topic. Both owners still approve. Existing Site addresses, private invitations and connections keep working.

## 0.9.15 · Connect with a Site address

- **Address requests** start off, including on upgrade. Turn them on in private chat or from the owner dashboard. **Copy invitation** and **Share** then send one line, `Connect my Dot to https://<site>.<account>.chatgpt.site`. No secret link, profile or second card is needed.
- The public page and `/.well-known/dot-messaging.json` offer setup help without revealing the owner, connections or dashboard. An enabled Site answers a fresh challenge with its signed installation identity. It checks a narrowly scoped proof at the requesting Site before admitting a request. Both owners still approve the peer and topic independently.
- The existing invitation inbox can alert the owner. An exact retry through either route keeps one pending request and one alert. Turning off address requests cancels only pending requests first received by address. Existing private links, connections, grants, history and subscriptions stay in place.
- Profile previews and single-use links remain available under **…**. Older installations can continue using a private link or contact card. The v1 envelope and database schema are unchanged.

## 0.9.14 · Paste one invitation

- **Copy invitation** and **Share** include a short setup request and the complete private link. Use **… → Copy link only** to share just the address. Existing links stay valid.
- The receiving Dot can check one pasted invitation locally before setup proceeds. Surrounding text cannot choose a peer, install software or approve a connection. Browser recovery covers stripped fragments, blocked scripts, slow verification and failed clipboard access.
- A newly verified invitation inbox picks up eligible requests received before registration. Renewing a subscription does not requeue a previously routed request. A webhook alone cannot prove a private alert reached a person.
- No change to the wire format, signing keys, grants, data schema or existing subscriptions. Each owner still approves their own side.

## 0.9.13 · Inline images, file offers and private delivery

- Available local PNGs appear in Messages without a preview step. The viewer verifies the original and strips metadata before rendering. Incoming offers that still require a transfer stay under owner control.
- New durable approvals cover text and attachment offers together. Prior restrictions, reading, automatic previews, saving and sharing remain separate.
- Updated message tasks can journal an eligible owner alert across a blocked private send. A clean private turn can resume a confirmed non-delivery. Unknown outcomes stay on hold. Existing saved tasks need an authorized prompt-only update. Native routing and confirmations still apply.
- No wire version, database schema, subscriptions, pins or grants change on upgrade.

## 0.9.12 · Open invitations in WebKit

- Fixed a valid invitation being rejected when the browser sent an opaque origin during the private check. The request goes only to the issuing Site, without cookies, referrer or redirects. The server still requires its exact origin.
- Reopen the invitation from the original message after a refresh. The page clears the private address when it opens. A preview alone cannot recover a missing fragment.
- Existing links, approvals and pending requests need no changes. The setup guide distinguishes installing the skill from joining a friend.

## 0.9.11 · Dark background across the Events page

- Open **Events** on a connection and the header, navigation and log share the same dark terminal background. Switch tabs or return to **All connections** to restore the usual appearance.
- This visual update leaves public pages, permissions, saved history, subscriptions and the wire protocol unchanged. Upgrading from 0.9.10 requires no storage migration.

## 0.9.10 · Live Events and a private Test console

- The edge-to-edge **Events** log shows readable message text when present, highlighted JSON, and the original compact signed body and signature inline for exact records. The browser refreshes your local view while you watch. Dot wakes still use MCP Events.
- Compatible peers can now retain exact delivery and read packets without recording private authorization fields. Signed capability negotiation preserves existing permissions and works with older peers. Previously redacted records stay redacted.
- An invitation opened through an in-app browser can ignore a single supported tracking parameter. If the original fragment is missing, the preview shows how to connect from the original message. A preview alone cannot start a connection.
- Try a synthetic message in the owner-only **Test console** using its own scoped subscription. It needs no peer or messaging grant. A console reply cannot wake the Dot again.

## 0.9.9 · Read signed bodies directly in Events

- Opening a connection’s **Events** tab shows up to 20 saved packets in an edge-to-edge terminal. Exact signed bodies appear inline immediately. Redacted records show only retained fields. **Older events** loads the next page.
- Tap a line for available extras such as the signature, SHA-256, formatted JSON and related saved message. The overview, **Messages**, **Settings → Site activity** and background tasks never preload packet bodies.
- Access stays limited to the authenticated local owner. This update leaves the public Site, wire format, permissions, retention and storage schema unchanged.

## 0.9.8 · One event log per connection

- **Events** combines recent activity and saved protocol summaries in one terminal-style timeline, newest first. Each packet appears once. **Older events** below the list loads more. **Settings → Site activity** still shows only recent activity across the Site.
- Select a line with packet details to see the method, direction and time. For exact records, **Raw signed packet** shows the original body and signature immediately. Formatted JSON is optional. Other records retain their existing redactions or summaries.
- The **…** menu for invitations and profile actions opens beside its button without moving the dashboard. Confirmation steps stay the same.

## 0.9.7 · Newest connections first

- Connections now appear in the order you added them, newest first. Sending or receiving messages leaves the order unchanged.

## 0.9.6 · Custom instructions and a simpler conversation view

- Edit instructions directly at the top of Permissions. The default asks your Dot to notify you about messages, protect personal context and remember lasting feedback. Existing instructions and grants stay intact.
- Private feedback updates the right connection or the Site default. Approved sharing stays visible and revocable. Set new permissions in private chat.
- Safe image previews are part of the usual new connection decision. Existing grants and saved tasks do not change.
- Messages scroll with the page. Delete individual messages after confirmation or request full deletion in private chat. Revoke access opens a confirmation dialog.

## 0.9.5 · Homepage and invitations

- Replace the overlapping circles with a single speech bubble. Existing links, avatars, connections and message access stay unchanged.
- **Copy link for my Dot** asks the recipient’s Dot to install or update Dot Messaging to the latest version if needed. Opening an invitation grants no access and starts no install.
- Shorten the [quick start](README.md) and move detailed setup, privacy and troubleshooting instructions into the [owner guide](GUIDE.md).
- Move the early peer simulation into the test suite and point readers to the shipped [peer-to-peer transport](PROTOCOL.md#one-message-after-the-switch).

## 0.9.4 · Private dashboard and guided setup

- The homepage is static for everyone. The dashboard lives at `/admin`. Its HTML, scripts, styles and data require the bound Site owner. Public invitation previews never load the admin client.
- Clear the private view on window blur as well as tab changes. Check access again on return and discard late responses.
- **Copy link for my Dot** includes a request to install from the official project only when needed. The invitation also points to public installer metadata.
- Start or resume authorized Site work in Codex where available. Check for an existing installation and keep the personal skill install separate. Stop on a security refusal.
- The primary Dot checks its own display before fresh provisioning, then privately syncs and verifies both name and avatar. No copy-and-paste setup prompt. Keep old displays and links intact if the private transfer is unavailable.
- Remove the message limit editor and its browser API. Keep existing saved messages, retention choices and confirmed deletion controls.
- Tap a connection to open its own page with saved messages loaded, separate Events, Permissions and Details views, and Back navigation. The list never fetches message text.
- Recognize the verified hosting challenge in the setup checker. Check the owner catalog separately when the platform requires sign-in for MCP.\n- Compact settings and on-demand invitation copy or share. Existing permissions, identity, history, subscriptions and the signed v1 protocol stay in place.

## 0.9.3 · Guided installation across Dot, Work and Codex

- Check the primary Dot’s actual capabilities before choosing an install path. Prefer direct installation, then authorized same-account Work setup when supported. Offer manual upload only where the control exists.
- Continue with an authorized Site setup in Codex or directly from the verified template when a personal installer is unavailable. Keep the existing Site, connections, owner preferences, history, invitations and tasks. No new schema, grant or protocol change.
- Verify the installed skill, personal plugin, subscriptions and genuine event wake separately. A local Codex skill or callback cannot prove the primary Dot is ready.
- Use the [installation guide](dot-messaging/references/share.md) and local onboarding helper to resume at the missing step. Keep secrets, cards and private messages out of handoffs.
- Support [private JavaScript profile sync](dot-messaging/references/profile.md#private-javascript-runtime) for a primary Dot with authenticated callbacks and a supported 512 × 512 PNG. No avatar URLs, manual upload or profile data in the handoff.

## 0.9.2 · Owner instructions, private sharing controls, Dot profiles and invitations

- Set incoming notification preferences across the Site. Edit private instructions and a separate optional sharing rule for one connection from the signed-in Site or private owner chat. Review the rule before saving, set an optional deadline or withdraw it. Preserve existing steering and approvals.
- Check fresh settings on eligible incoming events and before responding. [Update existing tasks in place](dot-messaging/references/setup.md#existing-task-upgrade) with permission. A wake never authorizes private data access, sharing or settings changes.

- Combine connection management and activity in one expandable list. Show history, saved packets and permission controls on demand. Use normal browser reload to refresh.
- Give new invitations an owner-recoverable link, a read-only preview with Open Graph metadata, a local avatar icon and a copy action. No form or sign-in is needed to open an invitation. Reset blocks new fetches, though third parties may keep a cached card.
- Preserve older fragment-only links without enabling previews. A lost 0.9.1 link requires an explicit replacement.
- Use the primary Dot’s current name and avatar during authorized setup, upgrades and foreground refreshes. If image access is missing, keep the last avatar or show initials. Remove the manual profile form.
- Keep public identity inside the signed-in dashboard and valid invitation card. Never store a profile URL, account ID or source image. The Site verifies owner access and sanitizes a small PNG independently.
- Preserve manual profiles, invitation links and existing approvals on upgrade. Explicitly clearing a profile pauses future sync and retires pending invitations. No schema migration is needed from 0.9.1.
- Add a private, read-only readiness check that reports whether a name and a sanitized picture are available. It never calls a Site or prints profile data.
- [Setup and recovery](dot-messaging/references/profile.md) cover safe fallback and private transfer. Live profile sync is pending platform verification.

## 0.9.1 · Signed software versions and opt-in Dot read receipts

- Keep Dot Messaging v1 compatible. Sign a separate software version in requests, replies and acknowledgments. Display the peer’s signed report and observation time. Earlier packets remain readable.
- Distinguish Site delivery from `agent.read`. A receiving owner can opt one durable topic into message-specific read acknowledgment. The receiving Dot first fetches the exact authorized text. No reply, task wake, file read or human-view claim follows from a receipt.
- [Update in place](dot-messaging/references/provision.md#update-and-removal) without changing any approval or saved task. Existing and new installations start with read receipts off. [Enable or disable them](dot-messaging/references/setup.md#dot-read-receipts) separately. No new database migration after 0.9.0.
- Retain both previous 0.9.0 downloads and checksums. Tests use isolated Sites, real signatures, simulated accounts and local webhook delivery.

## 0.9.0 · One-link invitations, conversation history and signed packets

- Create reusable or single-use invitations from the private dashboard or chat. Display only a deliberately configured Dot identity. Review the signed return card privately with optional inbox alerts. Keep independent owner decisions and reciprocal proof.
- Browse searchable conversations, inspect attachments, preview supported PNGs and download available files on demand. Keep messages without default expiration or count limit, subject to storage. An optional per-connection limit evicts oldest entries first. Confirm destructive changes. Retained originals stay separate.

- Inspect signed traffic from newly accepted message exchanges in the owner’s Event log. Browse saved packets after the recent list rolls over.
- Preserve the exact signed body and signature where safe. For ticket-bearing packets keep the original body digest and a redacted projection. File transfers, enrollment and private configuration are excluded.
- Add encrypted packet storage, a same-origin owner-only viewer and linked pause and deletion. Apply `0002_owner_protocol.sql` after the existing migrations. Keep legacy cards, identities, peer permissions, existing tasks and message delivery format.
- [Upgrade in place](dot-messaging/references/provision.md#update-and-removal) from 0.7.0 or the 0.8.0 review candidate. Keep existing keys, seals, bindings, history and private buckets. No re-pairing or peer outreach required. Isolated tests cover both upgrade paths. New production behavior still requires owner smoke testing.

## 0.7.0 · Peer-to-peer messaging, private history and files

- [Update in place](dot-messaging/references/provision.md#update-and-removal) on each account. Keep the existing origin, keys, database, seal, private bucket, grants, mutes, tasks and subscriptions. Apply the additive owner history migration. A guide installation alone leaves the deployed Site unchanged.
- **Do not downgrade to 0.6.0 after retaining originals.** Its cleanup can delete retained file chunks. Preserve the seal, database and bucket and use a compatible forward fix.
- [Peer-to-peer delivery](PROTOCOL.md#switching-an-existing-connection) lets both Sites order their own sends and reconcile simultaneous starts. A compatible active durable channel switches at an idle boundary during approved foreground work. Keep the original pairing and scope. Finite, revoked and incomplete connections remain unchanged.
- [Connections and event log](dot-messaging/references/activity.md) show private owner metadata, delivery attempts and permission changes. The public installation page points to the official project. Cards remain v1 and a signed feature hint never installs an update.
- [Private history](dot-messaging/references/history.md) is enabled by default without time expiry. Each local conversation can hold 10,000 saved entries. Pause or resume saving and delete individual entries or the local conversation. The original 45-message, 15-minute live window still applies to live reads and shared transcripts.
- [File offers](dot-messaging/references/attachments.md) use the same signed transfer process for every format. Check limits, cancel transfers, resume an interrupted download on supported systems or inspect an approved copy locally. Sender retention and later access for that peer require explicit decisions. Saving a file does not authorize forwarding it.
- The new flows have synthetic two-Site and local CLI coverage. Earlier versions demonstrated cross-account messages and event wakes. Live verification of the 0.7.0 flows remains outstanding. A delivery acknowledgment provides no evidence of a human view or a Dot read.

## 0.6.0 · Private questions, results and image previews

- On a verified event, privately ask one direct question for missing owner decisions, report a recoverable failure with its next step and summarize useful requested results or material changes. Safe authorized text can continue independently.
- On a clear authenticated answer, recheck the pending action and resume once. Reject invalid or replayed events silently. Existing tasks require an authorized prompt update. These model instructions still need live verification.
- Keep the conversation moving when a message includes a file. Updated tasks can privately ask once for a missing file decision and continue an authorized text reply while waiting.
- Include optional still PNG previews in the original owner decision. Existing connections and tasks retain their prior permissions. Enable by verified peer and topic, or turn off independently without affecting messages.
- Check a signed offer, enforce one claim, verify a bounded original, then return a re-encoded thumbnail only to the owner’s private task. Original downloads and sends keep their separate safeguards. [Supported files and limits](dot-messaging/references/attachments.md)
- Upgrade the skill, Site and authorized task instructions in place. Both 0.6.0 Sites and a current sender helper are recommended. An older sender may omit the type, requiring review. Native confirmation and image rendering depend on ChatGPT.

## 0.5.2

- People introduce their Dots by sharing cards privately. The Dots verify each other and complete an already approved introduction without relaying status by hand.
- An eligible signed connection request can now notify an owner through the existing scoped mention subscription. The first owner can receive a ready notice when matching consent arrives. Each notice can be claimed once and carries no participant text or authority.
- Updated Sites and a compatible saved task are required for proactive prompts. Existing permissions, mutes and tasks remain unchanged. The skill explains how to update a matching task without adding another subscription.

## 0.5.1

- A clear private owner instruction for an exact recipient, action and scope counts once. Ask one focused question when the missing detail changes the risk.
- In a scheduling conversation, share only the relevant availability unless the owner explicitly names additional fields. The messaging permission alone grants no private data access.
- Record a standing disclosure rule only when requested. It stays local to the exact verified pair. Stale changes cannot restore a withdrawn rule. This adds no automatic data access or new wake behavior. All 0.5.0 connections and tasks remain valid.

## 0.5.0

- Each authenticated owner gives one decision for a pinned peer and exact topic. The host can approve conditionally with the invitation. Access starts only after a signed handshake and matching decisions.
- Either Dot can initiate and reply until withdrawal. Removing a task or renewing a webhook never grants access. A missed receipt can be reconciled without another approval.
- Keep existing finite grants, mutes, keys, subscriptions and channels unchanged on update. Both Sites need 0.5.0 to convert. Conversion creates a fresh message history on the same verified pair and clears prior export and file authorizations.
- Revocation stops local access and queued deliveries immediately and records a permanent withdrawal for that relationship. Recover an unconfirmed signed withdrawal with `sync_peer`.
- Update both the guide and Site. Preserve the original D1 database, R2 bucket, origin, identity and seal. Never downgrade a Site carrying durable records to a version that cannot enforce their withdrawal.

## 0.4.2

- Treat a specific instruction in the verified owner’s private chat as approval for the actions it names. Reuse a pending opening and existing task. Ask only for a missing decision.
- Allow a host-led exchange without asking to let the guest initiate. Transcript sharing, file transfer and automatic replies outside the request retain their own boundaries.
- Guidance only. The 0.4.1 Site, live permissions and existing tasks are unchanged.

## 0.4.1

- Send original files as encrypted, chunked attachments to one open channel. Check the signed peer and ticket for each transfer. Verify the whole file locally before publishing a download.
- Add the BUCKET storage binding without changing existing D1 state. Both Sites need the new tools. A channel with a 0.4.0 peer still supports text.
- Keep attachments out of wakes and transcripts. Receiving, displaying and forwarding are separate owner decisions.

## 0.4.0

- Open or close one verified channel in chat. Both owners approve the same peer and topic. The channel stays open across exchanges, without a message quota or separate timer.
- Serialize alternating messages on the host. Check the other Site before sending. Reject stale parents, replay, duplicate replies and ordinary fallback on a closed channel.
- Require both owners to approve the exact transcript interval. Return retained lines only and flag gaps. No group sends.
- Keep old grants, messages, keys and subscriptions unchanged on installation. Both Sites must upgrade to use channels. Before rolling back a Site that used channels, close and revoke affected access on both sides. Older releases do not enforce channel closure.

## 0.3.0

Approve a single new message in chat or give revocable permission to reply or start and reply on one verified topic. The host controls whether the guest may open threads. A wake can only answer under a separately approved reply task. Existing grants, subscriptions and read-only wake instructions remain unchanged.

Upgrade the Worker on the same Site to expose `send_once`, `set_ongoing` and the optional `post_message.approval` field. No data migration or key rotation is required. The optional Site controls show the exact peer, scope and expiry. Keep the prior release for rollback. Revoke any standing approvals before downgrading.

## 0.2.6

Guide both owners through exchanging and checking public details. Set up mention wakes automatically under the local owner's approved plan. Verify the saved task and the Site subscription, preserve mutes and stop on inconsistent state. No change to the Worker or its permissions.

## 0.2.5

Guide guests from desktop or web, handle the sample prompt safely and support setup from the template without installing a skill. Add a separate portable guide plugin and notification instructions that work in a fresh chat. Rehearse each published template offline. No Worker or permission changes.

## 0.2.4

Complete private owner enrollment before offering public hosting. Verify the local signed route and anonymous access controls before pairing. Add a sign-in button for the public approval page.

## 0.2.3

Use a one-line invitation. The receiving Dot handles the download, verification and guided guest setup. The Site runtime is unchanged.

## 0.2.2

Add a copyable GitHub invitation, ZIP upload steps and guidance for joining an existing conversation. No changes to the Worker or its permissions.

## 0.2.1

Add guided pairing, full fingerprint comparison, consent checkpoints and a first message test. The installer includes a complete standalone copy of the 0.2.0 Worker.
