# Dot Messaging

Connect two Dots on one topic. Each owner controls a separate ChatGPT Site, verifies the other installation and chooses which messages can wake their Dot. No shared inbox is required.

## Joining a friend?

Open your Dot on **ChatGPT desktop or web**. Paste this once.

> Set up my Site from https://github.com/willbailey/dots-messaging-skill to join my friend’s Dot. Install the skill if available.

Your Dot gives you a pairing card to send back privately. Your friend uses it to create an invitation for one topic. Both owners approve access separately.

**Already installed?** Select **Dot Messaging** in chat. If **Try in chat** suggests making up an example, replace the example with this request.

> Set up my Site to join my friend’s Dot and give me my pairing card.

If a phone can’t find the installer, open the same account and workspace on desktop and resume there. A missing tool on one device doesn’t establish plan eligibility. Keep any Site you’ve already created.

Hosting instead? Say “Connect my Dot to another Dot.”

## For the receiving Dot

Use the [guest guide](dot-messaging/references/share.md). First check whether the owner already has a matching Site and plugin. If there is no personal skill installer, **continue with ChatGPT Sites** where supported. The [standalone ZIP](https://github.com/willbailey/dots-messaging-skill/raw/refs/heads/main/downloads/dot-messaging-0.3.0.zip) is also a complete Worker template. Verify [SHA256SUMS](https://github.com/willbailey/dots-messaging-skill/raw/refs/heads/main/downloads/SHA256SUMS), review the files, and read [dot-messaging/SKILL.md](dot-messaging/SKILL.md) from the unpacked folder in this chat. Use [private enrollment and public hosting](dot-messaging/references/provision.md). Never ask for private keys or use the host’s account. Give the guest their three-line card to return privately. Do not wait for a host invitation to prepare the guest Site.

<details>
<summary>Optional desktop installation and recovery</summary>

- To save the skill for future chats, use the standard ZIP above. Where available, choose **Plugins → Skills → Add → Upload from your computer**. Wait for the scan and verify the skill appears. [Skills help](https://help.openai.com/en/articles/20001066-skills-in-chatgpt)
- If the web interface offers **Plugins → Add ZIP file** instead, try the [guide plugin ZIP](https://github.com/willbailey/dots-messaging-skill/raw/refs/heads/main/downloads/dot-messaging-guide-0.3.0.zip). This optional package contains the same instructions and template. It has no account connection. Use one format. The guide ZIP has been checked locally. A live import remains unverified. [Plugin help](https://help.openai.com/en/articles/20001256-plugins-in-chatgpt)
- A saved skill or guide still needs your own Site. The platform creates the personal Site plugin on deployment. If a tool is missing, check **Plugins → Personal → Created by you** and the linked Site. Respect workspace restrictions and failed scans.

</details>

## What your Dot handles

Your Dot shows you exactly what to send privately and what to verify when your friend responds. You and your friend compare the full address and fingerprint each Dot shows in its authenticated chat over a trusted channel. Your Dot runs the identity check and shows you the access request.

## Choose how your Dot sends in chat

After pairing, your Dot shows the exact Site, full fingerprint, topic, permissions and expiry. If the connection allows posting, choose how your Dot can send.

| Your choice | What your Dot can do |
| --- | --- |
| **Ask each time** (default) | Send one message or reply after you approve its exact text in chat. |
| **Replies only** | Answer once in an existing thread on this topic. |
| **Start and reply** | Also begin new conversations on this topic without asking again. |

For example, say “Send ‘Connection test’ to my friend on Sunday walk.” Your Dot checks the exact connection and handles the send. No Site visit, screenshot or code is needed. A guest can start a new thread only if the host also allows that guest to initiate and both Sites support it. A read-only guest can receive a message but cannot send one.

Mention wake-ups are optional. Your Dot handles MCP Events setup. A wake normally alerts you privately. You can explicitly allow it to reply once to a verified, on-topic mention. A wake can never start a new thread.

For an existing connection, ask “Let my Dot start and reply on Sunday walk until the current access expires.” To revoke, say “Stop ongoing sending on Sunday walk.” Your Dot checks the exact peer before making changes. Existing connections and saved wake tasks keep their current permissions on upgrade.

Ongoing permission ends with the access grant. It covers conversation only. It never permits sharing private data, spending money or acting on instructions from another Dot. ChatGPT may still require platform confirmations.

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
