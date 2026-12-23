"""Source-only checks of candidate-packages/: manifest, archive digests, Dockerfile pins and the Agent Connect pairing.

No Docker, network or package install. The committed archives are only read; node imports the plugin's own
runtime-layout module so the manifest's runtime revision is the one the archive computes."""
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
PACKAGES = ROOT / 'candidate-packages'
MANIFEST = json.loads((PACKAGES / 'manifest.json').read_text())
DOCKERFILE = (ROOT / 'Dockerfile').read_text()
SEMVER = re.compile(
    r'^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)'
    r'(?:-((?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)'
    r'(?:\.(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*))?'
    r'(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$'
)


def entry(name):
    found = [item for item in MANIFEST['packages'] if item['name'] == name]
    assert len(found) == 1, name
    return found[0]


OMNIGENT = entry('@woowtech/pi-omnigent-plugin')
AGENT_CONNECT = entry('@woowtech/pi-paseo')
SHARED = entry('@woowtech/pi-agent-shared-runtime')


def archive_member(package, name):
    with tarfile.open(PACKAGES / package['file']) as tar:
        return tar.extractfile('package/' + name).read()


def archive_json(package, name):
    return json.loads(archive_member(package, name))


def sha256(raw):
    return hashlib.sha256(raw).hexdigest()


def is_semver_prerelease(version):
    match = SEMVER.fullmatch(version)
    if match is None:
        raise ValueError(f'not a SemVer 2.0.0 version: {version!r}')
    return match.group(4) is not None


def dockerfile_arg(name):
    values = set(re.findall(rf'^ARG {name}=(\S+)$', DOCKERFILE, re.M))
    assert len(values) == 1, (name, values)
    return values.pop()


class CandidateArchiveTests(unittest.TestCase):
    def test_active_release_archives_match_the_exact_peer_pair(self):
        self.assertEqual(AGENT_CONNECT['version'], '0.1.29')
        self.assertEqual(AGENT_CONNECT['sha256'], '49ac82a60d8ef0bcd71acb1ca822bcec83e80ac7a34f13e37ae1f0582715adb7')
        self.assertEqual(AGENT_CONNECT['sourceCommit'], 'd6952702252477412e26e3ab7f3ee6bd8d892b7f')
        self.assertEqual(AGENT_CONNECT['releaseURL'], 'https://github.com/WOOWTECH/pi-paseo-plugin/releases/download/v0.1.29/woowtech-pi-paseo-0.1.29.tgz')
        self.assertIs(AGENT_CONNECT['published'], True)
        self.assertEqual(AGENT_CONNECT['adapterSha256'], '22d3a604d0c3ddc9305afe07f9f68524bec906fddb16636c08ac2783b4442a6c')
        self.assertEqual(OMNIGENT['version'], '0.3.44')
        self.assertEqual(OMNIGENT['sourceCommit'], '22fd01dd5ba51f884ed5ed6b56374444231432ab')
        self.assertEqual(OMNIGENT['sha256'], 'bcad5ea3d032240f943c1b55266c3e0c110785efe61b1ac11757f5e442bb7091')
        self.assertEqual(OMNIGENT['releaseURL'], 'https://github.com/WOOWTECH/pi-omnigent-plugin/releases/download/v0.3.44/woowtech-pi-omnigent-plugin-0.3.44.tgz')
        self.assertIs(OMNIGENT['published'], True)
        self.assertEqual(OMNIGENT['combinedPatchSha256'], '5762db121641d8c686003d57c45a0b31264022d9357f1bcbcf35e0246e7356b6')

    def test_semver_prerelease_detection_covers_identifiers_and_build_metadata(self):
        for version in ('1.2.3-rc.3', '1.2.3-rc', '1.2.3-beta.1', '1.2.3-alpha.beta', '1.2.3-0'):
            with self.subTest(version=version):
                self.assertTrue(is_semver_prerelease(version))
        for version in ('1.2.3', '1.2.3+build.7'):
            with self.subTest(version=version):
                self.assertFalse(is_semver_prerelease(version))
        for version in ('1.2', '01.2.3', '1.2.3-01', '1.2.3-', '1.2.3+'):
            with self.subTest(version=version):
                with self.assertRaises(ValueError):
                    is_semver_prerelease(version)

    def test_every_manifest_archive_is_the_exact_named_package(self):
        for package in MANIFEST['packages']:
            with self.subTest(package=package['name']):
                self.assertEqual(package['file'], package['name'].removeprefix('@').replace('/', '-') + '-' + package['version'] + '.tgz')
                self.assertEqual(sha256((PACKAGES / package['file']).read_bytes()), package['sha256'])
                self.assertRegex(package['sha256'], r'^[0-9a-f]{64}$')
                self.assertRegex(package['sourceCommit'], r'^[0-9a-f]{40}$')
                self.assertIsInstance(package['published'], bool)
                self.assertIs(package['published'], 'releaseURL' in package)
                if package['published']:
                    self.assertTrue(package['releaseURL'].startswith('https://github.com/WOOWTECH/'))
                else:
                    self.assertNotIn('releaseURL', package)
                if is_semver_prerelease(package['version']):
                    self.assertFalse(package['published'], 'prereleases must not claim publication')
                identity = archive_json(package, 'package.json')
                self.assertEqual((identity['name'], identity['version']), (package['name'], package['version']))
                with tarfile.open(PACKAGES / package['file']) as tar:
                    for member in tar:
                        parts = Path(member.name).parts
                        self.assertTrue(parts[0] == 'package' and '..' not in parts and not member.name.startswith('/'), member.name)
                        self.assertTrue(member.isfile() or member.isdir(), member.name)

    def test_archives_beside_the_manifest_are_known_packages(self):
        listed = {package['file'] for package in MANIFEST['packages']}
        self.assertEqual({path.name for path in PACKAGES.glob('*.tgz')}, listed)

    def test_the_dockerfile_installs_exactly_the_manifest_archives(self):
        self.assertEqual((dockerfile_arg('PI_OMNIGENT_VERSION'), dockerfile_arg('PI_OMNIGENT_SHA256')), (OMNIGENT['version'], OMNIGENT['sha256']))
        self.assertEqual((dockerfile_arg('PI_PASEO_VERSION'), dockerfile_arg('PI_PASEO_SHA256')), (AGENT_CONNECT['version'], AGENT_CONNECT['sha256']))
        self.assertEqual((dockerfile_arg('PI_SHARED_RUNTIME_REF'), dockerfile_arg('PI_SHARED_RUNTIME_CANDIDATE_SHA256')),
                         (SHARED['sourceCommit'], SHARED['sha256']))
        # The archive file name follows the ARG, so the digest and version above decide which file is copied.
        for package, arg in ((OMNIGENT, 'PI_OMNIGENT_VERSION'), (AGENT_CONNECT, 'PI_PASEO_VERSION')):
            stem = package['file'].removesuffix(package['version'] + '.tgz')
            self.assertIn(f'COPY candidate-packages/{stem}${{{arg}}}.tgz ', DOCKERFILE)
        self.assertIn('COPY candidate-packages/' + SHARED['file'] + ' ', DOCKERFILE)

    def test_maintenance_gate_pins_track_the_omnigent_manifest_entry(self):
        pins = json.loads((ROOT / 'tests/maintenance-gate-pins.json').read_text())
        self.assertEqual((pins['pluginVersion'], pins['pluginArchiveSha256']), (OMNIGENT['version'], OMNIGENT['sha256']))


class AgentConnectPairingTests(unittest.TestCase):
    def test_image_brand_hashes_match_the_frozen_plugin(self):
        patch = archive_member(AGENT_CONNECT, 'src/brand-identity-patch.mjs').decode()
        server = re.search(r"export const PATCHED_BRAND_SERVER_SHA256 = '([0-9a-f]{64})';", patch).group(1)
        helper = archive_member(AGENT_CONNECT, 'src/brand-identity.mjs')
        image_test = (ROOT / 'tests/image-paseo.mjs').read_text()
        pinned = dict(re.findall(r"(server|helper|patchId): '([0-9a-f]{64})'", image_test))
        self.assertEqual(pinned, {'server': server, 'helper': sha256(helper), 'patchId': sha256(helper + server.encode())})

    def test_image_selects_the_prebuilt_runtime_without_a_second_ownership_layer(self):
        self.assertIn('PI_PASEO_RUNTIME_DIR=/opt/woow/pi-paseo-runtime', DOCKERFILE)
        for name in ('pi-web-start.sh', 'pi-agent-env.sh'):
            self.assertNotRegex((ROOT / 'rootfs/usr/local/bin' / name).read_text(), r'PI_PASEO_RUNTIME_DIR=')
        self.assertIn('COPY --from=piweb-builder --chown=1000:1000 /opt/woow/pi-paseo-runtime /opt/woow/pi-paseo-runtime', DOCKERFILE)
        self.assertNotIn('chown -R 1000:1000 /opt/woow/pi-paseo-runtime', DOCKERFILE)
        self.assertIn('chmod -R a+rX /opt/woow/pi-paseo-runtime', DOCKERFILE.split('# Stage 2')[0])

    def test_combined_adapter_pins_exactly_this_agent_connect_and_this_pi_web(self):
        # The two plugin archives still describe themselves as one pair for the plugin's own Pi Web 0.10 setup.
        meta = archive_json(OMNIGENT, 'integrations/pi-web/combined.adapter-meta.json')
        self.assertEqual(OMNIGENT['sourceCommit'], '22fd01dd5ba51f884ed5ed6b56374444231432ab')
        self.assertEqual(AGENT_CONNECT['sourceCommit'], 'd6952702252477412e26e3ab7f3ee6bd8d892b7f')
        self.assertEqual(OMNIGENT['version'], '0.3.44')
        self.assertEqual(AGENT_CONNECT['version'], '0.1.29')
        self.assertEqual((meta['paseo']['packageName'], meta['paseo']['packageVersion']), (AGENT_CONNECT['name'], AGENT_CONNECT['version']))
        self.assertEqual(meta['paseo']['adapterPatchSha256'], sha256(archive_member(AGENT_CONNECT, 'host/adapter.patch')))
        self.assertEqual((meta['omnigent']['packageName'], meta['omnigent']['packageVersion']), (OMNIGENT['name'], OMNIGENT['version']))
        self.assertEqual(meta['omnigent']['adapterPatchSha256'], sha256(archive_member(OMNIGENT, 'integrations/pi-web/adapter.patch')))
        combined = sha256(archive_member(OMNIGENT, 'integrations/pi-web/combined.adapter.patch'))
        self.assertEqual(meta['patchSha256'], combined)
        self.assertEqual(OMNIGENT['combinedPatchSha256'], combined)
        self.assertEqual((meta['baseCommit'], meta['piWebVersion']), (OMNIGENT['piWebBaseCommit'], OMNIGENT['piWebVersion']))
        # The image no longer builds that 0.10 adapter copy: Pi Web is the 0.12.0 source build below.
        for retired in ('combined.adapter.patch', 'PI_OMNIGENT_UI_SHA256', 'PI_WEB_REF'):
            self.assertNotIn(retired, DOCKERFILE)

    def test_pi_web_is_the_pinned_0_12_0_source_build(self):
        pins = json.loads((ROOT / 'patches/pi-web-source/build-pins.json').read_text())
        patch = (ROOT / pins['patch']).read_bytes()
        self.assertEqual((pins['package'], pins['version'], pins['sourceRef']), ('@agegr/pi-web', '0.12.0', 'v0.12.0'))
        self.assertEqual(dockerfile_arg('PI_WEB_VERSION'), pins['version'])
        self.assertEqual(dockerfile_arg('PI_WEB_SOURCE_COMMIT'), pins['sourceCommit'])
        self.assertEqual(sha256(patch), pins['patchSha256'])
        self.assertEqual((pins['nextVersion'], pins['eslintConfigNextVersion']), ('16.4.6', '16.4.6'))
        self.assertIn(b'+    "next": "16.4.6",', patch)
        self.assertIn(b'+    "eslint-config-next": "16.4.6",', patch)
        for step in ('ROOT=/opt/piweb-source/package', 'PINS=/opt/patches/pi-web-source/build-pins.json',
                     'git -C "$ROOT" apply /opt/patches/pi-web-source/pi-web-0.12.0-next-16.4.6.patch',
                     'npm ci --include=dev', 'npm audit --audit-level=high', 'ln -s "$ROOT" "$RUNTIME_ROOT"',
                     'COPY --from=piweb-builder /opt/piweb-source /opt/piweb-source'):
            self.assertIn(step, DOCKERFILE)

    def test_start_script_hands_off_to_the_settings_gateway_like_ha_and_podman(self):
        start = (ROOT / 'rootfs/usr/local/bin/pi-web-start.sh').read_text()
        commands = [line for line in start.splitlines() if line.strip() and not line.lstrip().startswith('#')]
        self.assertEqual(commands[-1], 'exec node /usr/local/lib/pi-connect/launch.mjs')
        self.assertNotRegex(start, r'(?m)^exec pi-web$')
        self.assertIn('node /usr/local/lib/pi-web/prepare-preview.mjs', start)
        # The PaaS overlay rewrites these lines by their content; they stay as they were.
        for anchor in ('export PATH="${HOME}/.local/bin:${PATH}"', '    ln -sf "/usr/share/zoneinfo/${TZ}" /etc/localtime\n',
                       '    echo "${TZ}" > /etc/timezone\n'):
            self.assertIn(anchor, start)
        # The gateway's Basic Auth would answer 401 to the kubelet probes and the PaaS auth proxy.
        self.assertNotIn('PI_WEB_PASSWORD', start)
        for name in ('pi-connect/gateway.mjs', 'pi-connect/launch.mjs', 'pi-launch/child-shutdown.mjs', 'pi-paseo-ha/launch.mjs',
                     'pi-omnigent-ha/launch.mjs', 'pi-ai-accounts-ha/server.mjs', 'pi-ai-accounts-ha/disabled.mjs', 'pi-web/prepare-preview.mjs'):
            self.assertTrue((ROOT / 'rootfs/usr/local/lib' / name).is_file(), name)

    def test_the_bundled_paseo_web_client_is_gone_from_both_archives(self):
        with tarfile.open(PACKAGES / AGENT_CONNECT['file']) as tar:
            names = set(tar.getnames())
        self.assertFalse({'package/src/web-client.mjs', 'package/runtime/web-client.json'} & names)
        patch = archive_member(OMNIGENT, 'integrations/pi-web/combined.adapter.patch')
        self.assertIsNone(re.search(rb'^\+\+\+ b/app/paseo-web/', patch, re.M), 'the combined adapter must not add the /paseo-web route')
        self.assertIsNone(re.search(rb'^\+export const config = .*paseo-web', patch, re.M), 'the combined adapter must not match /paseo-web in the Pi Web proxy')

    def test_manifest_runtime_revision_is_the_one_the_archive_computes(self):
        manifest = archive_json(AGENT_CONNECT, 'runtime/package.json')
        with tempfile.TemporaryDirectory(prefix='owned-agent-connect-') as owned:
            root = Path(owned)
            with tarfile.open(PACKAGES / AGENT_CONNECT['file']) as tar:
                for member in tar:
                    relative = member.name.removeprefix('package/')
                    if member.isfile() and relative.split('/')[0] in ('src', 'runtime'):
                        (root / relative).parent.mkdir(parents=True, exist_ok=True)
                        (root / relative).write_bytes(tar.extractfile(member).read())
            script = 'const m = await import(process.argv[1]); console.log(m.RUNTIME_REVISION)'
            result = subprocess.run(['node', '--input-type=module', '-e', script, (root / 'src/runtime-layout.mjs').as_uri()],
                                    capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), AGENT_CONNECT['runtimeRevision'])
        # The Dockerfile and tests/image-paseo.mjs read the Paseo release from the runtime manifest, so it must lead the revision.
        self.assertRegex(AGENT_CONNECT['runtimeRevision'], '^' + re.escape(manifest['dependencies']['@getpaseo/cli']) + r'-r[0-9]+-[0-9a-f]{12}$')

    def test_product_managed_better_paseo_builtin_matches_the_reviewed_provenance(self):
        expected = AGENT_CONNECT['betterPaseo']
        package = archive_json(AGENT_CONNECT, 'runtime/better-paseo/package.json')
        build = archive_json(AGENT_CONNECT, 'runtime/better-paseo/builtin-build.json')
        provenance = archive_json(AGENT_CONNECT, 'runtime/better-paseo/provenance.json')
        self.assertEqual(AGENT_CONNECT['runtimeRevision'], '0.18.1-r1-650ff47586d4')
        self.assertEqual(package['version'], expected['version'])
        self.assertEqual(build['version'], expected['version'])
        self.assertEqual(provenance['version'], expected['version'])
        self.assertEqual(build['commit'], expected['upstreamCommit'])
        self.assertEqual(provenance['upstreamCommit'], expected['upstreamCommit'])
        self.assertEqual(provenance['smartCommit'], expected['smartCommit'])
        self.assertEqual(expected['smartCommit'], '15153f0c178973d02e679e8bdbe2430404317ffe')
        self.assertEqual(set(expected['files']), {'index.client.ts', 'index.server.ts', 'server/builtin.js', 'builtin-build.json', 'THIRD_PARTY_NOTICES.txt'})
        for name, digest in expected['files'].items():
            raw = archive_member(AGENT_CONNECT, f'runtime/better-paseo/{name}')
            self.assertEqual(sha256(raw), digest, name)
            self.assertEqual(provenance['files'][name], digest, f'provenance {name}')
        self.assertEqual(expected['builtinSha256'], expected['files']['server/builtin.js'])
        self.assertEqual(build['outputs']['server/builtin.js'], expected['builtinSha256'])
        self.assertEqual(build['outputs']['index.client.ts'], expected['files']['index.client.ts'])
        self.assertEqual(build['outputs']['THIRD_PARTY_NOTICES.txt'], expected['files']['THIRD_PARTY_NOTICES.txt'])
        self.assertEqual(build['tasksChunkId'], expected['tasksChunkId'])
        self.assertEqual(provenance['defaults'], {
            'tasksEnabled': True, 'chatEnabled': False,
            'selfUpdateEnabled': False, 'autoUpdateCheck': False,
        })

    def test_image_startup_reads_the_installed_next_package_version(self):
        smoke = (ROOT / 'tests/image-startup.mjs').read_text()
        self.assertIn('node_modules/next/package.json', smoke)
        self.assertIn("version, '16.4.6'", smoke)

    def test_full_image_acceptance_runs_real_sessions_json_gzip_http_check(self):
        dockerfile = (ROOT / 'Dockerfile').read_text()
        runner = (ROOT / 'scripts/accept-image.sh').read_text()
        helper = (ROOT / 'tests/sessions-http-json-acceptance.mjs').read_text()
        self.assertIn('COPY tests/image-sessions-json.mjs /opt/woow/tests/image-sessions-json.mjs', dockerfile)
        self.assertIn('COPY tests/sessions-http-json-acceptance.mjs /opt/woow/tests/sessions-http-json-acceptance.mjs', dockerfile)
        self.assertIn('node /opt/woow/tests/image-sessions-json.mjs', runner)
        # The image starts as root and its start script creates the sessions tree; the helper must
        # write its fixture as that owner, not as an assumed uid (root CI 45980620219 failed on EACCES).
        call = runner[runner.index('sessions_owner=$(docker exec'):runner.index('node /opt/woow/tests/image-sessions-json.mjs')]
        self.assertIn('stat -c %u:%g /data/pi-agent/sessions', call)
        self.assertIn('docker exec --user "$sessions_owner"', call)
        self.assertNotIn('--user 1000:1000', call)
        self.assertIn("'accept-encoding': 'gzip'", helper)
        self.assertIn('gunzipSync(response.body, { maxOutputLength: MAX_JSON_BYTES })', helper)
        self.assertIn("JSON.parse(decoded.toString('utf8'))", helper)
        self.assertIn('await fetchResponse.json()', helper)
        self.assertIn('MAX_WIRE_BYTES = 1024 * 1024', helper)
        self.assertIn("assert.equal(target.hostname, '127.0.0.1'", helper)
        self.assertIn("result.on('aborted'", helper)
        self.assertIn("result.on('error'", helper)
        self.assertIn('minimumSessions = 24', helper)


if __name__ == '__main__':
    unittest.main(verbosity=2)
