// Run in the actual image (scripts/accept-image.sh: amd64, --network none, as
// root like the root chart). Synthetic data only: no model, provider, Omnigent
// server or pairing is contacted. The k3s counterpart of the Podman image's
// tests/connect-image-smoke.mjs and tests/preview-image-probe.mjs, through the
// real pi-web-start.sh and the settings gateway on 30141 (Pi Web on 30143):
//   1. the k3s default: no password, AI 帳號 off;
//   2. a synthetic PI_WEB_PASSWORD and AI 帳號 on, with the preview-ID probe;
//   3. every package disabled in settings.json, then a restart: the disables
//      stay, and the preview IDs rotate again.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const GATEWAY = 30141, NEXT = 30143;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'k3s-gateway-'));
// pi-agent-env.sh derives PI_CODING_AGENT_DIR and HOME from PI_AGENT_DATA_DIR.
const home = path.join(dir, 'home');
const versionOf = root => JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const paseoVersion = versionOf('/opt/woow/pi-paseo-plugin'), omnigentVersion = versionOf('/opt/woow/pi-omnigent-plugin');
const password = 'offline-synthetic-password';
const next = '/usr/local/lib/node_modules/@agegr/pi-web/.next';
const keys = ['previewModeId', 'previewModeSigningKey', 'previewModeEncryptionKey'];
const built = JSON.parse(fs.readFileSync(`${next}/prerender-manifest.image.json`, 'utf8')).preview;
// Next >= 16.4 compares x-prerender-revalidate against server/preview-props.json.
const builtProps = JSON.parse(fs.readFileSync(`${next}/server/preview-props.image.json`, 'utf8'));

// A configured synthetic provider proves startup, Settings and restart never
// call a model. The counter is local; nothing leaves the container.
let providerCalls = 0;
const provider = http.createServer((req, res) => { providerCalls++; req.resume(); res.writeHead(500); res.end('Model calls forbidden in smoke'); });
provider.listen(0, '127.0.0.1'); await once(provider, 'listening');
fs.writeFileSync(path.join(dir, 'models.json'), JSON.stringify({ providers: { offline: {
  baseUrl: `http://127.0.0.1:${provider.address().port}/v1`, apiKey: 'synthetic-offline-key', api: 'openai-completions',
  models: [{ id: 'offline-model', name: 'Offline fixture', contextWindow: 8192, maxTokens: 256, reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
} } }), { mode: 0o600 });

function environment(extra = {}) {
  const env = { ...process.env, PI_AGENT_DATA_DIR: dir, PI_WEB_PORT: String(GATEWAY), VIDEO_PIPELINE_ENABLED: 'false', ...extra };
  // The chart defaults: Pi Web behind the gateway on its default internal port, no timezone write.
  for (const name of ['PI_WEB_PASSWORD', 'PI_AI_ACCOUNTS_ENABLED', 'PI_WEB_UPSTREAM_PORT', 'PI_WEB_HOSTNAME', 'TZ']) {
    if (!(name in extra)) delete env[name];
  }
  return env;
}
function call(port, route, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: route, method, headers }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString() }));
    });
    req.setTimeout(60000, () => req.destroy(new Error('request timeout')));
    req.on('error', reject);
    req.end(body);
  });
}
let auth = {};
const gateway = (route, options = {}) => call(GATEWAY, route, { ...options, headers: { ...auth, ...options.headers } });

let child = null, logs = '';
async function start(env) {
  child = spawn('/usr/local/bin/pi-web-start.sh', [], { detached: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { logs = (logs + chunk).slice(-200000); });
  for (let i = 0; i < 120; i++) {
    try { if ((await gateway('/api/home')).status === 200) return; } catch {}
    if (child.exitCode !== null) break;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error('the real k3s entrypoint did not serve /api/home through the settings gateway');
}
async function stop() {
  const exited = once(child, 'exit'); child.kill('SIGTERM');
  const result = await Promise.race([exited, new Promise(resolve => setTimeout(() => resolve(null), 9000))]);
  assert.ok(result, 'the launcher exits within the container stop budget');
  assert.equal(result[0], 0, 'clean supervised shutdown');
  try { process.kill(-child.pid, 'SIGKILL'); } catch {}
  child.stdout.destroy(); child.stderr.destroy(); child = null;
}
async function settings(name) {
  const page = await gateway(name === 'paseo' ? '/paseo/setup' : '/omnigent'); assert.equal(page.status, 200);
  const token = page.text.match(new RegExp(`name="${name}-token" content="([a-f0-9]{64})"`))?.[1]; assert.ok(token, `${name} page token`);
  const headers = { [`x-${name}-token`]: token };
  const response = await gateway(`/api/${name}`, { headers }); assert.equal(response.status, 200);
  assert.equal((await gateway(`/api/${name}`)).status, 403, 'token required');
  assert.equal((await gateway(`/api/${name}`, { headers: { ...headers, origin: 'https://untrusted.invalid' } })).status, 403);
  return { state: JSON.parse(response.text), headers };
}
// Same checks as the Podman preview probe; the published npm package is not
// compared because this image builds Pi Web from source (no npm .next tree).
function preview(previous) {
  const uid = process.getuid();
  for (const file of [next, `${next}/prerender-manifest.image.json`, `${next}/server`, `${next}/server/preview-props.image.json`]) {
    const stat = fs.statSync(file);
    assert.equal(stat.uid, 0, 'image build artifact stays image-owned');
    assert.equal(stat.mode & 0o022, 0, 'image build artifact is not group/world writable');
  }
  const directory = fs.statSync('/tmp/pi-web-preview');
  assert.equal(directory.uid, uid); assert.equal(directory.mode & 0o777, 0o700);
  for (const name of ['prerender-manifest.json', 'server/preview-props.json']) {
    const stat = fs.statSync(`${next}/${name}`);
    assert.equal(stat.uid, uid); assert.equal(stat.mode & 0o777, 0o600);
    assert.equal(fs.realpathSync(`${next}/${name}`), `/tmp/pi-web-preview/${path.basename(name)}`, 'Next reads the private runtime copy');
  }
  const live = JSON.parse(fs.readFileSync(`${next}/prerender-manifest.json`, 'utf8')).preview;
  const liveProps = JSON.parse(fs.readFileSync(`${next}/server/preview-props.json`, 'utf8'));
  for (const key of keys) {
    assert.ok(typeof live[key] === 'string' && live[key].length === (key === 'previewModeId' ? 32 : 64), `${key} shape`);
    // Booleans only: a failing equal/notEqual would print the live preview secrets into the CI log.
    assert.ok(live[key] !== built[key], `${key} differs from the image build`);
    assert.ok(liveProps[key] !== builtProps[key], `${key} (preview-props) differs from the image build`);
    assert.ok(liveProps[key] === live[key], `${key} is identical in both files Next may read`);
    if (previous) assert.ok(live[key] !== previous[key], `${key} rotates across restart`);
  }
  return live;
}
async function previewBoundary(live, previous) {
  const status = async (port, id, host) => (await call(port, '/api/home', { headers: { 'x-prerender-revalidate': id, ...(host ? { host } : {}) } })).status;
  // Positive control: the current ID really reaches Next's revalidation path.
  assert.equal(await status(NEXT, live.previewModeId), 200, 'current ID exercises the middleware bypass path');
  for (const old of [built, builtProps, ...(previous ? [previous] : [])]) {
    assert.equal(await status(NEXT, old.previewModeId), 401, 'stale ID cannot bypass Next authentication');
    assert.equal(await status(NEXT, old.previewModeId, 'untrusted.invalid'), 403, 'stale ID cannot bypass Next host validation');
    assert.equal(await status(GATEWAY, old.previewModeId), 401, 'stale ID cannot bypass gateway authentication');
    assert.equal(await status(GATEWAY, old.previewModeId, 'untrusted.invalid'), 403, 'stale ID cannot bypass gateway host validation');
  }
}

try {
  // 1. The k3s default.
  await start(environment());
  const { state: agentConnect, headers: paseoHeaders } = await settings('paseo');
  assert.deepEqual([agentConnect.installed, agentConnect.enabled, agentConnect.version], [true, true, paseoVersion]);
  const { state: omnigent } = await settings('omnigent');
  assert.deepEqual([omnigent.installed, omnigent.active, omnigent.version, omnigent.loginConfirmed, omnigent.server],
    [true, true, omnigentVersion, false, null]);
  assert.equal((await gateway('/api/home', { headers: { host: 'untrusted.invalid' } })).status, 403, 'loopback/raw-IP Host only');
  const disabledPage = await gateway('/ai-accounts');
  assert.equal(disabledPage.status, 200);
  assert.match(disabledPage.text, /這個環境沒有開啟/); assert.doesNotMatch(disabledPage.text, /<script|ai-accounts-token/);
  const disabledApi = await gateway('/api/ai-accounts');
  assert.equal(disabledApi.status, 404); assert.deepEqual(JSON.parse(disabledApi.text), { error: { code: 'AI_ACCOUNTS_DISABLED' } });
  for (const retired of ['/paseo-web', '/paseo/launcher.js', '/omnigent/launcher.js', '/omnigent/onboarding', '/api/omnigent/onboarding', '/api/plugin-paseo']) {
    assert.equal((await gateway(retired)).status, 404, `${retired} is not served`);
  }
  // The Pi Web SDK really loads both image plugins from what the k3s seeds wrote.
  const env = { ...process.env, HOME: home, PI_CODING_AGENT_DIR: dir, PI_AGENT_DATA_DIR: dir };
  const { loadPlugin } = await import('/usr/local/lib/pi-omnigent-ha/lifecycle.mjs');
  const plugin = await loadPlugin({ env });
  assert.equal(plugin?.root, '/opt/woow/pi-omnigent-plugin');
  const sdk = await plugin.web.loadPiSdk({ env });
  const loader = new sdk.DefaultResourceLoader({ cwd: home, agentDir: dir, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true });
  await loader.reload(); const loaded = loader.getExtensions(); assert.deepEqual(loaded.errors, []);
  for (const name of ['pi-paseo-plugin', 'pi-omnigent-plugin']) assert.ok(loaded.extensions.some(extension => extension.path.includes(name)), `${name} really loaded by the Pi Web SDK`);
  const stopped = await gateway('/api/paseo', { method: 'POST', headers: { ...paseoHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'stop' }) });
  assert.equal(stopped.status, 200);
  await stop();

  // 2. A synthetic password and AI 帳號 on (only in this disposable container).
  const protectedEnv = environment({ PI_WEB_PASSWORD: password, PI_AI_ACCOUNTS_ENABLED: 'true' });
  auth = { authorization: `Basic ${Buffer.from(`pi:${password}`).toString('base64')}` };
  await start(protectedEnv);
  for (const route of ['/api/home', '/omnigent', '/paseo/setup', '/ai-accounts', '/api/ai-accounts']) {
    assert.equal((await call(GATEWAY, route)).status, 401, `the password also protects ${route}`);
  }
  const aiPage = await gateway('/ai-accounts'); assert.equal(aiPage.status, 200);
  const aiToken = aiPage.text.match(/name="ai-accounts-token" content="([a-f0-9]{64})"/)?.[1]; assert.ok(aiToken);
  const aiHeaders = { 'x-ai-accounts-token': aiToken };
  const aiStatus = await gateway('/api/ai-accounts', { headers: aiHeaders }); assert.equal(aiStatus.status, 200);
  const aiView = JSON.parse(aiStatus.text);
  // Both image CLIs are found, nothing is signed in, and reading the page saves nothing.
  assert.deepEqual(aiView.providers.map(item => [item.key, item.available, item.active, item.accounts.length]), [['claude', true, null, 0], ['codex', true, null, 0]]);
  assert.equal(aiView.login, null);
  assert.equal((await gateway('/api/ai-accounts')).status, 403, 'token required');
  assert.equal((await gateway('/api/ai-accounts', { headers: { ...aiHeaders, origin: 'https://untrusted.invalid' } })).status, 403);
  assert.equal(fs.existsSync(path.join(dir, 'ai-accounts')), false, 'reading the page saves nothing');
  const first = preview();
  await previewBoundary(first);
  await stop();

  // 3. Explicit package disables persist; the restart rotates the preview IDs again.
  const settingsFile = path.join(dir, 'settings.json');
  const config = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  config.packages = config.packages.map(entry => ({ source: typeof entry === 'string' ? entry : entry.source, extensions: [] }));
  fs.writeFileSync(settingsFile, JSON.stringify(config), { mode: 0o600 });
  const configBytes = fs.readFileSync(settingsFile);
  await start(protectedEnv);
  assert.equal((await settings('paseo')).state.phase, 'disabled');
  assert.equal((await settings('omnigent')).state.phase, 'disabled');
  assert.deepEqual(fs.readFileSync(settingsFile), configBytes, 'restart preserves tenant disables');
  await previewBoundary(preview(first), first);
  // The plugin's own rule for its state directory (pi-omnigent-plugin src/common.mjs): PI_OMNIGENT_STATE_DIR,
  // else <agent dir>/omnigent-plugin, and pi-agent-env.sh makes the agent dir PI_AGENT_DATA_DIR.
  const stateDir = process.env.PI_OMNIGENT_STATE_DIR || path.join(dir, 'omnigent-plugin');
  assert.equal(fs.existsSync(path.join(stateDir, 'onboarding.json')), false, 'no Omnigent onboarding was started');
  const sessions = fs.existsSync(path.join(dir, 'sessions')) ? fs.readdirSync(path.join(dir, 'sessions'), { recursive: true }).filter(file => String(file).endsWith('.jsonl')) : [];
  assert.deepEqual(sessions, [], 'startup, Settings and restart never create a conversation');
  await stop();
  assert.doesNotMatch(logs, /SyntaxError|ERR_MODULE_NOT_FOUND|does not provide an export|settings socket unavailable|settings unavailable|initialization needs attention|setup needs attention|Settings listener unavailable|Pi Web failed to start|internal port is invalid|shutdown needs attention/);
  assert.equal(providerCalls, 0, 'the configured synthetic provider receives no requests');
} catch (error) {
  // Plugin output can carry links or tokens: only a redacted tail is printed.
  console.error(logs.split('\n').slice(-60).map(line => line.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>')
    .replace(/[A-Za-z0-9_+/=-]{32,}/g, '<redacted>')).join('\n'));
  throw error;
} finally {
  provider.close(); provider.closeAllConnections();
  if (child?.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} child.stdout.destroy(); child.stderr.destroy(); }
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log('PASS actual offline k3s entrypoint: settings gateway default and password modes, AI 帳號 off/on, paired SDK extensions, token/origin/Host guards, preview-ID rotation, clean stops, disables kept; model/provider calls=0.');
// Loaded extensions may keep watchers open; the checks are done.
process.exit(0);
