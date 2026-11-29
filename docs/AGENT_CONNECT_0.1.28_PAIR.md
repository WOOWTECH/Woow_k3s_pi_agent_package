# Agent Connect 0.1.28 / Omnigent 0.3.43 pair — 2026-11-29

This k3s companion selects the paired stable release (both archives are GitHub Release assets;
`candidate-packages/manifest.json` records their `releaseURL`):

| Package | Source commit | Archive SHA-256 |
| --- | --- | --- |
| Agent Connect 0.1.28 | `5f93b865a63a64bbacbdd9a0401c96575d726111` (source/archive commit) | `da94791ed9dad247766b5e2821736726926e78a1e747c0b90df2dbfc207f59e0` |
| Omnigent 0.3.43 | `90a8fb6f21224bfef494fb4db9111016a9340c82` | `a6a30b4f1180ab9f4efae91bda63a2d94cda0ee60e2714e8422addef3478e420` |

Agent Connect 0.1.28 runs the official Paseo 0.18.1 daemon (runtime `0.18.1-r1-5c179b2ea977`) and carries the
Better Paseo builtin rebuilt from woowtech-smart `15153f0c178973d02e679e8bdbe2430404317ffe` (tasks chunk
`e760236822f867c7`). The selected-target brand patch moves to server SHA-256
`36aa84f51bd4cdce66d7b256efbf63c38df9cf292d7d3c9af8ec1c3e977db5bd`; the helper is unchanged and the patch id is
`c14144596cfe9040ad8ac9f30c186215f763896611adbb06772f3d036906d3a0`. `tests/image-paseo.mjs` pins all three.

The Agent Connect adapter patch is byte-identical to 0.1.27 (`22d3a604d0c3ddc9305afe07f9f68524bec906fddb16636c08ac2783b4442a6c`),
so Omnigent's combined adapter is unchanged (`8d55d6824307023eed5ead7fa89080650d3981fae1746378db9a400fab8a9632`).
Omnigent 0.3.43 only moves the paired version: its installer accepts Agent Connect 0.1.28 and refuses
0.1.27 with `COMBINED_ADAPTER_MISMATCH`, so the two archives always move together.

After the image restarts:

- A running Paseo 0.17.5 daemon keeps serving with `RESTART_REQUIRED` until it is stopped and started.
  The daemon identity, pairing, workspaces, Tasks and config are kept. Agent Connect's upgrade smoke covers
  0.1.27 to 0.1.28 and back to 0.17.5 on the same daemon home.
- Upgrading from Agent Connect 0.1.4–0.1.23 (Paseo 0.11.2) no longer turns on a Paseo the host had switched off
  (pi-paseo-plugin #29).
- The host keeps the official Paseo server behavior.

Checked before this change: Agent Connect CI and its upgrade smoke; isolated hosts against the Smart Web 0.18.1
builds (direct 112/112, branded relay 16/16, follow-up 60/60); Omnigent CI including combined-ui with Agent Connect
0.1.28; `npm audit --omit=dev --audit-level=high` of the 0.18.1 runtime lock reports zero findings. No k3s image
was built locally. Fresh multi-architecture image acceptance and the publication gate remain required; the PaaS
BASE and mirror are unchanged.
