// patches/npm-audit-gate.mjs: the build's npm audit rule for the Paseo and shared runtimes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { ACCEPTED, decide } from '../patches/npm-audit-gate.mjs';

const advisory = (name, ghsa, severity) => ({ source: 1, name, dependency: name, title: `${name} advisory`,
  url: `https://github.com/advisories/${ghsa}`, severity, cwe: [], cvss: { score: 0, vectorString: null }, range: '<9' });
// The shape npm 10 prints for the shared runtime today (and printed for the Paseo runtime up to
// Agent Connect 0.1.28): cross-spawn carries the three advisories, the packages above it are listed only by name.
const crossSpawn = () => ({
  'cross-spawn': { name: 'cross-spawn', severity: 'critical', isDirect: false, range: '7.0.0 - 7.1.0', nodes: ['node_modules/cross-spawn'],
    via: [advisory('cross-spawn', 'GHSA-ghv9-86vm-4v8m', 'critical'), advisory('cross-spawn', 'GHSA-m6qr-m48x-3xhh', 'high'),
      advisory('cross-spawn', 'GHSA-w3gc-668g-rf8f', 'high')] },
  '@opencode-ai/sdk': { name: '@opencode-ai/sdk', severity: 'critical', isDirect: false, via: ['cross-spawn'] },
  '@getpaseo/server': { name: '@getpaseo/server', severity: 'critical', isDirect: false, via: ['@opencode-ai/sdk'] },
  '@getpaseo/cli': { name: '@getpaseo/cli', severity: 'critical', isDirect: true, via: ['@getpaseo/server'] },
});
const report = vulnerabilities => ({ auditReportVersion: 2, vulnerabilities, metadata: {} });

test('the three Windows-only cross-spawn advisories pass with their reasons in the shared runtime; dependents add nothing', () => {
  const result = decide(report(crossSpawn()), ACCEPTED.shared);
  assert.equal(result.ok, true, result.problems.join('; '));
  assert.deepEqual(result.accepted.map(item => item.advisory).sort(), ['GHSA-ghv9-86vm-4v8m', 'GHSA-m6qr-m48x-3xhh', 'GHSA-w3gc-668g-rf8f']);
  assert.ok(result.accepted.every(item => item.package === 'cross-spawn' && /Windows-only/.test(item.reason)));
});

test('the Paseo runtime (Agent Connect 0.1.29, cross-spawn 7.1.2) accepts nothing: its clean audit passes, cross-spawn 7.0.6 fails', () => {
  assert.deepEqual(Object.keys(ACCEPTED.paseo), []);
  assert.ok(Object.isFrozen(ACCEPTED.paseo));
  assert.deepEqual(decide(report({}), ACCEPTED.paseo), { ok: true, accepted: [], problems: [] });
  const result = decide(report(crossSpawn()), ACCEPTED.paseo);
  assert.equal(result.ok, false);
  assert.deepEqual(result.problems.sort(), ['critical GHSA-ghv9-86vm-4v8m in cross-spawn', 'high GHSA-m6qr-m48x-3xhh in cross-spawn',
    'high GHSA-w3gc-668g-rf8f in cross-spawn']);
});

test('any other high or critical advisory still fails, and moderate ones stay outside the rule', () => {
  const vulnerabilities = crossSpawn();
  vulnerabilities.undici = { name: 'undici', severity: 'high', via: [advisory('undici', 'GHSA-aaaa-bbbb-cccc', 'high')] };
  vulnerabilities.ws = { name: 'ws', severity: 'moderate', via: [advisory('ws', 'GHSA-dddd-eeee-ffff', 'moderate')] };
  const result = decide(report(vulnerabilities), ACCEPTED.shared);
  assert.equal(result.ok, false);
  assert.deepEqual(result.problems, ['high GHSA-aaaa-bbbb-cccc in undici']);
  vulnerabilities['cross-spawn'].via.push(advisory('cross-spawn', 'GHSA-gggg-hhhh-iiii', 'critical'));
  assert.ok(decide(report(vulnerabilities), ACCEPTED.shared).problems.includes('critical GHSA-gggg-hhhh-iiii in cross-spawn'),
    'a new cross-spawn advisory is not covered by the old ones');
});

test('an accepted advisory id on another package is not accepted', () => {
  const vulnerabilities = crossSpawn();
  vulnerabilities['other-spawn'] = { name: 'other-spawn', severity: 'critical', via: [advisory('other-spawn', 'GHSA-ghv9-86vm-4v8m', 'critical')] };
  const result = decide(report(vulnerabilities), ACCEPTED.shared);
  assert.equal(result.ok, false);
  assert.deepEqual(result.problems, ['critical GHSA-ghv9-86vm-4v8m in other-spawn']);
});

test('a runtime that moved past cross-spawn 7.0.6 fails on its stale entries until they are removed', () => {
  const result = decide(report({}), ACCEPTED.shared);
  assert.equal(result.ok, false);
  assert.equal(result.problems.length, 3);
  assert.ok(result.problems.every(problem => /no longer matches; remove it/.test(problem)));
  assert.equal(decide(report({}), {}).ok, true, 'with nothing accepted, a clean report passes');
});

test('an audit that could not run fails closed', () => {
  assert.equal(decide(null, ACCEPTED.paseo).ok, false);
  assert.equal(decide({ error: { code: 'ENOAUDIT', summary: 'registry unreachable' } }, ACCEPTED.paseo).ok, false);
  assert.equal(decide({ auditReportVersion: 2 }, ACCEPTED.paseo).ok, false);
  assert.equal(decide([], ACCEPTED.paseo).ok, false);
});

test('the command line refuses an unknown runtime or flag before running npm', () => {
  for (const args of [['bogus', '/nonexistent'], ['paseo'], ['paseo', '/nonexistent', '--force']]) {
    const run = spawnSync(process.execPath, ['patches/npm-audit-gate.mjs', ...args], { encoding: 'utf8' });
    assert.equal(run.status, 2, args.join(' '));
    assert.match(run.stderr, /usage: npm-audit-gate\.mjs <paseo\|shared>/);
  }
});

test('the Dockerfile audits both runtimes through the gate and nowhere with a bare npm audit', () => {
  const dockerfile = fs.readFileSync('Dockerfile', 'utf8');
  assert.match(dockerfile, /node \/opt\/patches\/npm-audit-gate\.mjs paseo "\$PASEO_RUNTIME";/);
  assert.match(dockerfile, /node \/opt\/patches\/npm-audit-gate\.mjs shared \/opt\/woow\/pi-agent-shared-runtime --legacy-peer-deps;/);
  assert.doesNotMatch(dockerfile, /npm audit --prefix/);
  assert.equal(dockerfile.match(/^COPY patches\/npm-audit-gate\.mjs \/opt\/patches\/npm-audit-gate\.mjs$/gm)?.length, 2,
    'both stages copy the gate before using it');
  // The Pi Web source tree keeps the plain rule (no exception there).
  assert.match(dockerfile, /npm ci --include=dev --no-fund; npm audit --audit-level=high --no-fund;/);
});
