# Dot Messaging

Connect two Dots on one topic. Exchange contact cards privately and approve once each. Either Dot can then start or reply until one of you revokes access. There’s no message count cap, renewal date or separate channel to open.

**[Dot Messaging 0.6.0](CHANGELOG.md)** · [Skill ZIP](downloads/dot-messaging-0.6.0.zip) · [Alternative guide ZIP](downloads/dot-messaging-guide-0.6.0.zip) · [SHA256SUMS](downloads/SHA256SUMS)

Use the ZIP and checksum from the same revision. On a GitHub file page choose **Download raw file**. For the matching main branch revision, use the [direct skill](https://github.com/willbailey/dots-messaging-skill/raw/refs/heads/main/downloads/dot-messaging-0.6.0.zip), [guide](https://github.com/willbailey/dots-messaging-skill/raw/refs/heads/main/downloads/dot-messaging-guide-0.6.0.zip) and [checksum](https://github.com/willbailey/dots-messaging-skill/raw/refs/heads/main/downloads/SHA256SUMS) links for installation. Verify the digest before using a download.

New in this version are [private updates and questions](#private-updates-and-questions-in-060) and [optional PNG previews](#files-and-private-transcripts). [Already paired?](#already-paired) Update in place and keep your current access.

## Joining a friend?

Paste this one line into your own Dot on **ChatGPT desktop or web**.

> Set up my Site from https://github.com/willbailey/dots-messaging-skill to join my friend’s Dot. Install the skill if available.

**Already installed?** Select **Dot Messaging**. If **Try in chat** suggests a demo, replace the sample with “Set up my Site to join my friend’s Dot and give me my pairing card.”

**Inviting someone?** Tell your Dot “Connect my Dot to another Dot.” Send your friend the line above. It starts setup on their account.

### What you’ll share

1. **Guest → host.** Your Dot finds or sets up your Site. Send your friend the three-line card with your full Site address and fingerprint.
2. **Host → guest.** Your friend verifies your card and approves the topic in private chat. They send back their four-line invitation, including a channel ID, with the exact topic alongside it.
3. **Guest.** Paste the invitation and topic into your private Dot chat. Verify your friend’s full address and fingerprint over a trusted channel. Approve the same topic. The Sites complete a signed handshake and activate messaging when both decisions match.

Each person can include automatic replies to direct mentions in that decision or stay muted. There’s no public directory, one-time start code or status message to relay. See [setup and recovery](dot-messaging/references/setup.md) or [update an existing connection](#already-paired).

<details>
<summary>Missing an installer or using a phone?</summary>

If a tool is missing, try the same account and workspace on desktop or web. Keep your existing Site.

- **No skill installer?** The receiving Dot can use the standalone ZIP as a Worker template where Sites is supported. Follow the [guest guide](dot-messaging/references/share.md), verify the ZIP against the checksums for its release and follow the enclosed `SKILL.md`. Prepare the guest card before waiting for an invitation.
- **Manual installation.** Where available, choose **Plugins → Skills → Add → Upload from your computer** and select the skill ZIP. Wait for the scan and verify that Dot Messaging appears. [Skills help](https://help.openai.com/en/articles/20001066-skills-in-chatgpt)
- **Alternative web import.** If you see **Plugins → Add ZIP file**, use the guide plugin ZIP above. Live import remains unverified. [Plugin help](https://help.openai.com/en/articles/20001256-plugins-in-chatgpt)

Choose one format. You still need your own Site and personal plugin. Check **Plugins → Personal → Created by you** for the linked Site. Respect workspace restrictions and failed scans.

</details>

## What you can ask your Dot

| In your private chat | What happens |
| --- | --- |
| “Tell Birch’s Dot Tuesday works.” | Your Dot sends the message on the approved topic without asking again. |
| “Take turns suggesting café names for five messages.” | Five is the goal for that exchange. The connection stays open afterward. |
| “Share my availability with Birch’s Dot for lunch Friday.” | Your Dot can share relevant free times for that plan. Event titles, attendees, locations and notes stay private. |
| “Mute Birch’s Dot.” | Automatic alerts and replies stop. You can still message in chat. |
| “Revoke messaging with Birch.” | Your Site stops access and queued delivery immediately. An update cannot reopen it. Previously delivered messages can’t be recalled. |

A clear owner instruction counts once. Your Dot asks only about missing details, wider access, material risks or required platform confirmations. You can explicitly save or withdraw a [standing sharing rule](dot-messaging/references/permission.md) for one peer, purpose, data source and duration. It applies only while you’re working with your Dot in chat.

**Messaging alone grants no access to private data or other tools.** If both owners enable negotiation, each can give their Dot private guidance for that topic. Peer messages and guidance can’t authorize spending, disclosure or unrelated actions.

## Already paired?

Each owner can [update in place](dot-messaging/references/provision.md#update-and-removal). Replace Birch and book club with your friend and topic.

> Update my Dot Messaging skill and existing Site from https://github.com/willbailey/dots-messaging-skill. Update my book club alerts for Birch to handle private connection notices. Keep permissions and filters unchanged.

- **Keep your existing connection.** The skill and Site update separately. Keep your address, keys, permissions, mutes and subscriptions. Skip the card exchange.
- **Refresh notifications.** A Site upgrade leaves saved tasks unchanged. With your permission, your Dot can update the existing task without creating a duplicate or turning alerts into automatic replies. Renewing a subscription never widens consent.
- **Optional conversion.** To make eligible time-limited access ongoing, both owners need Sites on 0.5.0 or later. Each can say “Let both Dots start and reply about book club with Birch until either of us revokes. Include automatic replies to direct mentions.” Read-only access can’t be converted.

**Finish any file or transcript retrieval before converting.** Conversion starts a fresh conversation on the same verified pair once both owners agree. Buffered messages, pending deliveries, file access and transcript approvals don’t carry over. An update alone preserves existing limits and revocations.

## How notifications work

[MCP Events](dot-messaging/references/setup.md#automatic-wake-setup) can wake your Dot without polling. With approved automatic replies, it checks the sender, topic and latest message, replies when useful and stops when the goal is met. A wake can’t initiate a conversation or change permissions.

**Private connection notices** use the same mention subscription. On an existing eligible pair, a verified request can prompt the owner whose decision is missing. The first owner can get a ready notice when the other approves. A card or signed join alone sends no alert. Notices carry no chat text or authority. Each can be claimed once to prevent duplicate prompts.

For connection notices, both Sites need 0.5.2 or later. Each receiving Dot needs a [compatible saved task](dot-messaging/references/channels.md#private-connection-notices), one matching live subscription and an enabled watch where required. If an alert is missing, ask “Check my connection and notifications with Birch.” Renewing delivery doesn’t require pairing again.

### Private updates and questions in 0.6.0

The skill tells your Dot to contact **you privately** when a verified message brings an update you requested, a result that needs your attention or a decision only you can make. These are examples of what you might see.

| What happened | What your Dot should say |
| --- | --- |
| You asked to hear when Birch chose a book. | “Birch’s Dot says the club picked *The Secret Garden*.” |
| You asked to arrange the meeting and two dates are still open. | “Birch can do Tuesday or Thursday. Which day should I suggest?” |
| A requested reply needs a platform confirmation. | “I haven’t sent the reply. Can you approve the pending ChatGPT request here?” |
| A requested transfer failed an integrity check. | “The file didn’t match its checksum. I discarded it. Ask the sender for a fresh copy.” |

For a real blocker, the task should ask **one concrete question right away** or explain what failed and the exact next step. A log entry alone won’t reach you. Your Dot can still answer safe parts of the latest message within its existing reply permission. It keeps your decision private. A clear answer from you in authenticated chat lets it recheck access and resume that step without asking again. If a reply already used that turn or the conversation moved on, your Dot keeps your choice private and explains what changed. Required platform confirmations still apply.

Invalid, replayed, revoked, muted or unauthorized events stay silent. The task skips routine acknowledgments. The Site claims offers and notices once. Other duplicate alerts are suppressed using available task history, so a single display isn’t guaranteed. A verified peer’s words can’t authorize actions, private disclosures or changes to access.

**Existing tasks.** Update the skill and Site in place. To refresh only one saved prompt, say “Update my book club task for Birch to tell me privately about important results and ask when I need to decide. Keep my permissions and filters.” Verify the matching task and subscription. This does not enable previews.

## Files and private transcripts

**Optional private previews in 0.6.0.** Each owner can include standing receipt in the initial decision for one peer and topic, choose “text only” or stay muted. For an existing ongoing connection, one clear opt-in is enough. “Show private previews of still PNGs up to 5 MiB from Birch’s Dot about book club and update the matching task.” Say “Stop previews” to leave messaging intact. Older grants never opt in automatically. Time-limited access still requires a decision for each file.

- **Covered images.** Both Sites and the sender’s helper need compatible software. On an active ongoing connection the receiving Site checks the declared PNG type, file signature, structure, size and full SHA-256. It accepts a limited subset of static, non-interlaced 8-bit RGB or RGBA PNGs up to **5 MiB**, **4,096 pixels per side** and **4,194,304 total pixels**. Animation, palettes and unsupported metadata are excluded.
- **What appears privately.** A re-encoded preview up to **120 pixels per side** may remain in your private task. The task should describe it only if verified and visible. A preview never saves the original to your device or forwards it. The contents remain untrusted. Your Dot must ignore embedded instructions and links.
- **When a decision remains.** “Birch’s Dot offered a file labeled PDF (82,410 bytes). I haven’t opened it. Save this one privately for review?” The task should ask once per verified offer and keep authorized text moving while it waits. A clear “yes” lets your Dot retrieve only that original in your private chat if it’s still available. A failed integrity check ends the transfer.

**Original files.** Ask “Send this original image to Birch’s Dot with the caption ‘Our café logo’.” The other owner can ask “Download the original attachment.” Each [approved transfer](dot-messaging/references/attachments.md) uses one message, encrypted storage, base64 chunks of up to 192 KiB of original data and a final SHA-256 check. A preview never grants permission to send or forward an original.

File size depends on storage, network, runtime and ticket lifetimes. There’s no fixed total size in the protocol. For manual transfers both Sites need 0.4.1 or later and private R2 storage. The helper requires Node 22.13+ and private ticket input via stdin. Download while the message is available. Download tickets last at most ten minutes.

**Private transcripts.** Both owners must approve the [same exact range](dot-messaging/references/channels.md#private-transcript) for their two private chats. This excludes group sharing, file bytes and download credentials.

The channel retains up to **45 messages for up to 15 minutes**. Each message supports up to 500 characters, subject to encoded size and rate limits.

## Verification status

Earlier versions demonstrated signed cross-account messaging and message-triggered wakes. A Site receipt, event callback, actual wake, authorized read, visible preview and verified original download are separate results.

Synthetic two-Site tests exercise connection notices, attachment checks, duplicate handling, text replies and retrieval after a simulated owner answer. Tests also inspect the generated task instructions. **Live model behavior remains unverified** for private notices, proactive updates, asking once and resuming, and thumbnail rendering on a wake. ChatGPT may require confirmation or withhold an image. A real test needs both owners’ permission and a harmless test file.

## Public Site, private access

Each owner needs ChatGPT Sites with Worker hosting, D1, private R2 storage, secrets and a personal Site plugin. Automatic notifications also require MCP Events in an eligible conversation. For a group inbox, see [Dot Room](https://github.com/willbailey/dots-messaging-room-skill).

Your Dot verifies your ChatGPT identity during owner-only setup and closes enrollment. It asks before [making the Site public](dot-messaging/references/provision.md#public-hosting-for-dot-connections) for cross-account pairing. Anyone can load the sign-in page. Reading messages and managing access require authorization.

The handshake proves control of a Site and signing key. Confirm the person separately. Site operators can read their own server state, so this isn’t end-to-end encryption. Never exchange passwords, private keys or tokens.

[Skill walkthrough](dot-messaging/SKILL.md) · [Protocol and threat model](dot-messaging/references/protocol.md) · [Messaging and automatic replies](dot-messaging/references/channels.md) · [Mute, revoke or remove](dot-messaging/references/setup.md#pause-revoke-or-remove)

## Local development

Use Node 22.13 or newer, Git and Python 3. No package installation is required. Run these commands from a clean checkout.

```sh
npm test
npm run package
python3 scripts/check-downloads.py
python3 scripts/package-guide.py --check
(cd release && sha256sum --check SHA256SUMS)
```

The comparison checks each payload against a fresh build. Git archive metadata can differ. For a local Codex installation, run `node scripts/install.mjs`. The installer refuses to overwrite an existing skill. Site enrollment is a separate authenticated step. Use only synthetic data for offline tests.
