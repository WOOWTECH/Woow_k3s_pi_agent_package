// The image's /usr/local/bin/pi-omnigent: the Podman package's allow-list wrapper with k3s wording.
// It reaches the plugin CLI only for reviewed commands and refuses the plugin's own Pi Web 0.10 setup.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('pi-omnigent reaches the plugin CLI only for reviewed commands and refuses its Pi Web 0.10 setup', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-omnigent-wrapper-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cli = path.join(dir, 'cli.mjs'), ran = path.join(dir, 'ran');
  fs.writeFileSync(cli, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(ran)}, ''); console.log(JSON.stringify(process.argv.slice(2)));\n`);
  const source = read('rootfs/usr/local/bin/pi-omnigent');
  assert.match(source, /^#!\/bin\/sh\n/);
  assert.equal(source.split('/opt/woow/pi-omnigent-plugin/bin/cli.mjs').length, 2, 'one plugin CLI path');
  const wrapper = path.join(dir, 'pi-omnigent');
  fs.writeFileSync(wrapper, source.replace('/opt/woow/pi-omnigent-plugin/bin/cli.mjs', cli), { mode: 0o755 });
  const env = { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` };
  const run = args => { fs.rmSync(ran, { force: true }); return spawnSync(wrapper, args, { env, encoding: 'utf8' }); };
  const defaulted = run([]);
  assert.equal(defaulted.status, 0, defaulted.stderr); assert.deepEqual(JSON.parse(defaulted.stdout), []);
  for (const args of [['status'], ['verify', '--engine', 'pi', '--model', 'model with spaces'], ['cleanup-ui', '--dry-run'], ['boot'], ['disconnect'],
    ['catalog'], ['acceptance'], ['initialize'], ['repair'], ['install-dependencies'], ['enable'], ['disable'], ['uninstall-host']]) {
    const result = run(args);
    assert.equal(result.status, 0, result.stderr); assert.deepEqual(JSON.parse(result.stdout), args);
  }
  for (const [command, reason] of [['install-ui', /Pi Web 0\.10/], ['activate', /launcher/], ['install-host', /launcher/],
    ['launch-web', /second Pi Web/], ['onboarding', /not available/], ['--help', /not available/], ['', /not available/]]) {
    const result = run([command, '--prebuilt-root', '/tmp']);
    assert.equal(result.status, 2, command); assert.equal(fs.existsSync(ran), false, `${command} must not reach the plugin CLI`);
    assert.match(result.stderr, reason); assert.match(result.stderr, /not available in this k3s\/PaaS image/);
    assert.match(result.stderr, /status, catalog, verify/);
    assert.equal(result.stdout, '');
  }
});

test('the allow-list is the Podman package\'s, word for word', () => {
  const allow = source => source.match(/^ {2}(status\|[^)]+)\)$/m)?.[1];
  const k3s = allow(read('rootfs/usr/local/bin/pi-omnigent'));
  assert.equal(k3s, 'status|catalog|verify|acceptance|initialize|repair|disconnect|install-dependencies|enable|disable|boot|cleanup-ui|uninstall-host');
});

test('the image installs the wrapper, not a link to the plugin CLI', () => {
  const dockerfile = read('Dockerfile');
  assert.doesNotMatch(dockerfile, /ln -s \/opt\/woow\/pi-omnigent-plugin\/bin\/cli\.mjs/, 'the plugin CLI is reached only through the wrapper');
  assert.match(dockerfile, /chmod \+x[^&]*\/usr\/local\/bin\/pi-omnigent \\/);
  assert.match(dockerfile, /sh -n \/usr\/local\/bin\/pi-omnigent \\/);
  // pi-paseo stays a link to its plugin CLI, as on Podman.
  assert.match(dockerfile, /ln -s \/opt\/woow\/pi-paseo-plugin\/bin\/cli\.mjs \/usr\/local\/bin\/pi-paseo/);
});
