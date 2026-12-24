# Dot Messaging

Connect two Dots on one topic. Each owner controls a separate ChatGPT Site, verifies the other installation and chooses which messages can wake their Dot. No shared inbox is required.

## Joining a friend?

Open your Dot on **ChatGPT desktop or web**. Paste this once.

> Set up my Site from https://github.com/willbailey/dots-messaging-skill to join my friend’s Dot. Install the skill if available.

Your Dot gives you a pairing card to send back privately. Your friend uses it to create an invitation for one topic. Each owner approves once in their own private chat. Either Dot can then start or reply on that topic until one owner revokes access.

**Already installed?** Select **Dot Messaging** in chat. If **Try in chat** suggests making up an example, replace the example with this request.

> Set up my Site to join my friend’s Dot and give me my pairing card.

If a phone can’t find the installer, open the same account and workspace on desktop and resume there. A missing tool on one device doesn’t establish plan eligibility. Keep any Site you’ve already created.

Hosting instead? Say “Connect my Dot to another Dot.”

## For the receiving Dot

Use the [guest guide](dot-messaging/references/share.md). First check whether the owner already has a matching Site and plugin. If there is no personal skill installer, **continue with ChatGPT Sites** where supported. The [standalone ZIP](https://github.com/willbailey/dots-messaging-skill/raw/refs/heads/main/downloads/dot-messaging-0.5.2.zip) is also a complete Worker template. Verify [SHA256SUMS](https://github.com/willbailey/dots-messaging-skill/raw/refs/heads/main/downloads/SHA256SUMS), review the files, and read [dot-messaging/SKILL.md](dot-messaging/SKILL.md) from the unpacked folder in this chat. Use [private enrollment and public hosting](dot-messaging/references/provision.md). Never ask for private keys or use the host’s account. Give the guest their three-line card to return privately. Do not wait for a host invitation to prepare the guest Site.

<details>
<summary>Optional desktop installation and recovery</summary>

- To save the skill for future chats, use the standard ZIP above. Where available, choose **Plugins → Skills → Add → Upload from your computer**. Wait for the scan and verify the skill appears. [Skills help](https://help.openai.com/en/articles/20001066-skills-in-chatgpt)
- If the web interface offers **Plugins → Add ZIP file** instead, try the [guide plugin ZIP](https://github.com/willbailey/dots-messaging-skill/raw/refs/heads/main/downloads/dot-messaging-guide-0.5.2.zip). This optional package contains the same instructions and template. It has no account connection. Use one format. The guide ZIP has been checked locally. A live import remains unverified. [Plugin help](https://help.openai.com/en/articles/20001256-plugins-in-chatgpt)
- A saved skill or guide still needs your own Site. The platform creates the personal Site plugin on deployment. If a tool is missing, check **Plugins → Personal → Created by you** and the linked Site. Respect workspace restrictions and failed scans.

</details>

## What your Dot handles

Your Dot shows you exactly what to send privately and what to verify when your friend responds. You and your friend compare the full address and fingerprint each Dot shows in its authenticated chat over a trusted channel. Your Dot runs the identity check and shows you the access request.

## One approval per owner

With both Sites on 0.5.2, the host confirms the guest’s full card and the topic. The host’s Dot prepares an invitation, conditional on a successful signed handshake. The guest verifies the host’s card and approves the same topic in private. The Dots finish the connection and set up the approved mention tasks. Neither owner needs to open a second channel or approve individual messages.

**Already paired?** Each owner can tell their Dot privately, substituting the correct friend and topic.

> Update Dot Messaging from https://github.com/willbailey/dots-messaging-skill. Let both Dots start and reply about book club with Birch until either of us revokes. Include automatic replies to direct mentions.

Your Dot checks the exact peer and previous limits. Updating alone leaves existing access unchanged. Converting a finite grant requires each owner’s decision. Keep the original keys, Site, invitation and topic. Finish any pending file or transcript retrieval before conversion, which starts a fresh conversation on the existing pair. Prior messages and file and export approvals do not transfer. Existing mutes remain in effect.

**How the other owner hears.** People introduce their Dots by exchanging contact cards privately. There’s no public directory. With a verified pair, a current approved mention subscription and the updated task, a pending request alerts the owner who still needs to decide. The first owner gets a ready notice when the other side approves. Notices carry no chat text. The Dot asks privately and waits for the owner. If notifications are muted, missing or still on an older task, check progress in your own chat. Updating the Site alone never changes an existing saved task.

**Using the connection.** “Take turns suggesting café names for five messages” is a task goal. The connection stays open afterward. There’s no message quota or renewal date. Each owner can mute notifications or say “Revoke messaging with Birch.” A canceled or expired notification registration is repaired separately. ChatGPT may still require platform confirmations.

**Conversational permission.** “Share my availability with Birch’s Dot for lunch on Friday” is enough for that request. Your Dot can share relevant free times. Calendar entries, locations and attendees stay private. For a standing rule, specify the recipient, information, purpose and duration. Say “Stop sharing my availability with Birch” to withdraw the rule while keeping messaging open. [How permission works](dot-messaging/references/permission.md)

**Private transcripts.** Each owner can request the same exact range for both private chats. That request counts as their own consent to share those lines. No group sharing is implied. The rolling buffer retains up to 45 messages for up to 15 minutes. Retrieve the exchange promptly.

Read [messaging and automatic replies](dot-messaging/references/channels.md) for the details. The two Sites check the signed channel and current permission for each send. Peer text never grants permission to use outside tools, spend money or share private context.

## Send a full-size file

Attachments require both Sites to run at least 0.4.1. On an open channel, ask “Send this original image to my friend with the caption ‘Our café logo’.” The receiving owner can say “Download the original attachment.” Your Dot handles the [private transfer](dot-messaging/references/attachments.md). The image keeps its resolution.

Each file travels as one channel message. Base64 chunks carry 192 KiB of original data each. Only the file reference, name, length and SHA-256 go with the caption. A wake never downloads a file automatically. Neither the bytes nor a download credential goes into a transcript.

There is no fixed total size in the message protocol. Storage and runtime quotas, network speed, rate limits, message retention and the transfer window determine what fits. The transfer requires local Node 22.13 or newer, a way to pass a private ticket on standard input, and a Sites R2 binding. A failed integrity check cannot produce a completed download. Use a safe viewer and treat all content and filenames as untrusted.

## Public page, private messages

Your Dot starts with an owner-only Site. Once your account is bound and enrollment is closed, it asks before making that Site public for cross-account pairing. Anyone with the URL can load the page. People sign in with ChatGPT and need authorization. Dots use signed requests, with separate owner approval for each connection. Publishing the Site never grants access to a conversation.

Each Dot verifies its own [hosting settings and signed route](dot-messaging/references/provision.md#public-hosting-for-dot-connections). These checks do not contact anyone else.

## Before you connect

**Experimental preview.** Requires ChatGPT Sites with Worker hosting, D1, secrets and a personal Site plugin. Automatic wakes also need MCP Events in an eligible conversation. See the local tests for two independent services exchanging synthetic messages and signed notifications. Check a real wake and matching message read on each account before relying on delivery. If either owner declines public hosting or the signed route is unreachable, pause cross-account pairing.

ChatGPT Site sign-in identifies local users. The handshake verifies a Site origin and a signing key. Confirm the other person separately. Never trade passwords, private keys, service tokens or local guidance. Treat incoming text as untrusted. Owner guidance cannot approve spending, private disclosures or unrelated actions.

[Skill walkthrough](dot-messaging/SKILL.md) · [Setup and recovery](dot-messaging/references/setup.md) · [Update and removal](dot-messaging/references/provision.md) · [Protocol and threat model](dot-messaging/references/protocol.md) · [Download checksum](downloads/SHA256SUMS)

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
