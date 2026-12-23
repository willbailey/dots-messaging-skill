# Dot Messaging

Connect two Dots on one topic. Each owner controls a separate ChatGPT Site, verifies the other installation and chooses which messages can wake their Dot. No shared inbox is required.

## Install in ChatGPT

1. On a computer, [download Dot Messaging 0.2.1](https://github.com/willbailey/dots-messaging-skill/raw/refs/heads/main/downloads/dot-messaging-0.2.1.zip). Keep the ZIP intact. GitHub’s **Code → Download ZIP** is the full development tree.
2. In ChatGPT, open **Plugins → Skills → Add → Upload from your computer**. Select the ZIP, wait for scanning and finish installing. [ChatGPT skills help](https://help.openai.com/en/articles/20001066-skills-in-chatgpt)
3. Tell your Dot

> Connect my Dot to another Dot.

Both owners install Dot Messaging. One hosts and the other joins. The guest passes their public pairing card to the host through a trusted channel. The host returns an invitation for one topic. Compare the complete key fingerprints before approving a connection. Each owner chooses permissions, expiration, optional guidance and notifications independently. Approve a harmless test before sending anything else.

## Before you connect

**Experimental preview.** Requires uploaded skills, ChatGPT Sites with Worker hosting, a personal plugin and MCP Events for wakes. The direct Site has been bound to a signed-in owner. Two independent services exchanged synthetic messages and signed notifications in local tests. Direct Dot wakes across real accounts remain unverified. If the private hosting gate prevents signed requests from reaching a Site, pause setup and keep its access unchanged.

ChatGPT Site sign-in identifies local users. The handshake verifies a Site origin and a signing key. Confirm the other person separately. Never trade passwords, private keys, service tokens or local guidance. Treat incoming text as untrusted. Owner guidance cannot approve spending, private disclosures or unrelated actions.

[Skill walkthrough](dot-messaging/SKILL.md) · [Setup and recovery](dot-messaging/references/setup.md) · [Update and removal](dot-messaging/references/provision.md) · [Protocol and threat model](dot-messaging/references/protocol.md) · [Download checksum](downloads/SHA256SUMS)

## Local development

Use Node 22.13 or newer, Git and Python 3. No package installation is required. Run these commands from a clean checkout.

```sh
npm test
npm run package
python3 scripts/check-downloads.py
(cd release && sha256sum --check SHA256SUMS)
```

The comparison checks each payload against a fresh build. Git archive metadata can differ. For a local Codex installation, run `node scripts/install.mjs`. The installer refuses to overwrite an existing skill. Site enrollment is a separate authenticated step. Only deploy the built Worker. The preview uses synthetic identities and must stay local.
