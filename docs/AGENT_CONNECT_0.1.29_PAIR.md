# Agent Connect 0.1.29 / Omnigent 0.3.44 pair — 2026-12-23

This k3s companion selects the paired stable release (both archives are GitHub Release assets;
`candidate-packages/manifest.json` records their `releaseURL`). It succeeds
[the 0.1.28 / 0.3.43 pair](AGENT_CONNECT_0.1.28_PAIR.md).

| Package | Source commit (release tag) | Archive SHA-256 |
| --- | --- | --- |
| Agent Connect 0.1.29 | `d6952702252477412e26e3ab7f3ee6bd8d892b7f` (`v0.1.29`, source/archive commit) | `49ac82a60d8ef0bcd71acb1ca822bcec83e80ac7a34f13e37ae1f0582715adb7` |
| Omnigent 0.3.44 | `22fd01dd5ba51f884ed5ed6b56374444231432ab` (`v0.3.44`) | `bcad5ea3d032240f943c1b55266c3e0c110785efe61b1ac11757f5e442bb7091` |

Both digests equal the releases' own `SHA256SUMS`.

Agent Connect 0.1.29 still runs the official Paseo 0.18.1 daemon. Its runtime lock now overrides
hono 4.13.28, parse5 8.1.1 and cross-spawn 7.1.2, so the runtime revision moves to `0.18.1-r1-650ff47586d4`
(lock `650ff47586d46437f4c838fbd43af5b9c1b262109b1123ef0905ca5d3c3509d3`). The Better Paseo builtin, the
brand patch (server `36aa84f5…`, helper `03647198…`, patch id `c1414459…`; `tests/image-paseo.mjs`) and the
adapter patch (`22d3a604d0c3ddc9305afe07f9f68524bec906fddb16636c08ac2783b4442a6c`) are unchanged.

What 0.1.29 fixes (the Settings → Agent Connect start that stayed on 「啟動中」, measured on pi1 on 2026-12-23):

- Stop then start no longer hangs: an explicit start records that an off left by Paseo 0.11.2 has been handled.
- An old daemon identity file of the owner with group bits (for example 0660) is repaired to 0600 after
  `O_NOFOLLOW` and same-inode checks; files owned by someone else, hard-linked or writable by others are still refused.
- `status()` carries the plugin's own `errorCode`, which this image's settings page turns into a plain reason.
- Dictation (voice) is off by default (`features.dictation.enabled=false`); a value the owner set is kept.

Omnigent 0.3.44 only moves the pairing: its combined Pi Web 0.10 adapter names Agent Connect 0.1.29 and still
accepts 0.1.28 (`combined.adapter.patch` `5762db121641d8c686003d57c45a0b31264022d9357f1bcbcf35e0246e7356b6`,
`adapter.patch` `19b0751f90065798ea08370264079cf4a72b1c9a767c93e070fb07a57080e6f2`), and its Pi Web
dependencies pass `npm audit` again. The image does not apply that adapter (Pi Web 0.12.0 is built from source),
but the two archives still move together. Seven of the 37 plugin files change
(`tests/maintenance-gate-pins.json`): `CHANGELOG.md`, `README.md`, `package.json` and the four
`integrations/pi-web/` adapter files and metadata.

Build gate: the Paseo runtime's npm audit (`patches/npm-audit-gate.mjs paseo`) now accepts no advisory. With 0.1.28
the gate stopped on parse5 GHSA-wp8c-jm64-5g84 (high, published 2026-12-22); with 0.1.29 the report is clean, and
the three Windows-only cross-spawn exceptions would fail as stale ("no longer matches"), so they were removed from
the Paseo runtime. The shared runtime 0.1.6 still pins cross-spawn 7.0.6 and keeps them.

After the image update (on k3s that is a pod restart):

- The old pod's daemon ends with the pod, so there is no `RESTART_REQUIRED` here (that applies where a daemon
  outlives a plugin update, such as Native). When Agent Connect was on, the launcher starts it again on the new
  revision by itself (in the 2026-12-23 trial about 16–17 s after the container started). A settings page opened
  before that shows 「已停止」 until it is reloaded, because the page only polls while it starts something itself;
  pressing 啟動服務 meanwhile joins that start. Daemon identity, pairing, workspaces, Tasks and config are kept.
- Rolling back to an image with 0.1.28 returns to runtime `0.18.1-r1-5c179b2ea977`.

Pod restart and the PID file: the daemon that died with the old pod leaves `pi-paseo/daemon/paseo.pid` on the
volume. In the new pod PIDs start again from 1, and while Agent Connect starts, a short-lived process can get the
recorded PID; the plugin then took the old file for a live daemon it does not own and the start failed
(DAEMON_NOT_OWNED, COMMAND_FAILED or DAEMON_UNREACHABLE; in the 2026-12-23 trial 7 of 14 first starts after a restart
with 0.1.29 and 3 of 8 with 0.1.28). `pi-web-start.sh` now runs `pi-paseo-boot-pid.mjs` before anything can start
Paseo. It renames that file to `.paseo.pid.stale-boot-<time>-<uuid>` beside it (never deletes it; the newest 5 such
files are kept), under the plugin's own PID transition lock, and leaves it in place when it cannot be sure: a link
in the path, a home that is not this user's 0700 directory, a file that is not this user's single-link PID record,
the transition lock held by someone else, or any process of this user running Paseo or not inspectable. The volume
is RWO with a Recreate strategy and a restarted container has a new PID namespace, so nothing of the old pod can
still own the file at that point. An image without this step (the current main image, or a rollback to it) still
has the race; pressing 啟動服務 again after a few seconds then starts it.

Trial (GitHub-only branch `trial/agent-connect-0129-bootpid-20261223`, amd64 candidate
`sha256:c3facd327f936115e002df2be5da81921463292987012b9ff0dca598617e1f2c`, runs 51324092852 and 51327248154):
containers restarted on one volume with a real Chromium press of 啟動服務 right after each restart. With this step
40 of 40 first presses started the service (median 8.78 s, at most 14.73 s); the same runs with the first 0.1.29
candidate without it started 4 of 10 (DAEMON_NOT_OWNED, DAEMON_UNREACHABLE, DAEMON_IDENTITY_UNVERIFIABLE; the retry
took 15.3–19.7 s). Daemon identity files kept the same hashes through every restart, upgrade and rollback.
