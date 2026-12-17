// Build-time npm audit gate for the bundled runtimes (Paseo runtime, shared skills/MCP runtime).
//
//   node /opt/patches/npm-audit-gate.mjs <paseo|shared> <prefix> [--legacy-peer-deps]
//
// Same rule as `npm audit --omit=dev --audit-level=high`: any high or critical advisory fails
// the build, and so does an audit that cannot run (network, registry or JSON error). The only
// difference is a short list of advisories accepted with a reason, the way the WOOW HA App Store
// accepts a vulnerability with a reason. Each entry names its package; the same advisory on any
// other package still fails. Packages that are listed only because they depend on a vulnerable
// package (their `via` holds names, not advisories) carry no advisory of their own.
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const CROSS_SPAWN = Object.freeze({
  // cross-spawn < 7.1.1: command and argument quoting when spawning on Windows. This image is
  // Linux-only, where cross-spawn does no quoting and calls child_process.spawn directly.
  // Paseo 0.18.1 (@getpaseo/server -> @opencode-ai/sdk 1.14.46) and shared runtime 0.1.6 pin
  // cross-spawn 7.0.6 exactly; even the newest Paseo (0.21.5) and @opencode-ai/sdk (1.19.6)
  // still do. When a runtime resolves cross-spawn >= 7.1.1, its gate fails on these entries
  // ("no longer matches"), so remove them from that runtime and no stale exception can linger.
  'GHSA-ghv9-86vm-4v8m': { package: 'cross-spawn', reason: 'Windows-only command injection (batch files); Linux image' },
  'GHSA-m6qr-m48x-3xhh': { package: 'cross-spawn', reason: 'Windows-only argument injection (backslashes before a quote); Linux image' },
  'GHSA-w3gc-668g-rf8f': { package: 'cross-spawn', reason: 'Windows-only command injection (non-plain program names); Linux image' },
});
// Per runtime, so a runtime that moves past the advisory fails on its own stale entries even
// while the other runtime still needs them.
export const ACCEPTED = Object.freeze({ paseo: CROSS_SPAWN, shared: CROSS_SPAWN });

const BLOCKING = new Set(['high', 'critical']);
const id = advisory => String(advisory.url || '').split('/').pop();

// Pure decision on `npm audit --json` output, so the rule is testable without npm or a network.
export function decide(report, accepted) {
  const problems = [];
  if (!report || typeof report !== 'object' || Array.isArray(report)) return { ok: false, accepted: [], problems: ['npm audit printed no JSON report'] };
  if (report.error) return { ok: false, accepted: [], problems: [`npm audit failed: ${report.error.code || 'error'}`] };
  if (!report.vulnerabilities || typeof report.vulnerabilities !== 'object') return { ok: false, accepted: [], problems: ['npm audit report has no vulnerabilities map'] };
  const seen = new Set();
  const kept = [];
  for (const [name, entry] of Object.entries(report.vulnerabilities)) {
    for (const advisory of entry?.via || []) {
      if (!advisory || typeof advisory !== 'object' || !BLOCKING.has(advisory.severity)) continue;
      const ghsa = id(advisory);
      const rule = accepted[ghsa];
      if (rule && rule.package === name && advisory.name === name) {
        seen.add(ghsa);
        kept.push({ package: name, advisory: ghsa, severity: advisory.severity, reason: rule.reason });
      } else {
        problems.push(`${advisory.severity} ${ghsa || 'advisory'} in ${name}`);
      }
    }
  }
  for (const ghsa of Object.keys(accepted)) if (!seen.has(ghsa)) problems.push(`accepted ${ghsa} no longer matches; remove it from npm-audit-gate.mjs`);
  return { ok: problems.length === 0, accepted: kept, problems };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [runtime, prefix, ...flags] = process.argv.slice(2);
  if (!Object.hasOwn(ACCEPTED, runtime || '') || !prefix || flags.some(flag => flag !== '--legacy-peer-deps')) {
    console.error('usage: npm-audit-gate.mjs <paseo|shared> <prefix> [--legacy-peer-deps]');
    process.exit(2);
  }
  const run = spawnSync('npm', ['audit', '--prefix', prefix, '--omit=dev', ...flags, '--json', '--no-fund'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  let report = null;
  try { report = JSON.parse(run.stdout); } catch { /* decide() reports it */ }
  const result = decide(report, ACCEPTED[runtime]);
  for (const item of result.accepted) console.log(`npm audit: accepted ${item.severity} ${item.advisory} in ${item.package}: ${item.reason}`);
  for (const problem of result.problems) console.error(`npm audit: ${problem}`);
  if (!result.ok) process.exit(1);
  console.log(`npm audit: no unaccepted high or critical advisory in ${prefix}`);
}
