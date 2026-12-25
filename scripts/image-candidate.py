#!/usr/bin/env python3
"""CI-only candidate identity: a rerun never overwrites the previous build tag."""
import json
import os
from pathlib import Path
import re
import sys

REPOSITORY = 'WOOWTECH/Woow_k3s_pi_agent_package'
IMAGE = 'ghcr.io/woowtech/woow-k3s-pi-agent'
# full: the default image. slim: built with VIDEO_TOOLS=0 (the PaaS base); its
# candidate tag starts with "slim-" so a slim and a full build of one revision
# never share a tag, and image-publication.py publishes it only as *-slim aliases.
VARIANTS = {'full': '', 'slim': 'slim-'}


def candidate(env):
    assert env['GITHUB_REPOSITORY'] == REPOSITORY
    revision = env['GITHUB_SHA']
    run, attempt = env['GITHUB_RUN_ID'], env['GITHUB_RUN_ATTEMPT']
    assert re.fullmatch(r'[0-9a-f]{40}', revision)
    assert re.fullmatch(r'[1-9][0-9]*', run) and re.fullmatch(r'[1-9][0-9]*', attempt)
    ref = env['GITHUB_REF']
    # TRIAL BRANCH ONLY (GitHub-only, never merged): a manual run on refs/heads/trial/* names a
    # trial- candidate so the real build and acceptance can run before the Gitea PR is merged.
    # image-publication.py still accepts only main or v* candidates, so a trial image cannot be published.
    trial = bool(re.fullmatch(r'refs/heads/trial/[A-Za-z0-9._-]+', ref)) and env['GITHUB_EVENT_NAME'] == 'workflow_dispatch'
    assert ref == 'refs/heads/main' or re.fullmatch(r'refs/tags/v\d+\.\d+\.\d+', ref) or trial
    assert env['GITHUB_EVENT_NAME'] in ('push', 'workflow_dispatch')
    variant = env.get('IMAGE_VARIANT', 'full')
    assert variant in VARIANTS
    # Only a manual dispatch builds slim; push and tag builds stay the full image.
    assert variant == 'full' or env['GITHUB_EVENT_NAME'] == 'workflow_dispatch'
    return dict(schema=1, repository=REPOSITORY, image=IMAGE, revision=revision,
                run_id=int(run), run_attempt=int(attempt), ref=ref,
                tag=f'{"trial-" if trial else ""}{VARIANTS[variant]}sha-{revision}-{run}-{attempt}', event=env['GITHUB_EVENT_NAME'],
                variant=variant)


if __name__ == '__main__':
    record = candidate(os.environ)
    if sys.argv[1] == 'prepare':
        with open(os.environ['GITHUB_OUTPUT'], 'a') as out:
            out.write(f'tag={IMAGE}:{record["tag"]}\n')
    elif sys.argv[1] == 'record':
        digest = os.environ['CANDIDATE_DIGEST']
        assert re.fullmatch(r'sha256:[0-9a-f]{64}', digest)
        platforms = os.environ['CANDIDATE_PLATFORMS'].split(',')
        assert platforms in [['linux/amd64'], ['linux/amd64', 'linux/arm64']]
        version = re.search(r'^version: (\d+\.\d+\.\d+)\s*$', Path('charts/pi-agent/Chart.yaml').read_text(), re.M).group(1)
        record.update(digest=digest, platforms=platforms, root_version=version)
        Path('image-candidate.json').write_text(json.dumps(record, indent=2) + '\n')
    else:
        raise SystemExit('usage: image-candidate.py prepare|record')
