# Peer delivery test fixture

Run `node --test test/peer-model.test.mjs` from the project root or run `npm test`.

This in-memory model tests independent sending, crossed messages, duplicate delivery, local approval, reply loops and revocation with synthetic identities. It predates the production transport. Its packets, timers and in-memory snapshots are specific to these tests. The installer and Worker never load it.

The [production protocol](../../../PROTOCOL.md#one-message-after-the-switch) uses [signed references and authenticated reads](../../../dot-messaging/assets/site/src/peers.mjs). Each peer orders its own sends. The [migration tests](../../peer-migration.test.mjs) cover the transition from the original single-writer transport. Older peers, finite grants and pairs waiting for an idle boundary can still use that original path.
