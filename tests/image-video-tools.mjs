// Run in the actual image: at build time (Dockerfile, package checks only) and
// in scripts/accept-image.sh (package checks plus --start). Offline; nothing is
// downloaded and no provider is contacted.
//
//   PI_VIDEO_TOOLS_BUILT=<0|1> node image-video-tools.mjs [full|slim] [--start]
//
// VIDEO_TOOLS=1 (full, the default k3s image): ffmpeg, the colour-emoji font,
// the Chromium shared-library set and rclone are installed.
// VIDEO_TOOLS=0 (slim, the PaaS base): none of them is installed or on PATH.
// Both: python3/venv/pip, fonts-noto-cjk + fontconfig with a zh-TW face, and the
// base tools (tini, tmux, git, jq) stay.
// --start runs the real pi-web-start.sh with VIDEO_PIPELINE_ENABLED=true on a
// slim image (or false on a full one) and stops it as soon as it has decided
// about the video bootstrap: a slim image must log "skipped" and never start
// video-tools-init.sh (no venv, no sentinel, no [video-tools] output).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const built = process.env.PI_VIDEO_TOOLS_BUILT;
assert.ok(built === '0' || built === '1', `PI_VIDEO_TOOLS_BUILT must be 0 or 1, got ${JSON.stringify(built)}`);
const variant = built === '1' ? 'full' : 'slim';
const wanted = args.find(arg => arg === 'full' || arg === 'slim');
if (wanted) assert.equal(variant, wanted, `image variant is ${variant}, the candidate says ${wanted}`);

const installed = pkg => spawnSync('dpkg-query', ['-W', '-f=${db:Status-Status}', pkg], { encoding: 'utf8' }).stdout === 'installed';
const onPath = bin => spawnSync('bash', ['-c', 'command -v "$1"', 'bash', bin], { encoding: 'utf8' }).status === 0;

const always = ['python3', 'python3-venv', 'python3-pip', 'fonts-noto-cjk', 'fontconfig', 'tini', 'tmux', 'git', 'jq'];
for (const pkg of always) assert.ok(installed(pkg), `${pkg} must be installed in every variant`);
for (const bin of ['python3', 'tini', 'tmux', 'git', 'jq', 'fc-list', 'node', 'pi', 'claude', 'codex', 'pi-web']) {
  assert.ok(onPath(bin), `${bin} must be on PATH in every variant`);
}
assert.equal(spawnSync('python3', ['-m', 'venv', '--help'], { encoding: 'utf8' }).status, 0, 'python3 -m venv must work');
const cjk = spawnSync('fc-list', [':lang=zh-tw', 'family'], { encoding: 'utf8' }).stdout.trim();
assert.ok(cjk.length > 0, 'fontconfig must list a zh-TW font (office/PDF tools need CJK glyphs)');

const videoPackages = ['ffmpeg', 'fonts-noto-color-emoji', 'libnss3', 'libatk-bridge2.0-0', 'libcups2', 'libxcomposite1',
  'libxdamage1', 'libxrandr2', 'libgbm1', 'libasound2', 'rclone'];
const videoBinaries = ['ffmpeg', 'ffprobe', 'rclone'];
if (variant === 'full') {
  for (const pkg of videoPackages) assert.ok(installed(pkg), `${pkg} must be installed in the full image`);
  for (const bin of videoBinaries) assert.ok(onPath(bin), `${bin} must be on PATH in the full image`);
} else {
  const leftovers = videoPackages.filter(installed);
  assert.deepEqual(leftovers, [], `video packages installed in the slim image: ${leftovers.join(', ')}`);
  const binaries = videoBinaries.filter(onPath);
  assert.deepEqual(binaries, [], `video binaries on PATH in the slim image: ${binaries.join(', ')}`);
}

let start = null;
if (args.includes('--start')) start = await startDecision();
console.log(JSON.stringify({ check: 'video-tools', variant, cjkFonts: cjk.split('\n').length, start }));
console.log(`[build] video tools: ${variant} image checks passed`);

async function startDecision() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'k3s-video-tools-'));
  const enabled = variant === 'slim' ? 'true' : 'false';
  const env = { ...process.env, PI_AGENT_DATA_DIR: dir, PI_WEB_PORT: '30151', VIDEO_PIPELINE_ENABLED: enabled };
  for (const name of ['PI_WEB_PASSWORD', 'PI_AI_ACCOUNTS_ENABLED', 'PI_WEB_UPSTREAM_PORT', 'PI_WEB_HOSTNAME', 'TZ', 'RESET_VIDEO_TOOLS']) delete env[name];
  const child = spawn('/usr/local/bin/pi-web-start.sh', [], { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  const decision = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no video decision within 120 s:\n${output.slice(-4000)}`)), 120000);
    const read = chunk => {
      output += chunk;
      const match = output.match(/video pipeline (skipped|enabled|disabled)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    };
    child.stdout.setEncoding('utf8').on('data', read);
    child.stderr.setEncoding('utf8').on('data', read);
    child.on('exit', code => { clearTimeout(timer); reject(new Error(`pi-web-start.sh exited (${code}) before deciding:\n${output.slice(-4000)}`)); });
  });
  // Give a wrongly started background bootstrap time to log before stopping:
  // video-tools-init.sh prints its first [video-tools] line at once.
  await new Promise(resolve => setTimeout(resolve, 1500));
  child.removeAllListeners('exit');
  const exited = new Promise(resolve => child.once('exit', resolve));
  try { process.kill(-child.pid, 'SIGTERM'); } catch {}
  await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 2000))]);
  try { process.kill(-child.pid, 'SIGKILL'); } catch {}
  const venv = fs.existsSync(path.join(dir, 'venv'));
  const sentinel = fs.existsSync(path.join(dir, '.video-tools-installed'));
  const bootstrap = output.includes('[video-tools]');
  if (variant === 'slim') {
    assert.equal(decision, 'skipped', `slim image with VIDEO_PIPELINE_ENABLED=true must skip the bootstrap:\n${output.slice(-4000)}`);
    assert.ok(!venv && !sentinel && !bootstrap, 'slim image must never start video-tools-init.sh');
  } else {
    assert.equal(decision, 'disabled', `full image with VIDEO_PIPELINE_ENABLED=false must report disabled:\n${output.slice(-4000)}`);
    assert.ok(!bootstrap, 'VIDEO_PIPELINE_ENABLED=false must not start video-tools-init.sh');
  }
  // Best effort: the start script may already have started Agent Connect, whose
  // daemon runs in its own session and can still be writing its state here.
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch {}
  return { videoPipelineEnabled: enabled, decision, venv, sentinel, bootstrap };
}
