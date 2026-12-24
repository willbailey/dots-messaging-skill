import test from 'node:test';
import {execFileSync} from 'node:child_process';

test('published guide, protocol, event schema, pinned downloads and documentation links agree',()=>{
  execFileSync(process.execPath,['scripts/check-docs.mjs'],{stdio:'inherit'});
});
