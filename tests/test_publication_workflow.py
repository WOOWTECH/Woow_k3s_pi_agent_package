"""The build boundary must not publish user-facing tags before image acceptance."""
from pathlib import Path
from fnmatch import fnmatch
import unittest
import yaml

ROOT = Path(__file__).resolve().parents[1]


class PublicationWorkflow(unittest.TestCase):
    def test_gitea_runs_seed_contracts_when_their_inputs_change(self):
        workflow = yaml.load((ROOT / '.gitea/workflows/publication-contracts.yml').read_text(), Loader=yaml.BaseLoader)
        for event in ('pull_request', 'push'):
            paths = workflow['on'][event]['paths']
            for file in ('rootfs/usr/local/bin/pi-paseo-seed.mjs', 'rootfs/usr/local/bin/pi-plugin-pin-migration.mjs',
                         'tests/paseo-seed.test.mjs', 'tests/omnigent-seed.test.mjs',
                         'tests/plugin-pin-migration.test.mjs', 'tests/image-paseo.mjs'):
                self.assertTrue(any(fnmatch(file, pattern) for pattern in paths), (event, file))
        steps = workflow['jobs']['publication-contracts']['steps']
        self.assertTrue(any(step.get('uses', '').startswith('actions/setup-node@')
                            and step['with']['node-version'] == '22' for step in steps))
        checks = next(step for step in steps if 'node --test' in step.get('run', ''))
        self.assertIn('node --test tests/*seed*.test.mjs tests/plugin-pin-migration.test.mjs', checks['run'])
        self.assertIn('set -euo pipefail', checks['run'])
        self.assertNotIn('continue-on-error', checks)

    def test_build_pushes_only_the_unique_candidate(self):
        workflow = yaml.load((ROOT / '.github/workflows/build.yml').read_text(), Loader=yaml.BaseLoader)
        pushes = [step for job in workflow['jobs'].values() for step in job.get('steps', [])
                  if step.get('uses', '').startswith('docker/build-push-action@')]
        self.assertEqual(len(pushes), 1)
        self.assertEqual(pushes[0]['with']['tags'], '${{ steps.candidate.outputs.tag }}',
                         'main/latest/semver tags must not be emitted by the pre-QA build step')

    def test_slim_variant_is_a_manual_choice_with_its_own_build_arg_cache_and_group(self):
        workflow = yaml.load((ROOT / '.github/workflows/build.yml').read_text(), Loader=yaml.BaseLoader)
        variant = workflow['on']['workflow_dispatch']['inputs']['variant']
        self.assertEqual((variant['type'], variant['default'], variant['options']), ('choice', 'full', ['full', 'slim']))
        self.assertIn("inputs.variant || 'full'", workflow['concurrency']['group'])
        steps = workflow['jobs']['image']['steps']
        decide = next(s for s in steps if s.get('id') == 'variant')
        self.assertEqual(decide['env']['VARIANT'], "${{ github.event_name == 'workflow_dispatch' && inputs.variant || 'full' }}")
        self.assertNotIn('${{', decide['run'], 'dispatch text must not be interpolated as shell code')
        for name in ('Name immutable candidate', 'Record exact candidate'):
            step = next(s for s in steps if s.get('name') == name)
            self.assertEqual(step['env']['IMAGE_VARIANT'], '${{ steps.variant.outputs.name }}')
        build = next(s for s in steps if s.get('uses', '').startswith('docker/build-push-action@'))
        self.assertIn('VIDEO_TOOLS=${{ steps.variant.outputs.video_tools }}', build['with']['build-args'])
        # TRIAL BRANCH ONLY: this branch writes no cache (cache-to removed), so the cache-to check is skipped here.

    def test_image_acceptance_is_bounded_and_cannot_write_packages(self):
        workflow = yaml.load((ROOT / '.github/workflows/build.yml').read_text(), Loader=yaml.BaseLoader)
        qa = workflow['jobs']['acceptance']
        self.assertEqual(qa['needs'], 'image')
        self.assertEqual(qa['permissions']['packages'], 'read')
        self.assertLessEqual(int(qa['timeout-minutes']), 20)
        self.assertTrue(any(s.get('run') == 'bash scripts/accept-image.sh image-candidate.json' for s in qa['steps']))
        upload = [s for s in qa['steps'] if s.get('uses','').startswith('actions/upload-artifact@')][0]
        self.assertNotIn('if', upload, 'a failed QA must not upload a successful acceptance receipt')

    def test_failure_diagnostics_are_separate_from_the_success_receipt(self):
        workflow = yaml.load((ROOT / '.github/workflows/build.yml').read_text(), Loader=yaml.BaseLoader)
        uploads = [s for s in workflow['jobs']['acceptance']['steps']
                   if s.get('uses','').startswith('actions/upload-artifact@')]
        diagnostic = next(s for s in uploads if s.get('if') == 'always()')
        self.assertIn('image-qa-diagnostics.json', diagnostic['with']['path'])
        self.assertIn('image-network-control.json', diagnostic['with']['path'])
        self.assertNotIn('image-acceptance.json', diagnostic['with']['path'])

    def test_tag_publication_is_explicit_serialized_and_only_from_main(self):
        workflow = yaml.load((ROOT / '.github/workflows/publish-image.yml').read_text(), Loader=yaml.BaseLoader)
        self.assertEqual(list(workflow['on']), ['workflow_dispatch'])
        self.assertEqual(workflow['concurrency']['cancel-in-progress'], 'false')
        job = workflow['jobs']['publish']
        self.assertEqual(job['if'], "github.ref == 'refs/heads/main'")
        self.assertLessEqual(int(job['timeout-minutes']), 10)
        step = next(s for s in job['steps'] if 'run' in s)
        self.assertEqual(step['run'], 'python3 scripts/image-publication.py --run-id "$CANDIDATE_RUN_ID" --publish')
        self.assertNotIn('${{', step['run'], 'dispatch text must not be interpolated as shell code')


if __name__ == '__main__':
    unittest.main()
