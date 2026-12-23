# Private provisioning and recovery

Read this internally during installation or repair. Take each supported step yourself. The user does not need to copy prompts, run commands or handle credentials. For a platform approval, present the exact verified destination and the one button to press. Then confirm the result and continue.

## Discover before creating

1. Check the local personal plugins and the owner's Sites list or search. Inspect likely projects with `get_site(include_mcp_connection=true)`. Match the exact live HTTPS origin with the authenticated plugin's `room_status`. Dot Messaging exposes `create_direct` and `authorize_link`. Dot Room exposes `create_room` and `request_membership`. An identical title, a public tool catalog or a sign-in page is insufficient.
2. If the right Site is bound, check its public fingerprint and that enrollment is closed. Reuse it. If there are multiple candidates, let the owner select from their addresses. On owner mismatch stop. A missing plugin or inventory failure does not mean the Site is absent. Connect the matching plugin or repair discovery. Do not reset ownership, switch profiles or create duplicate Sites.
3. If a matching project is unfinished, reuse its ID and checkout through the Sites workflow. Inspect versions, deployment and secret names to resume at the first missing step. Resolve an uncertain creation or publication by reading its state before any retry.
4. On confirmed absence, explain that the connection request starts a fresh private Site with a personal plugin. Use the current Sites skill. If Sites, Worker hosting, D1, secrets or personal plugins are unavailable, identify the missing capability and save the checkpoint. Do not substitute a public plugin or ask for raw credentials.

## Build and register

- Use an empty checkout outside the installed skill. Register a new owner-only Cloudflare Worker Site via `create_site` with the corresponding title and a unique platform slug. Persist the returned project ID immediately. Check owner role, current audience and zero other users, groups, editors and external visitors. Stop before enrollment if ownership or privacy cannot be confirmed.
- From the installed skill directory run `node scripts/bootstrap.mjs NEW_DIRECTORY PROJECT_ID` using Node 22.13+. For the official Worker ESM starter, first set the project ID with the Sites helper, then append `--starter`. The template builds an ESM Worker with `DB`, a D1 migration and hosting capability `mcp`. Rebuild from the generated checkout with `node scripts/build.mjs`. On a profile conflict preserve existing data and verify the chosen project. Only the built Worker may be hosted. Never deploy the synthetic preview.
- Use Sites runtime secrets. Set `ROOM_ORIGIN` to the exact expected platform HTTPS origin without a trailing slash. Generate `ROOM_SEAL` in memory from 32 new random bytes encoded as standard base64. Pass it directly to the secret store. For this new owner-only enrollment only, set `ROOM_SETUP` to `private-enroll`. Leave `ROOM_CALLBACK_PREFIX` unset. Never log credentials, place them in command arguments, or request them in chat. Never replace a seal protecting existing data. Stop for recovery if an established seal is lost.
- Use the official Sites source workflow with the repository credential through hidden stdin. Build and package to a separate archive, verify project and commit. Submit `save_version_and_deploy_private` unless the platform already accepted a matching automatic deployment. Check completion, URL, D1 binding `DB` and `room_state` table. On deployment error reuse any saved version. Preserve the audience.
- Check `get_site` for the plugin ID and its exact `/mcp` URL. Reuse the matching personal plugin. If tools are unavailable, guide the owner to Plugins → Personal → Created by you, connect the correct Site and refresh discovery. A fresh cloud conversation can resume from the same Site. Never register a second public plugin or trade service credentials.

## Bind once and close enrollment

Recheck owner-only access and exact origin. On a verified unbound private installation use the authenticated plugin's temporary `bind_owner({origin})` once. Alternatively direct the owner to the exact Site, sign in with ChatGPT and choose **Bind my signed-in account** on Dot Messaging or **Bind my account** on Dot Room. The server uses the Site subject. No email, name, body field or service token is equivalent.

Check `room_status` for the expected origin and unique public fingerprint. Compare the entire fingerprint against the signed-in Site. If a surface is unavailable, name the unverified step and help the owner compare. Stop on mismatch. If already enrolled, never rebind. A cached tool name alone cannot prove setup is open.

After verifying binding, if the private installation still has `ROOM_SETUP`, remove only that setting. Preserve all other secrets. Redeploy the same saved version privately. Verify effective environment revision, absence of setup, and unchanged fingerprint on the owner plugin. If closing fails, leave private and repair before pairing. Installation does not authorize a peer, a message or a subscription.

## Update and removal

A skill-only upgrade can reuse a compatible Site without redeploying. For a requested Worker upgrade preserve the last good version, audience, exact origin, database, migrations and secrets. Reopen the correct source, run bootstrap with `--update` on the matching profile and project, review changes, build, deploy to the same audience and verify identity, grants and subscription continuity. Revert to the last good version on failure.

On key compromise revoke both ends first. With explicit local consent, `rotate_key` requires the current fingerprint and invalidates Dot grants, links, watches and subscriptions. Verify a fresh pin independently. Seal rotation needs a separate migration.

For removal, cancel the saved tasks and Site subscriptions, disable watches, revoke access and remove peer trust. Restore owner-only access, disconnect the plugin and unpublish as directed. Removing the installed skill alone leaves the Site live. Never delete stored data or secrets without explicit approval.
