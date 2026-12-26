# Production-first releases

**Publish only what the production Site and primary Dot already run.** This checklist applies to every release following 0.9.2. It governs the maintainer’s installation. Other owners choose their own upgrades.

[0.9.2](https://github.com/willbailey/dots-messaging-skill/commit/43888ffea16dab6e7a3c3f7081ac0911ca26ad23) went to GitHub before the production upgrade was requested. Keep its original bytes and checksums. Verify the in-place upgrade with that release and record the actual outcome separately. The public commit and CI results alone cannot establish what is live.

## 1. Freeze the build privately

- [ ] Reconcile the current public commit, previous installers and the production version. Resolve any mismatch before starting a new release. Work privately until the live checks pass. A branch, tag or draft on a public repository can disclose a build.
- [ ] Review the changes, migration and compatibility. Match the software version across the Site, MCP initialization, signed software claim, installer, guide, discovery metadata, README, change log and protocol references. Keep the wire version separate.
- [ ] From a clean source commit, run `npm run package`. Stage the skill ZIP and guide ZIP with their SHA-256 entries in `downloads/`. Keep prior downloads intact. Freeze the release tree and record the source commit, tree ID, file names and both SHA-256 values privately. Exclude deployment credentials, profile material, account identifiers, invitation URLs and private data.
- [ ] Rehearse the [CI workflow](.github/workflows/ci.yml) locally on the frozen tree, including documentation, both Node versions, regression and peer tests, ZIP contents, checksum verification, fresh setup and upgrades from the deployed release. Test the actual frozen downloads. Use isolated synthetic installations for signed exchanges, invitation previews, revocation and failure recovery. Run the [browser rehearsal](#local-development).
- [ ] Keep the frozen ZIPs. A rebuild may differ in archive metadata. Compare the rebuilt payload to the frozen files and publish only the original verified bytes.

## 2. Upgrade the existing production installation

- [ ] Obtain deployment and installation authorization through supported controls. Respect any native confirmation. Match the exact Site, verified owner, plugin, origin, signing fingerprint and current deployment. Confirm an available recovery point for the Site and data before any migration. Keep the last compatible build.
- [ ] Compare private state in memory using the [upgrade guide](dot-messaging/references/provision.md#update-and-removal). Include every connection and pin, scope and expiration, revocation, mute and watch, task and subscription, instructions, sharing and receipt settings, history and retention, protocol records, retained files and invitation state. Keep only a sanitized comparison result. Never export raw state, message bodies or credentials.
- [ ] Verify both frozen hashes again. Update the existing Site from the frozen skill using the supported in-place path. Install the same skill on the primary Dot through its supported installer. Preserve the original project, owner binding, keys, seal, storage, audience and personal plugin. Keep enrollment closed. Refresh the catalog without creating a second Site, plugin or task. Any task prompt change requires its own authorization.

## 3. Require a real owner smoke check

- [ ] Confirm the active deployment, Worker version, fresh MCP catalog and installed skill all match the frozen version. Check the live deployment against the reviewed build and verify the installed payload where supported. Confirm the original owner identity, signing pin and state comparison. Investigate any unexpected difference.
- [ ] Check that the root is identical across sessions and never loads the owner script. Confirm anonymous `/admin`, its assets and log endpoints return 401, and that a signed-in outsider gets 403 in isolation. Verify no invitation token is requested on dashboard load.
- [ ] In the authenticated primary Dot context, verify the current name and appearance using the [private profile path](dot-messaging/references/profile.md). For a returned picture, confirm the sanitized copy. For a verified default avatar without an image, check the built-in Dot icon and `defaultAvatar:true`. A failed lookup cannot qualify for this path. Confirm the signed-in owner sees the correct display and matching icon on desktop and mobile. Synthetic tests alone cannot satisfy this check. Respect manual or paused profiles. If the check requires missing permission, tools or a private transfer path, stop and report the blocker. Never put image bytes, source URLs, personal screenshots or profile identifiers in chat, Git or release evidence.
- [ ] Check connection and permission controls, history availability, saved packet and receipt state, and subscription health without sending anything. Confirm anonymous access still excludes owner data, logs and settings. Never create, fetch, reset or consume an invitation to test a release. Use isolated fixtures for invitation pages and Open Graph cards. Never contact peers for a smoke test without separate approval.
- [ ] Record the verified version, artifact digests, test results, live check time and pass or failure privately. Report limitations explicitly. The maintainer must verify these steps because CI has no owner session.

## 4. Publish once and verify

- [ ] Immediately before publication, recheck the production version, installed skill, frozen source tree, ZIP hashes and expected GitHub branch head. If anything changed, stop and reconcile. Any changed build must repeat the freeze, upgrade and live checks.
- [ ] With publication authority, publish the reviewed tree, docs, both exact ZIPs and checksum manifest together. Preserve existing versions and tags. Verify the remote tree and commit. Download both archives anonymously from the published links and compare them with the frozen SHA-256 values.
- [ ] Check GitHub Actions for that exact commit and both matrix jobs. Verify public discovery and installer links now resolve to the running version. Only after all checks pass may the designated sender issue separately authorized peer notices. Publication itself grants no permission to contact anyone.

## If a check fails

Hold publication and notices. For an uncertain operation, inspect the actual deployment, installed skill and repository before retrying. If a live change is unsafe, restrict exposure using supported controls and alert the owner. Restore a previous build only when it safely preserves the current schema, retained files, approvals and revocations. Otherwise use a compatible forward fix. Never restore stale permissions from a backup, rotate credentials, reset invitations or recreate subscriptions as a release shortcut. If publication already occurred, pause notices, disclose the mismatch and publish a corrected version through the full checklist. Never replace a published ZIP in place.

## Local development

For browser testing install Playwright and its Chromium and WebKit runtimes in a development environment. Run `CHECK_WEBKIT=1 node scripts/check-browser.mjs` before releasing changes to invitation handling. Set `CHROMIUM` to use a local Chromium executable. The check intercepts synthetic requests locally, preserves the browser’s own Origin header and checks anonymous opening, copying, reloading and reopening. It writes synthetic screenshots to a temporary directory. This checks browser engines without sending an iMessage.

Run `npm run docs:check` to check links, version alignment, installer hashes, signing behavior and the event schema. Use `npm run docs:sync` to regenerate the protocol table after a reviewed change. CI runs the checks with the tests. The standard test run includes the [peer model](test/fixtures/peer-model/README.md) and production migration tests.

Use Node 22.13 or newer, Git and Python 3. No package installation is required. Run these commands from a clean checkout.

```sh
npm test
npm run package
python3 scripts/check-downloads.py
python3 scripts/package-guide.py --check
(cd release && sha256sum --check SHA256SUMS)
```

The comparison checks each payload against a fresh build. Git archive metadata can differ. For a local Codex installation, run `node scripts/install.mjs`. The installer refuses to overwrite an existing skill. Site enrollment is a separate authenticated step. Use only synthetic data for offline tests.
