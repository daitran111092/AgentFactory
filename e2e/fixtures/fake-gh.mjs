#!/usr/bin/env node
// Fake `gh` for the CI e2e: answers `pr view` and `api …/statuses` from the JSON state file $FAKE_GH_STATE.
import { readFileSync } from 'node:fs';
const args = process.argv.slice(2);
let st = { pr: 'OPEN', statuses: [] };
try { st = { ...st, ...JSON.parse(readFileSync(process.env.FAKE_GH_STATE, 'utf8')) }; } catch {}
if (args[0] === 'pr' && args[1] === 'view') {
  const merged = st.pr === 'MERGED';
  console.log(JSON.stringify({ number: 7, url: 'https://github.com/acme/demo/pull/7', baseRefName: 'release/staging', state: st.pr,
    mergedAt: merged ? new Date(Date.now() - 1000).toISOString() : null, mergeCommit: merged ? { oid: 'abc123' } : null }));
} else if (args[0] === 'api') {
  console.log(JSON.stringify(st.statuses));
} else {
  console.error(`fake-gh: unsupported ${args.join(' ')}`);
  process.exit(1);
}
