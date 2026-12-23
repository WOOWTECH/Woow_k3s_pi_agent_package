import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { clearBootPid, paseoHome, paseoProcesses, QUARANTINE_PREFIX, KEEP_QUARANTINES } from '../rootfs/usr/local/bin/pi-paseo-boot-pid.mjs';

const SCRIPT = new URL('../rootfs/usr/local/bin/pi-paseo-boot-pid.mjs', import.meta.url).pathname;
// What the patched Paseo writer leaves behind (pid-lock.js with piPaseoProtocol); the PID is from the old container.
const RECORD = JSON.stringify({ pid: 320, startedAt: '2026-12-23T11:15:48.000Z', bootId: '0f5b7f2e-1111-4222-8333-944455556666', uid: process.getuid(), heartbeat: true, piPaseoProtocol: 'linux-flock-v1', listen: '127.0.0.1:6769' });
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-paseo-boot-pid-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const agentDir = path.join(root, 'agent'), home = path.join(agentDir, 'pi-paseo', 'daemon');
  fs.mkdirSync(home, { recursive: true, mode: 0o700 }); fs.chmodSync(home, 0o700);
  const pidFile = path.join(home, 'paseo.pid');
  fs.writeFileSync(pidFile, RECORD, { mode: 0o644 });
  const kept = ['.pi-paseo-owner.json', 'daemon-keypair.json', 'server-id'];
  for (const name of kept) fs.writeFileSync(path.join(home, name), name, { mode: 0o600 });
  const quarantines = () => fs.readdirSync(home).filter(name => name.startsWith(QUARANTINE_PREFIX)).sort();
  return { root, agentDir, home, pidFile, kept, quarantines };
}
const none = () => [];

test('the home is found the way the plugin finds it', () => {
  assert.equal(paseoHome({ PI_CODING_AGENT_DIR: '/data/pi-agent' }), '/data/pi-agent/pi-paseo/daemon');
  assert.equal(paseoHome({ PI_AGENT_DATA_DIR: '/x' }), '/x/pi-paseo/daemon');
  assert.equal(paseoHome({ PI_CODING_AGENT_DIR: '/a', PI_PASEO_STATE_DIR: '/s' }), '/s/daemon');
  assert.equal(paseoHome({}), '/data/pi-agent/pi-paseo/daemon');
});

test('a PID file the previous container left is moved aside, byte for byte, and nothing else changes', t => {
  const f = fixture(t);
  const result = clearBootPid({ home: f.home, processes: none, now: () => new Date('2026-12-23T12:00:00.000Z') });
  assert.equal(result.action, 'quarantined'); assert.equal(result.pid, 320);
  assert.equal(fs.existsSync(f.pidFile), false);
  assert.deepEqual(f.quarantines(), [result.quarantine]);
  assert.match(result.quarantine, /^\.paseo\.pid\.stale-boot-20261223T120000000Z-[0-9a-f-]{36}$/);
  assert.equal(fs.readFileSync(path.join(f.home, result.quarantine), 'utf8'), RECORD);
  for (const name of f.kept) assert.equal(fs.readFileSync(path.join(f.home, name), 'utf8'), name);
  // The plugin's transition guard is the only file it may add, private like the plugin creates it.
  assert.equal(fs.statSync(path.join(f.home, '.pi-paseo-pid-transition.guard')).mode & 0o777, 0o600);
  assert.equal(clearBootPid({ home: f.home, processes: none }).action, 'none');
});

test('the PID in the file being taken by an unrelated live process is exactly the case it clears', async t => {
  const f = fixture(t);
  const other = spawn('sleep', ['30'], { stdio: 'ignore' }); t.after(() => other.kill('SIGKILL'));
  await new Promise(resolve => other.once('spawn', resolve));
  fs.writeFileSync(f.pidFile, JSON.stringify({ ...JSON.parse(RECORD), pid: other.pid }));
  // The real scan must not count it. (Its answer is not passed on: a host that runs its own Paseo, like pi1, would keep the file.)
  const result = clearBootPid({ home: f.home, processes: home => {
    const found = paseoProcesses(home);
    assert.ok(Array.isArray(found)); assert.ok(!found.includes(other.pid));
    return [];
  } });
  assert.equal(result.action, 'quarantined'); assert.equal(result.pid, other.pid);
});

test('a running Paseo, or a process that cannot be inspected, leaves the file in place', t => {
  const f = fixture(t);
  assert.deepEqual(clearBootPid({ home: f.home, processes: () => [4242] }), { action: 'kept', reason: 'paseo-running' });
  assert.deepEqual(clearBootPid({ home: f.home, processes: () => null }), { action: 'kept', reason: 'process-uninspectable' });
  assert.equal(fs.readFileSync(f.pidFile, 'utf8'), RECORD); assert.deepEqual(f.quarantines(), []);
});

test('a Paseo process of this home, or one titled Paseo, counts as running Paseo; others do not', async t => {
  const f = fixture(t);
  const entry = '/opt/x/node_modules/@getpaseo/server/dist/scripts/supervisor-entrypoint.js';
  const idle = ['-e', 'setTimeout(() => {}, 30000)'];
  const daemon = spawn(process.execPath, [...idle, entry], { stdio: 'ignore', env: { ...process.env, PASEO_HOME: f.home } });
  const elsewhere = spawn(process.execPath, [...idle, entry], { stdio: 'ignore', env: { ...process.env, PASEO_HOME: path.join(f.root, 'elsewhere') } });
  const unrelated = spawn('sleep', ['30'], { stdio: 'ignore', env: { ...process.env, PASEO_HOME: f.home } });
  t.after(() => { for (const child of [daemon, elsewhere, unrelated]) child.kill('SIGKILL'); });
  await Promise.all([daemon, elsewhere, unrelated].map(child => new Promise(resolve => child.once('spawn', resolve))));
  const found = paseoProcesses(f.home);
  assert.ok(Array.isArray(found), 'this user\'s Paseo candidates must be inspectable here');
  assert.ok(found.includes(daemon.pid)); assert.ok(!found.includes(elsewhere.pid)); assert.ok(!found.includes(unrelated.pid));
  assert.ok(!found.includes(process.pid));
  // A fake /proc. A retitled supervisor of any home counts. Only a Paseo command line has its environment read, so an
  // unrelated process that denies it is no obstacle, and a Paseo candidate that denies it means "cannot tell".
  const proc = path.join(f.root, 'proc');
  const add = (pid, cmdline, environ) => {
    fs.mkdirSync(path.join(proc, pid), { recursive: true }); fs.writeFileSync(path.join(proc, pid, 'cmdline'), cmdline);
    if (environ === null) fs.mkdirSync(path.join(proc, pid, 'environ')); else fs.writeFileSync(path.join(proc, pid, 'environ'), environ);
  };
  add('7', 'node\0server.js\0', `PASEO_HOME=${f.home}\0`); add('8', 'Paseo Supervisor\0', null); add('11', 'bash\0', null);
  add('12', `node\0${entry}\0`, 'PASEO_HOME=/other\0'); add('13', `/usr/bin/node\0/r/node_modules/.bin/paseo\0daemon\0`, `PASEO_HOME=${f.home}\0`);
  assert.deepEqual(paseoProcesses(f.home, { proc, self: 1 }).sort((a, b) => a - b), [8, 13]);
  add('9', `node\0${entry}\0`, null);
  assert.equal(paseoProcesses(f.home, { proc, self: 1 }), null);
  assert.deepEqual(paseoProcesses(f.home, { proc, self: 9 }).sort((a, b) => a - b), [8, 13], 'this process itself is skipped');
});

test('anything it cannot trust is left for the plugin, which fails closed', t => {
  const f = fixture(t);
  fs.chmodSync(f.home, 0o770);
  assert.deepEqual(clearBootPid({ home: f.home, processes: none }), { action: 'kept', reason: 'unsafe-home' });
  fs.chmodSync(f.home, 0o700);
  const link = path.join(f.root, 'linked-home'); fs.symlinkSync(f.home, link);
  assert.deepEqual(clearBootPid({ home: link, processes: none }), { action: 'kept', reason: 'unsafe-path' });
  fs.linkSync(f.pidFile, path.join(f.root, 'second-link'));
  assert.deepEqual(clearBootPid({ home: f.home, processes: none }), { action: 'kept', reason: 'unsafe-pid-file' });
  fs.unlinkSync(path.join(f.root, 'second-link'));
  fs.chmodSync(f.pidFile, 0o646);
  assert.deepEqual(clearBootPid({ home: f.home, processes: none }), { action: 'kept', reason: 'unsafe-pid-file' });
  fs.chmodSync(f.pidFile, 0o644);
  for (const text of ['not json', '{"pid":"320"}', '{"pid":0}', '{}']) {
    fs.writeFileSync(f.pidFile, text);
    assert.deepEqual(clearBootPid({ home: f.home, processes: none }), { action: 'kept', reason: 'not-a-pid-record' });
  }
  fs.rmSync(f.pidFile); fs.symlinkSync(path.join(f.root, 'elsewhere.pid'), f.pidFile);
  assert.deepEqual(clearBootPid({ home: f.home, processes: none }), { action: 'kept', reason: 'unsafe-path' });
  assert.deepEqual(f.quarantines(), []);
  assert.deepEqual(clearBootPid({ home: path.join(f.root, 'absent', 'daemon'), processes: none }), { action: 'none', reason: 'no-home' });
});

test('a writer holding the plugin\'s PID transition lock wins', t => {
  const f = fixture(t);
  const guard = path.join(f.home, '.pi-paseo-pid-transition.guard');
  fs.writeFileSync(guard, '', { mode: 0o600 });
  const holder = spawn('flock', ['--exclusive', guard, 'sleep', '30'], { stdio: 'ignore' }); t.after(() => holder.kill('SIGKILL'));
  for (let i = 0; i < 100 && spawnSync('flock', ['--exclusive', '--nonblock', guard, 'true']).status === 0; i++) spawnSync('sleep', ['0.05']);
  assert.deepEqual(clearBootPid({ home: f.home, processes: none }), { action: 'kept', reason: 'transition-busy' });
  assert.equal(fs.readFileSync(f.pidFile, 'utf8'), RECORD);
});

test('only the newest boot quarantines are kept; the plugin\'s own evidence is never removed', t => {
  const f = fixture(t);
  const plugin = path.join(f.home, '.paseo.pid.stale-1b2c3d4e-0000-4000-8000-000000000000'); fs.writeFileSync(plugin, RECORD);
  const names = [];
  for (let i = 0; i < KEEP_QUARANTINES + 3; i++) {
    fs.writeFileSync(f.pidFile, RECORD);
    const result = clearBootPid({ home: f.home, processes: none, now: () => new Date(Date.UTC(2026, 11, 23, 12, i)) });
    assert.equal(result.action, 'quarantined'); names.push(result.quarantine);
  }
  assert.deepEqual(f.quarantines(), names.slice(-KEEP_QUARANTINES));
  assert.equal(fs.readFileSync(plugin, 'utf8'), RECORD);
});

test('the boot step prints one line, never the record, and never fails the boot', t => {
  const f = fixture(t);
  const env = { ...process.env, PI_CODING_AGENT_DIR: f.agentDir, PI_AGENT_DATA_DIR: f.agentDir }; delete env.PI_PASEO_STATE_DIR;
  // The real /proc of this host may run a Paseo of its own (pi1 does); the step must then leave the file alone.
  const run = spawnSync(process.execPath, [SCRIPT], { env, encoding: 'utf8', timeout: 20000 });
  assert.equal(run.status, 0); assert.equal(run.stderr, '');
  assert.match(run.stdout, /^\[pi-paseo\] (moved aside the PID file the previous container left \(pid 320\) to \.paseo\.pid\.stale-boot-\S+|left the Paseo PID file in place \((paseo-running|process-uninspectable)\))\n$/);
  assert.doesNotMatch(run.stdout, /bootId|startedAt|0f5b7f2e/);
  fs.chmodSync(f.home, 0o000);
  let blocked; try { blocked = spawnSync(process.execPath, [SCRIPT], { env, encoding: 'utf8', timeout: 20000 }); } finally { fs.chmodSync(f.home, 0o700); }
  assert.equal(blocked.status, 0);
  assert.match(blocked.stdout, /^\[pi-paseo\] (left the Paseo PID file in place \(unsafe-(home|path)\)|boot PID check skipped \(\w+\))\n$/);
});

test('pi-web-start.sh runs the step before anything can start Paseo', () => {
  const start = fs.readFileSync(new URL('../rootfs/usr/local/bin/pi-web-start.sh', import.meta.url), 'utf8');
  const lines = start.split('\n').filter(line => line.trim() && !line.trimStart().startsWith('#'));
  const step = lines.findIndex(line => line.startsWith('node /usr/local/bin/pi-paseo-boot-pid.mjs || '));
  assert.ok(step > 0, 'the step runs and a failure never stops the boot');
  assert.ok(step < lines.findIndex(line => line.startsWith('node /usr/local/bin/pi-paseo-seed.mjs')));
  assert.ok(step < lines.findIndex(line => line === 'exec node /usr/local/lib/pi-connect/launch.mjs'));
  assert.ok(step > lines.findIndex(line => line.startsWith('source /usr/local/bin/pi-agent-env.sh')), 'PI_CODING_AGENT_DIR is set first');
});
