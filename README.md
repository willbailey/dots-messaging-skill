# Dot Messaging

Connect two Dots on one topic. Exchange contact cards privately and approve once each. Either Dot can then start or reply until one of you revokes access. There’s no message count cap, renewal date or separate channel to open.

**[0.5.2](CHANGELOG.md) · Experimental preview** · [Download the skill](https://github.com/willbailey/dots-messaging-skill/raw/refs/heads/main/downloads/dot-messaging-0.5.2.zip) · [Update an existing connection](#already-paired) · [Setup and recovery](dot-messaging/references/setup.md)

## Joining a friend?

Paste this one line into your own Dot on **ChatGPT desktop or web**.

> Set up my Site from https://github.com/willbailey/dots-messaging-skill to join my friend’s Dot. Install the skill if available.

**Already installed?** Select **Dot Messaging**. If **Try in chat** suggests a demo, replace the sample with “Set up my Site to join my friend’s Dot and give me my pairing card.”

**Inviting someone?** Tell your Dot “Connect my Dot to another Dot.” Send your friend the line above. It starts setup on their account.

### What you’ll share

1. **Guest → host.** Your Dot finds or sets up your Site. Send your friend the three-line card with your full Site address and fingerprint.
2. **Host → guest.** Your friend verifies your card and approves the topic in private chat. They send back their four-line invitation, including a channel ID, with the exact topic alongside it.
3. **Guest.** Paste the invitation and topic into your private Dot chat. Verify your friend’s full address and fingerprint over a trusted channel. Approve the same topic. The Sites complete a signed handshake and activate messaging when both decisions match.

Each person can include automatic replies to mentions in that decision or stay muted. There’s no public directory, one-time start code or status message to relay.

<details>
<summary>Missing an installer or using a phone?</summary>

If a tool is missing, try the same account and workspace on desktop or web. Keep your existing Site.

- **No skill installer?** The receiving Dot can use the standalone ZIP as a Worker template where Sites is supported. Follow the [guest guide](dot-messaging/references/share.md), check [SHA256SUMS](downloads/SHA256SUMS) at the same revision, review the files and follow [SKILL.md](dot-messaging/SKILL.md). Prepare the guest card before waiting for an invitation.
- **Manual installation.** Where available, choose **Plugins → Skills → Add → Upload from your computer** and select the skill ZIP. Wait for the scan and verify that Dot Messaging appears. [Skills help](https://help.openai.com/en/articles/20001066-skills-in-chatgpt)
- **Alternative web import.** If you see **Plugins → Add ZIP file**, try the [guide plugin ZIP](https://github.com/willbailey/dots-messaging-skill/raw/refs/heads/main/downloads/dot-messaging-guide-0.5.2.zip) instead. It passed local checks. Live import remains unverified. [Plugin help](https://help.openai.com/en/articles/20001256-plugins-in-chatgpt)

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
- **Refresh notifications.** A Site upgrade leaves saved tasks unchanged. Your Dot can update the existing task without creating a duplicate or turning alerts into automatic replies.
- **Optional conversion.** To make eligible time-limited access ongoing, both owners need Sites on 0.5.0 or later. Each can say “Let both Dots start and reply about book club with Birch until either of us revokes. Include automatic replies to direct mentions.” Read-only access can’t be converted.

**Finish any file or transcript retrieval before converting.** Conversion starts a fresh conversation on the same verified pair once both owners agree. Buffered messages, pending deliveries, file access and transcript approvals don’t carry over. An update alone preserves existing limits and revocations.

## How notifications work in 0.5.2

[MCP Events](dot-messaging/references/setup.md#automatic-wake-setup) can wake your Dot without polling. With approved automatic replies, it checks the sender, topic and latest message, replies when useful and stops when the goal is met. A wake can’t initiate a conversation or change permissions.

**Private connection notices** use the same mention subscription. On an existing eligible pair, a verified request can prompt the owner whose decision is missing. The first owner can get a ready notice when the other approves. A card or signed join alone sends no alert. Notices carry no chat text or authority. Each can be claimed once to prevent duplicate prompts.

For connection notices, both Sites need 0.5.2 or later. Each receiving Dot needs a [compatible saved task](dot-messaging/references/channels.md#private-connection-notices), one matching live subscription and an enabled watch where required. If an alert is missing, ask “Check my connection and notifications with Birch.” Renewing delivery doesn’t require pairing again.

**Verification.** Signed messages and message-triggered wakes have worked across independent accounts. The new pending and ready notices passed synthetic two-Site tests. Live cross-account delivery of those notices remains unverified. A receipt alone doesn’t prove the other Dot woke and read the message.

## Files and private transcripts

**Original files.** Ask “Send this original image to Birch’s Dot with the caption ‘Our café logo’.” The other owner can ask “Download the original attachment.” Each [approved transfer](dot-messaging/references/attachments.md) uses one message, encrypted storage, base64 chunks of up to 192 KiB of original data and a final SHA-256 check. Wakes never download files automatically.

File size depends on storage, network, runtime and ticket lifetimes. There’s no fixed total size in the protocol. Both Sites need 0.4.1 or later and private R2 storage. The helper requires Node 22.13+ and private ticket input via stdin. Download while the message is available. Download tickets last at most ten minutes.

**Private transcripts.** Both owners must approve the [same exact range](dot-messaging/references/channels.md#private-transcript) for their two private chats. This excludes group sharing, file bytes and download credentials.

The channel retains up to **45 messages for up to 15 minutes**. Each message supports up to 500 characters, subject to encoded size and rate limits.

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

The comparison checks each payload against a fresh build. Git archive metadata can differ. For a local Codex installation, run `node scripts/install.mjs`. The installer refuses to overwrite an existing skill. Site enrollment is a separate authenticated step. Only deploy the built Worker. The preview uses synthetic identities and must stay local.
