#!/usr/bin/env node
// Container boot: move aside the Paseo PID file the previous container left on the data volume.
//
// A pod restart (every image rollout) kills the Paseo daemon with the old container, so its
// paseo.pid stays on the volume. The PID inside belongs to a PID namespace that no longer exists.
// In the new container PIDs start again from 1, and while Agent Connect starts (provider probes,
// npm, flock) a short-lived process can get that same number. The plugin then reads the old file
// as a live daemon that is not its own and the start fails (DAEMON_NOT_OWNED, COMMAND_FAILED or
// DAEMON_UNREACHABLE): about half of the first starts after a restart in the 12-23 trial.
//
// This runs from pi-web-start.sh before anything can start Paseo. It only renames the file
// (to .paseo.pid.stale-boot-<time>-<uuid> beside it, like the plugin's own stale-PID recovery),
// never deletes it, never signals a process, and leaves everything alone when it cannot be sure:
//   * a path component is a link, the daemon home is not this user's private directory (0700),
//     or the PID file is not this user's regular file with one link: the plugin fails closed;
//   * the file is not a PID record (JSON with an integer pid);
//   * another process holds the plugin's PID transition lock (.pi-paseo-pid-transition.guard);
//   * any other process of this user runs Paseo (title "Paseo ...", or a Paseo command line with
//     PASEO_HOME of this home in its environment), or such a process cannot be inspected.
// Two pods never share the volume (RWO, Recreate), and a container restart gets a new PID
// namespace, so at this point no process of the old container can still own the file.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const QUARANTINE_PREFIX = '.paseo.pid.stale-boot-';
export const KEEP_QUARANTINES = 5;
const MAX_RECORD = 65536;

// Same resolution as the plugin (src/state.mjs locations()).
export function paseoHome(env = process.env) {
  const agentDir = path.resolve(env.PI_CODING_AGENT_DIR || env.PI_AGENT_DATA_DIR || '/data/pi-agent');
  return path.join(path.resolve(env.PI_PASEO_STATE_DIR || path.join(agentDir, 'pi-paseo')), 'daemon');
}
function noLinks(file) {
  for (let p = path.resolve(file); ; p = path.dirname(p)) {
    try { if (fs.lstatSync(p).isSymbolicLink()) return false; } catch (error) { if (error.code !== 'ENOENT') return false; }
    if (p === path.dirname(p)) return true;
  }
}
function lstat(file) { try { return fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } }
const sameInode = (a, b) => !!a && !!b && a.dev === b.dev && a.ino === b.ino;

// Processes of this user that run Paseo. null: one of them could not be inspected.
export function paseoProcesses(home, { proc = '/proc', uid = process.getuid(), self = process.pid } = {}) {
  const skip = new Set([self]);
  for (let pid = self, hops = 0; pid > 1 && hops < 64; hops++) { // this process and its ancestors are not Paseo
    try { const stat = fs.readFileSync(path.join(proc, String(pid), 'stat'), 'utf8'); pid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]); skip.add(pid); }
    catch { break; }
  }
  const found = [];
  for (const name of fs.readdirSync(proc)) {
    if (!/^\d+$/.test(name) || skip.has(Number(name))) continue;
    const dir = path.join(proc, name);
    try {
      if (fs.statSync(dir).uid !== uid) continue;
      // Like the plugin (assertNoHomeSupervisor), the command line, which anyone can read, picks the candidates and only
      // their environment is read: a process of this user can deny it (seen on pi1 for an exited video-tools-init).
      const args = fs.readFileSync(path.join(dir, 'cmdline'), 'utf8').split('\0');
      if (/^Paseo /.test(args[0] || '')) { found.push(Number(name)); continue; } // a retitled supervisor or daemon, any home
      if (!args.some(arg => /@getpaseo\/|supervisor-entrypoint\.js$|(^|\/)paseo$/.test(arg))) continue;
      const env = fs.readFileSync(path.join(dir, 'environ'), 'utf8').split('\0');
      if (env.includes(`PASEO_HOME=${home}`)) found.push(Number(name));
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ESRCH') continue; // ended meanwhile
      return null;
    }
  }
  return found;
}

function withGuard(home, fn) {
  const guard = path.join(home, '.pi-paseo-pid-transition.guard');
  if (!noLinks(guard)) return { action: 'kept', reason: 'unsafe-guard' };
  const fd = fs.openSync(guard, fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK, 0o600);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 || (stat.mode & 0o077) || !sameInode(stat, lstat(guard))) return { action: 'kept', reason: 'unsafe-guard' };
    // The plugin's protocol (pid-transition.mjs, linux-flock-v1): an exclusive flock on this inode.
    const lock = spawnSync('flock', ['--exclusive', '--nonblock', '--conflict-exit-code', '73', '3'],
      { stdio: ['ignore', 'ignore', 'ignore', fd], env: { PATH: process.env.PATH || '/usr/bin:/bin', LC_ALL: 'C' }, timeout: 2000 });
    if (lock.error || lock.status !== 0) return { action: 'kept', reason: lock.status === 73 ? 'transition-busy' : 'transition-unavailable' };
    return fn();
  } finally { fs.closeSync(fd); }
}

function readRecord(file) {
  const before = lstat(file);
  if (!before) return { missing: true };
  if (!before.isFile() || before.uid !== process.getuid() || before.nlink !== 1 || (before.mode & 0o002) || before.size > MAX_RECORD) return { unsafe: true };
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const opened = fs.fstatSync(fd);
    if (!sameInode(before, opened) || opened.nlink !== 1) return { unsafe: true };
    const text = fs.readFileSync(fd, 'utf8');
    let pid; try { pid = JSON.parse(text)?.pid; } catch { return { invalid: true }; }
    if (!Number.isInteger(pid) || pid < 1) return { invalid: true };
    return { stat: opened, text, pid };
  } finally { fs.closeSync(fd); }
}

// Older boot quarantines beyond the newest KEEP_QUARANTINES are removed: only this module's own names, only
// this user's regular files with one link. The plugin's own .paseo.pid.stale-<uuid> evidence is never touched.
function prune(home) {
  const own = fs.readdirSync(home).filter(name => name.startsWith(QUARANTINE_PREFIX)).sort();
  for (const name of own.slice(0, Math.max(0, own.length - KEEP_QUARANTINES))) {
    const file = path.join(home, name), stat = lstat(file);
    if (stat?.isFile() && stat.uid === process.getuid() && stat.nlink === 1) fs.unlinkSync(file);
  }
}

export function clearBootPid({ home = paseoHome(), processes = paseoProcesses, now = () => new Date() } = {}) {
  const file = path.join(home, 'paseo.pid');
  if (!noLinks(file)) return { action: 'kept', reason: 'unsafe-path' };
  const dir = lstat(home);
  if (!dir) return { action: 'none', reason: 'no-home' };
  if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o777) !== 0o700) return { action: 'kept', reason: 'unsafe-home' };
  if (!lstat(file)) return { action: 'none', reason: 'no-pid-file' };
  return withGuard(home, () => {
    const record = readRecord(file);
    if (record.missing) return { action: 'none', reason: 'no-pid-file' };
    if (record.unsafe) return { action: 'kept', reason: 'unsafe-pid-file' };
    if (record.invalid) return { action: 'kept', reason: 'not-a-pid-record' };
    const running = processes(home);
    if (running === null) return { action: 'kept', reason: 'process-uninspectable' };
    if (running.length) return { action: 'kept', reason: 'paseo-running' };
    const again = readRecord(file);
    if (!sameInode(again.stat, record.stat) || again.text !== record.text) return { action: 'kept', reason: 'pid-file-changed' };
    const stamp = now().toISOString().replace(/[-:.]/g, '');
    const quarantine = path.join(home, `${QUARANTINE_PREFIX}${stamp}-${randomUUID()}`);
    fs.renameSync(file, quarantine);
    try { prune(home); } catch { /* evidence files only; the boot goes on */ }
    return { action: 'quarantined', pid: record.pid, quarantine: path.basename(quarantine) };
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try {
    const result = clearBootPid();
    if (result.action === 'quarantined') console.log(`[pi-paseo] moved aside the PID file the previous container left (pid ${result.pid}) to ${result.quarantine}`);
    else if (result.action === 'kept') console.log(`[pi-paseo] left the Paseo PID file in place (${result.reason})`);
  } catch (error) {
    // Never stop the boot: without this step Agent Connect behaves as it did before.
    console.log(`[pi-paseo] boot PID check skipped (${error?.code || 'error'})`);
  }
}
