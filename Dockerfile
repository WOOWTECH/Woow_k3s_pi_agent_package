# syntax=docker/dockerfile:1
#
# Woow k3s Pi Agent — image for running pi-web + the pi coding agent TUI on
# Kubernetes.
#
# CI builds this with docker/build-push-action (buildx), which produces a
# Docker-format image and honours the SHELL instruction below. A LOCAL build
# with podman must pass --format=docker for the same reason:
#
#   podman build --format=docker -t woow-k3s-pi-agent:dev -f Dockerfile .
#
# The OCI image format has no field for SHELL, so buildah's default OCI output
# silently drops it and every `RUN set -euo pipefail` in this file then runs
# under dash:
#
#   /bin/sh: 1: set: Illegal option -o pipefail
#
# which fails the build at a step that has nothing to do with the real problem.
#
# Derived from WOOWTECH/Woow_ha_pi_agent_add_on's Dockerfile, with the Home
# Assistant layer removed:
#   - base is plain debian:bookworm-slim, not hassio-addons/debian-base
#     (no s6-overlay supervisor: on k8s the kubelet is the supervisor, and one
#     process per container is the whole point)
#   - no bashio: options come from the Helm chart as env vars, not from the
#     Supervisor's options.json
#   - no Supervisor sidebar POST, no ingress prefix shim
# and three things added:
#   - `pi` on PATH. Upstream ships @earendil-works/pi-coding-agent only as a
#     TRANSITIVE dep of @agegr/pi-web, so npm never links its `pi` bin. Without
#     the wrapper below, `pi` is command-not-found inside the container and no
#     terminal workflow can drive the agent's TUI at all.
#   - ttyd, baked in. The previous k3s deploy downloaded ttyd + kubectl from
#     GitHub on every container start; that makes pod startup depend on
#     github.com being reachable and on apt mirrors being healthy. Baked.
#     As of pi-web 0.9.0 the UI has its own browser terminal and the chart
#     defaults `ttyd.enabled=false`, but the binary stays in the image so
#     re-enabling it is a values flip and not a rebuild.
#   - the CJK path patch. This was carried by the Podman sibling and by the
#     add-on, but never by this image — an inconsistency, not a decision. See
#     the patch stage below.


# =============================================================================
# Stage 1 — build pi-web (and compile node-pty) in a throwaway toolchain image.
# =============================================================================
#
# WHY A BUILDER STAGE EXISTS AS OF pi-web 0.9.0
#
# 0.9.0 added a browser terminal, and with it a hard dependency on node-pty,
# which is a native addon. node-pty 1.1.0 ships prebuilt binaries for darwin
# and win32 ONLY — there is no linux-x64 or linux-arm64 prebuild — so its
# install script falls through to `node-gyp rebuild`:
#
#     install: "node scripts/prebuild.js || node-gyp rebuild"
#
# Measured against the 0.8.4 runtime image, which has neither make nor g++:
#
#     gyp ERR! build error
#     gyp ERR! stack Error: not found: make
#     gyp ERR! not ok
#
# So a compiler is now REQUIRED to build this image. It is not required to run
# it, and this pod is by design an arbitrary-code-execution engine — shipping
# a full toolchain inside it is exactly the sort of thing an escaped agent
# would enjoy finding. The toolchain therefore lives here and only the
# finished tree is copied forward.
#
# Both stages install nodejs from the same node_22.x NodeSource suite in the
# same build, and the runtime stage re-requires the module as a build-time
# assertion, so an ABI mismatch fails the build instead of surfacing as a
# terminal that attaches and never prompts.
FROM debian:bookworm-slim AS piweb-builder

ENV LANG=C.UTF-8 \
    NODE_ENV=production \
    npm_config_cache=/tmp/npm-cache \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    DEBIAN_FRONTEND=noninteractive

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       ca-certificates curl git gnupg build-essential python3 tar gzip \
    && mkdir -p /etc/apt/keyrings \
    && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
       | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg \
    && echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" \
       > /etc/apt/sources.list.d/nodesource.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends nodejs \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# pi-web is built from its tagged source with the reviewed patch that the Home
# Assistant add-on and the Podman image use (patches/pi-web-source/, byte-identical
# to theirs), at the same build root (/opt/piweb-source/package), so all three
# images run the same compiled Pi Web 0.12.0 tree and share the compiled-output
# pins in patches/patch-omnigent-settings.mjs. The patch moves Next to 16.4.6
# (security fixes) and keeps 0.12.0's own lock otherwise: pi-coding-agent 1.1.0.
# Until 0.3.25 this image applied the Omnigent plugin's combined adapter to
# 0.10.0 instead; that adapter exists for 0.10.0 only and also moved the SDK to
# 1.4.0. 1.4.0 and 1.1.0 write the same session format (session-manager.js is
# byte-identical, CURRENT_SESSION_VERSION 3) and auth.json format, so existing
# tenant data stays readable.
#
# Pinned deliberately. Pi Web's own Host/Origin trust guard and its /api/*
# surface are what the proxies in front are written against. Bump only after
# re-running the acceptance suite.
#   - The guard answers a PLAIN-TEXT 403 "Untrusted request" on the HTML entry
#     point too (since 0.9.0); the nginx sidecar rewrites Host for `location /`.
#   - PI_WEB_PASSWORD would turn on a password check in front of every page and
#     API. Neither k3s chart sets it: the root chart's nginx sidecar and the PaaS
#     auth proxy authenticate, and the kubelet probes would get 401.
# Preview-mode secrets (the x-prerender-revalidate bypass of every middleware):
# Pi Web rotates them at each launch but only in .next/prerender-manifest.json,
# while Next 16.4.x reads .next/server/preview-props.json. Both files move to the
# private runtime directory /tmp/pi-web-preview and rotate together
# (patches/patch-preview-rotation.mjs, rootfs/usr/local/lib/pi-web/prepare-preview.mjs).
# Until then every tenant shared the ID baked in at build time. The build fails if
# the file is absent rather than ship an unrotated ID.
ARG PI_WEB_VERSION=0.12.0
ARG PI_WEB_SOURCE_COMMIT=894e1a28dbeeb7b457c7712e495d975fe9927b89
ARG PI_OMNIGENT_VERSION=0.3.44
ARG PI_OMNIGENT_SHA256=bcad5ea3d032240f943c1b55266c3e0c110785efe61b1ac11757f5e442bb7091
# Immutable plugin payload; lifecycle scripts never run during image build. The
# archive name follows PI_OMNIGENT_VERSION, so a version bump edits one pin here.
COPY candidate-packages/woowtech-pi-omnigent-plugin-${PI_OMNIGENT_VERSION}.tgz /tmp/omnigent-plugin.tgz
RUN set -euo pipefail; \
    echo "${PI_OMNIGENT_SHA256}  /tmp/omnigent-plugin.tgz" | sha256sum -c -; \
    mkdir -p /opt/woow/pi-omnigent-plugin; \
    tar xzf /tmp/omnigent-plugin.tgz --strip-components=1 -C /opt/woow/pi-omnigent-plugin; \
    node -e 'const p=require("/opt/woow/pi-omnigent-plugin/package.json"); if(p.name!=="@woowtech/pi-omnigent-plugin" || p.version!==process.argv[1]) throw Error("unexpected plugin release")' "${PI_OMNIGENT_VERSION}"; \
    rm /tmp/omnigent-plugin.tgz
# Pin both plugin source and runtime lockfile. No package manager is needed to
# install Paseo itself on a fresh tenant volume. The Omnigent plugin's combined
# Pi Web 0.10 adapter (no longer applied here) still names exactly one Agent
# Connect version, so the two archives move together (tests/image-paseo.mjs
# re-checks the pair in the image).
ARG PI_PASEO_VERSION=0.1.29
ARG PI_PASEO_SHA256=49ac82a60d8ef0bcd71acb1ca822bcec83e80ac7a34f13e37ae1f0582715adb7
COPY candidate-packages/woowtech-pi-paseo-${PI_PASEO_VERSION}.tgz /tmp/paseo-plugin.tgz
# npm audit through the gate: the Paseo runtime of Agent Connect 0.1.29 accepts no advisory (its
# lock overrides cross-spawn to 7.1.2); any high or critical advisory fails the build.
COPY patches/npm-audit-gate.mjs /opt/patches/npm-audit-gate.mjs
RUN set -euo pipefail; \
    echo "${PI_PASEO_SHA256}  /tmp/paseo-plugin.tgz" | sha256sum -c -; \
    mkdir -p /opt/woow/pi-paseo-plugin; \
    tar xzf /tmp/paseo-plugin.tgz --strip-components=1 -C /opt/woow/pi-paseo-plugin; \
    node -e 'const p=require("/opt/woow/pi-paseo-plugin/package.json"); if(p.name!=="@woowtech/pi-paseo" || p.version!==process.argv[1]) throw Error("unexpected Paseo release")' "${PI_PASEO_VERSION}"; \
    PASEO_RUNTIME=$(node --input-type=module -e 'import {prepareRuntimeManifest} from "/opt/woow/pi-paseo-plugin/src/runtime-layout.mjs"; console.log(prepareRuntimeManifest({runtimeDir:"/opt/woow/pi-paseo-runtime"}))'); \
    npm ci --prefix "$PASEO_RUNTIME" --omit=dev --no-audit --no-fund; \
    node /opt/patches/npm-audit-gate.mjs paseo "$PASEO_RUNTIME"; \
    # The runtime lockfile records only os/cpu for the Claude SDK binaries, so npm
    # installs the musl build next to the glibc one (~230 MiB per architecture).
    # The SDK tries the glibc build first; on this Debian image musl never runs.
    # Same removal as the HA add-on's patches/build-paseo.mjs.
    node -e 'if (!process.report.getReport().header.glibcVersionRuntime) throw Error("Paseo runtime expects glibc")'; \
    CLAUDE_SDK="$PASEO_RUNTIME/node_modules/@anthropic-ai/claude-agent-sdk-linux-$(node -p process.arch)"; \
    test -f "$CLAUDE_SDK/claude"; \
    rm -rf "$CLAUDE_SDK-musl"; \
    test -z "$(find "$PASEO_RUNTIME/node_modules/@anthropic-ai" -mindepth 1 -maxdepth 1 -name '*-musl' -print -quit)"; \
    # The runtime manifest names the exact Paseo release its lockfile installs, so
    # moving the locked Paseo runtime needs no edit of this check.
    PASEO_WANT="$(node -p 'require("/opt/woow/pi-paseo-plugin/runtime/package.json").dependencies["@getpaseo/cli"]')"; \
    test "$(node "$PASEO_RUNTIME/node_modules/@getpaseo/cli/bin/paseo" --version)" = "$PASEO_WANT"; \
    node --input-type=module -e 'import {markRuntimeReady} from "/opt/woow/pi-paseo-plugin/src/runtime-layout.mjs"; markRuntimeReady({runtimeDir:"/opt/woow/pi-paseo-runtime"})'; \
    chmod -R a+rX /opt/woow/pi-paseo-runtime; \
    rm /tmp/paseo-plugin.tgz
# Pi Web from source, exactly as the HA add-on and the Podman image build it.
# Tenants never need a compiler, npm install, or a second Pi Web tree.
COPY patches/ /opt/patches/
RUN set -euo pipefail; \
    ROOT=/opt/piweb-source/package; \
    RUNTIME_ROOT=/opt/piweb/lib/node_modules/@agegr/pi-web; \
    PINS=/opt/patches/pi-web-source/build-pins.json; \
    mkdir -p "$(dirname "$ROOT")" "$(dirname "$RUNTIME_ROOT")" /opt/piweb/bin; \
    git init -q "$ROOT"; \
    git -C "$ROOT" remote add origin https://github.com/agegr/pi-web.git; \
    PINNED_SOURCE_COMMIT="$(node -p 'require(process.argv[1]).sourceCommit' "$PINS")"; \
    PINNED_SOURCE_REF="$(node -p 'require(process.argv[1]).sourceRef' "$PINS")"; \
    test "$PI_WEB_SOURCE_COMMIT" = "$PINNED_SOURCE_COMMIT"; \
    test "$(node -p 'require(process.argv[1]).version' "$PINS")" = "$PI_WEB_VERSION"; \
    git -C "$ROOT" fetch --depth=1 origin "refs/tags/$PINNED_SOURCE_REF:refs/tags/$PINNED_SOURCE_REF"; \
    test "$(git -C "$ROOT" rev-parse "refs/tags/$PINNED_SOURCE_REF^{commit}")" = "$PINNED_SOURCE_COMMIT"; \
    git -C "$ROOT" checkout -q --detach "$PINNED_SOURCE_COMMIT"; \
    test "$(git -C "$ROOT" rev-parse HEAD)" = "$PINNED_SOURCE_COMMIT"; \
    echo "$(node -p 'require(process.argv[1]).patchSha256' "$PINS")  /opt/patches/pi-web-source/pi-web-0.12.0-next-16.4.6.patch" | sha256sum -c -; \
    git -C "$ROOT" apply /opt/patches/pi-web-source/pi-web-0.12.0-next-16.4.6.patch; \
    echo "$(node -p 'require(process.argv[1]).patchedPackageJsonSha256' "$PINS")  $ROOT/package.json" | sha256sum -c -; \
    echo "$(node -p 'require(process.argv[1]).patchedPackageLockSha256' "$PINS")  $ROOT/package-lock.json" | sha256sum -c -; \
    node -e 'const p=require(process.argv[1]); if(p.version!==process.argv[2]||p.dependencies.next!=="16.4.6"||p.devDependencies["eslint-config-next"]!=="16.4.6")process.exit(1)' "$ROOT/package.json" "$PI_WEB_VERSION"; \
    cd "$ROOT"; npm ci --include=dev --no-fund; npm audit --audit-level=high --no-fund; \
    mapfile -d '' FILES < <(find "$ROOT" -path '*@earendil-works/*/dist/*/tools/path-utils.js' -print0); \
    test "${#FILES[@]}" -ge 1; node /opt/patches/fix-unicode-space-paths.mjs "${FILES[@]}"; \
    NEXT_TELEMETRY_DISABLED=1 npm run build; \
    node -e 'const p=require(process.argv[1]); if(p.version!=="16.4.6")process.exit(1)' "$ROOT/node_modules/next/package.json"; \
    npm prune --omit=dev --ignore-scripts --no-fund; \
    rm -rf "$ROOT/.git" "$ROOT/.next/cache" "$ROOT/node_modules/.cache"; \
    test ! -e "$ROOT/.git" && test ! -e "$ROOT/.next/cache" && test ! -e "$ROOT/node_modules/.cache"; \
    node /opt/patches/patch-preview-rotation.mjs "$ROOT"; \
    mv "$ROOT/.next/prerender-manifest.json" "$ROOT/.next/prerender-manifest.image.json"; \
    ln -s /tmp/pi-web-preview/prerender-manifest.json "$ROOT/.next/prerender-manifest.json"; \
    test -f "$ROOT/.next/server/preview-props.json"; \
    mv "$ROOT/.next/server/preview-props.json" "$ROOT/.next/server/preview-props.image.json"; \
    ln -s /tmp/pi-web-preview/preview-props.json "$ROOT/.next/server/preview-props.json"; \
    ln -s "$ROOT" "$RUNTIME_ROOT"; \
    ln -s ../lib/node_modules/@agegr/pi-web/bin/pi-web.js /opt/piweb/bin/pi-web; \
    rm -rf /tmp/npm-cache

# pi-coding-agent 1.1.0 imports MCP_TYPESCRIPT_PREAMBLE, but its ^1.1.0 range
# currently resolves pi-codemode 1.2.0, which removed that export. Keep the
# compatible runtime as a nested dependency (as the HA add-on and Podman image
# do) so a fresh registry resolution cannot break the pinned Pi Web.
RUN set -euo pipefail; \
    PIN_DIR=/tmp/pi-codemode-pin; \
    AGENT_DIR=/opt/piweb/lib/node_modules/@agegr/pi-web/node_modules/@earendil-works/pi-coding-agent; \
    mkdir -p "${PIN_DIR}" "${AGENT_DIR}/node_modules/@earendil-works/pi-codemode"; \
    PACKAGE="$(cd "${PIN_DIR}" && npm pack --silent @earendil-works/pi-codemode@1.1.0)"; \
    tar -xzf "${PIN_DIR}/${PACKAGE}" --strip-components=1 -C "${AGENT_DIR}/node_modules/@earendil-works/pi-codemode"; \
    cd "${AGENT_DIR}"; \
    node --input-type=module -e 'import { MCP_TYPESCRIPT_PREAMBLE } from "@earendil-works/pi-codemode/declarations"; if (typeof MCP_TYPESCRIPT_PREAMBLE !== "string") process.exit(1); console.log("[build] pi-codemode MCP declarations pinned compatibly");'; \
    rm -rf /tmp/npm-cache /tmp/pi-codemode-pin

# Validate the installed native module by loading it and checking its API, as the
# HA add-on and the Podman image do. node-pty 1.2 ships N-API prebuilds under
# `prebuilds/`; the old node-gyp output path build/Release/pty.node no longer
# exists for a valid install, so asserting it would reject a working terminal.
# The runtime stage re-requires it under the runtime node (cross-stage check).
RUN set -euo pipefail; \
    PTY="/opt/piweb/lib/node_modules/@agegr/pi-web/node_modules/node-pty"; \
    node -e 'const p=require(process.argv[1]); if (typeof p.spawn !== "function") { throw new Error("node-pty loaded but has no spawn()"); } console.log("[build] node-pty OK");' "${PTY}"

# Stop silent CJK path corruption. Upstream folds U+3000 and other Unicode
# spaces to ASCII on every read/write/edit and builds the read fallback chain
# from the folded path, so a write to `台灣　報告.txt` lands at `台灣 報告.txt`
# while reporting success. The source build above already patched the copies it
# built against; this pass (find -L: the runtime root is a symlink) proves every
# copy in the shipped tree carries the fix. The patch asserts every hunk, so an
# upstream bump fails the build rather than quietly losing the fix.
#
# Then the ChatGPT device-ID fix on the compiled login route, the same patch and
# live test as the HA add-on and the Podman image.
RUN set -euo pipefail; \
    mapfile -d '' FILES < <(find -L /opt/piweb/lib/node_modules/@agegr/pi-web \
      -path '*@earendil-works/*/dist/*/tools/path-utils.js' -print0); \
    echo "[patch] found ${#FILES[@]} path-utils.js copies"; \
    if [ "${#FILES[@]}" -lt 1 ]; then \
      echo "[patch] FAIL: expected at least 1 copy, found ${#FILES[@]}" >&2; \
      exit 1; \
    fi; \
    node /opt/patches/fix-unicode-space-paths.mjs "${FILES[@]}" \
    && node --test /opt/patches/tests/chatgpt-device-id.test.mjs \
    && PI_WEB_ROOT=/opt/piweb/lib/node_modules/@agegr/pi-web node /opt/patches/tests/device-id-live.mjs \
    && node /opt/patches/patch-chatgpt-device-id.mjs \
       "/opt/piweb/lib/node_modules/@agegr/pi-web/.next/server/app/api/auth/login/[provider]/route.js" \
    && node --check "/opt/piweb/lib/node_modules/@agegr/pi-web/.next/server/app/api/auth/login/[provider]/route.js" \
    && grep -q '__piChatGPTDeviceId' \
       "/opt/piweb/lib/node_modules/@agegr/pi-web/.next/server/app/api/auth/login/[provider]/route.js"

# Keep the SDK's extension cache per working folder (same patch and live test as
# the HA add-on 0.15.34 and the Podman image 0.12.0-r11). Upstream
# @earendil-works/pi-coding-agent keeps one folder and empties the cache whenever
# a load asks for another. Pi Web opens chats in the project folder but Settings,
# the model list, login and the MCP test in /data/pi-agent, so every switch
# evaluated all extensions again (25.9 s with eight extensions on an HA host).
# The SDK is a server external package, so the runtime loads this file and
# patching after the build is enough. The patch asserts every hunk; the live
# test proves the behaviour on this exact tree.
RUN set -euo pipefail; \
    mapfile -d '' LOADERS < <(find -H /opt/piweb/lib/node_modules/@agegr/pi-web \
      -path '*/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js' -print0); \
    echo "[patch] found ${#LOADERS[@]} extensions/loader.js copies"; \
    test "${#LOADERS[@]}" -ge 1; \
    node /opt/patches/fix-extension-cache-per-cwd.mjs "${LOADERS[@]}"; \
    for file in "${LOADERS[@]}"; do node --check "$file"; done; \
    PI_WEB_ROOT=/opt/piweb/lib/node_modules/@agegr/pi-web \
      node --test /opt/patches/tests/extension-cache-live.test.mjs

# Settings tabs Omnigent, Agent Connect and AI 帳號: the compiled-output patch the
# HA add-on and the Podman image use. It is pinned to the compiled tree by sha256
# (patches/patch-omnigent-settings.mjs), so it must run after every patch above
# that it was measured after, and a Pi Web or build-root change fails here.
RUN PI_WEB_ROOT=/opt/piweb/lib/node_modules/@agegr/pi-web node --test /opt/patches/tests/omnigent-settings.test.mjs \
    && node /opt/patches/patch-omnigent-settings.mjs /opt/piweb/lib/node_modules/@agegr/pi-web

# Official Claude Code and Codex CLIs, preinstalled since 0.3.24 so every Pi Agent
# built from this image can run `claude` / `codex` and share Pi skills and global
# MCP servers with them (bundled pi-agent-shared-runtime). Exact npm versions and
# integrities come from cli-runtime/{claude,codex}/package-lock.json, byte-identical
# to the Home Assistant add-on's locks. One prefix per CLI so stage 2 copies each
# into its own layer. Tenant HOME keeps only each CLI's own login state.
#
# npm also installs the musl Claude executable on Debian: the lock's platform
# entries carry no libc field, so `npm ci` cannot skip it. The postinstall
# hard-links the glibc binary to bin/claude.exe; drop the unused ~240 MB musl copy.
COPY cli-runtime/claude/ /opt/pi-clis/claude/
RUN set -euo pipefail; \
    npm ci --omit=dev --no-audit --no-fund --prefix=/opt/pi-clis/claude; \
    native=/opt/pi-clis/claude/node_modules/@anthropic-ai/claude-code; \
    cmp -s "${native}/bin/claude.exe" "${native}-linux-$(node -p process.arch)/claude"; \
    rm -rf "${native}"-linux-*-musl; \
    want="$(node -p 'require("/opt/pi-clis/claude/package.json").dependencies["@anthropic-ai/claude-code"]')"; \
    /opt/pi-clis/claude/node_modules/.bin/claude --version | grep -qwF -e "${want}"; \
    chmod -R a+rX,go-w /opt/pi-clis/claude
COPY cli-runtime/codex/ /opt/pi-clis/codex/
RUN set -euo pipefail; \
    npm ci --omit=dev --no-audit --no-fund --prefix=/opt/pi-clis/codex; \
    want="$(node -p 'require("/opt/pi-clis/codex/package.json").dependencies["@openai/codex"]')"; \
    /opt/pi-clis/codex/node_modules/.bin/codex --version | grep -qwF -e "${want}"; \
    chmod -R a+rX,go-w /opt/pi-clis/codex


# =============================================================================
# Stage 2 — the runtime image. No compiler, no npm registry access.
# =============================================================================
FROM debian:bookworm-slim

# Runtime npm installs (Pi Web package management) run as pi; keep the cache in the writable persistent home, not root-owned /tmp.
ENV LANG=C.UTF-8 \
    NODE_ENV=production \
    npm_config_cache=/data/pi-agent/home/.cache/npm \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    PI_TELEMETRY=0 \
    PI_SKIP_VERSION_CHECK=1 \
    DEBIAN_FRONTEND=noninteractive

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

# Runtime deps. Rationale per group (kept from the add-on, which learned these
# the hard way — see that repo's CHANGELOG):
#   ca-certificates curl git gnupg jq openssh-client — provider self-check,
#     models.json merges, and the `skills` CLI which shells out to git/ssh.
#   tini — PID 1 reaping. Both ttyd and pi-web 0.9.0's built-in terminal fork
#     a shell per browser session; without an init that reaps, every closed
#     tab leaves a zombie.
#   tmux — Omnigent's native Pi harness launches the Pi TUI in a private tmux
#     server. It must be image-baked: runtime apt installs disappear whenever
#     Kubernetes recreates the pod and then every native Pi session fails.
#   python3/venv/pip, ffmpeg, fonts-noto-* , chromium .so set, rclone —
#     the video pipeline. fonts-noto-cjk is not optional: nothing else in
#     Debian covers CJK glyphs for libass subtitle burn.
#
# VIDEO_TOOLS=0 builds the same image without the video toolchain: no ffmpeg,
# no colour-emoji font, no Chromium shared-library set and no rclone. The PaaS
# edition sets videoPipeline false, so none of them ever runs there. Kept in
# both builds: python3/venv/pip, and fonts-noto-cjk + fontconfig, because
# office/PDF tools need CJK glyphs too. Default 1: the internal k3s machines
# (charts/pi-agent, videoPipeline.enabled true) keep the full image. Same switch
# as the Podman image's VIDEO_TOOLS. The value is recorded in the image as
# PI_VIDEO_TOOLS_BUILT and as the label io.woowtech.pi-agent.video-tools, and
# pi-web-start.sh never starts the video bootstrap on a VIDEO_TOOLS=0 image.
ARG VIDEO_TOOLS=1
RUN case "${VIDEO_TOOLS}" in 0|1) ;; *) echo "VIDEO_TOOLS must be 0 or 1, got '${VIDEO_TOOLS}'" >&2; exit 1 ;; esac \
    && VIDEO_PACKAGES="" \
    && if [ "${VIDEO_TOOLS}" = "1" ]; then \
         VIDEO_PACKAGES="ffmpeg fonts-noto-color-emoji libnss3 libatk-bridge2.0-0 libcups2 libxcomposite1 libxdamage1 libxrandr2 libgbm1 libpango-1.0-0 libcairo2 libasound2 libatspi2.0-0"; \
       else \
         echo "VIDEO_TOOLS=0: skipping ffmpeg, the colour-emoji font, the Chromium libraries and rclone"; \
       fi \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
       ca-certificates curl git gnupg jq openssh-client tini tmux procps less vim-tiny tar gzip util-linux \
       python3 python3-venv python3-pip \
       fonts-noto-cjk fontconfig \
       ${VIDEO_PACKAGES} \
    && mkdir -p /etc/apt/keyrings \
    && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
       | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg \
    && echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" \
       > /etc/apt/sources.list.d/nodesource.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends nodejs \
    && if [ "${VIDEO_TOOLS}" = "1" ]; then \
         ARCH="$(dpkg --print-architecture)" \
         && curl -fsSL "https://downloads.rclone.org/rclone-current-linux-${ARCH}.deb" -o /tmp/rclone.deb \
         && dpkg -i /tmp/rclone.deb; \
       fi \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/* /tmp/* /var/tmp/*

# ttyd — static binary from upstream releases, checksum-verified against the
# release's own SHA256SUMS. Pinned: 1.7.7 is the current stable tag.
#
# Retained even though the chart now defaults ttyd.enabled=false: keeping the
# binary makes re-enabling the sidecar a values flip rather than a rebuild,
# and it costs ~1MB. See the chart's values.yaml for why the default moved.
ARG TTYD_VERSION=1.7.7
RUN set -euo pipefail; \
    case "$(dpkg --print-architecture)" in \
      amd64)  TARCH=x86_64  ;; \
      arm64)  TARCH=aarch64 ;; \
      *) echo "unsupported arch for ttyd: $(dpkg --print-architecture)" >&2; exit 1 ;; \
    esac; \
    base="https://github.com/tsl0922/ttyd/releases/download/${TTYD_VERSION}"; \
    curl -fsSL -o /usr/local/bin/ttyd "${base}/ttyd.${TARCH}"; \
    curl -fsSL -o /tmp/SHA256SUMS "${base}/SHA256SUMS"; \
    expected="$(awk -v f="ttyd.${TARCH}" '$2==f || $2=="*"f {print $1}' /tmp/SHA256SUMS)"; \
    actual="$(sha256sum /usr/local/bin/ttyd | awk '{print $1}')"; \
    if [ -z "${expected}" ] || [ "${expected}" != "${actual}" ]; then \
      echo "ttyd checksum mismatch: expected='${expected}' actual='${actual}'" >&2; exit 1; \
    fi; \
    chmod +x /usr/local/bin/ttyd; \
    rm -f /tmp/SHA256SUMS; \
    /usr/local/bin/ttyd --version

# The finished, patched pi-web tree from stage 1. `npm install -g --prefix`
# put it under /opt/piweb/{lib,bin}, so it lands at /usr/local unchanged and
# the `pi-web` bin stays a working RELATIVE symlink into lib/node_modules.
# Pi Web lives at its build root (the compiled-output pins depend on it); the
# node_modules entry is a symlink to it, as in the HA add-on and the Podman image.
COPY --from=piweb-builder /opt/piweb-source /opt/piweb-source
COPY --from=piweb-builder /opt/piweb/lib/node_modules /usr/local/lib/node_modules
COPY --from=piweb-builder /opt/piweb/bin              /usr/local/bin
COPY --from=piweb-builder /opt/woow/pi-omnigent-plugin /opt/woow/pi-omnigent-plugin
COPY --from=piweb-builder /opt/woow/pi-paseo-plugin /opt/woow/pi-paseo-plugin
# Set ownership on arrival: a later recursive chown can copy the entire runtime
# into another image layer. Modes are prepared in the builder before this COPY.
COPY --from=piweb-builder --chown=1000:1000 /opt/woow/pi-paseo-runtime /opt/woow/pi-paseo-runtime
# Claude Code and Codex (see the builder stage): one layer each, linked into the
# system PATH. The shared runtime finds them here and wraps them per tenant. The
# Claude tree must hold exactly one native binary: no musl copy, and at most
# 16 MiB beside bin/claude.exe (du counts its hard link once).
COPY --from=piweb-builder /opt/pi-clis/claude /opt/pi-clis/claude
COPY --from=piweb-builder /opt/pi-clis/codex /opt/pi-clis/codex
RUN set -euo pipefail; \
    ln -s /opt/pi-clis/claude/node_modules/.bin/claude /usr/local/bin/claude; \
    ln -s /opt/pi-clis/codex/node_modules/.bin/codex /usr/local/bin/codex; \
    claude_want="$(node -p 'require("/opt/pi-clis/claude/package.json").dependencies["@anthropic-ai/claude-code"]')"; \
    codex_want="$(node -p 'require("/opt/pi-clis/codex/package.json").dependencies["@openai/codex"]')"; \
    claude --version | grep -qwF -e "${claude_want}"; \
    codex --version | grep -qwF -e "${codex_want}"; \
    if compgen -G '/opt/pi-clis/claude/node_modules/@anthropic-ai/*musl*' >/dev/null; then echo 'musl Claude copy survived' >&2; exit 1; fi; \
    tree="$(du -sb /opt/pi-clis/claude | cut -f1)"; \
    binary="$(stat -c %s /opt/pi-clis/claude/node_modules/@anthropic-ai/claude-code/bin/claude.exe)"; \
    test $((tree - binary)) -le $((16 * 1024 * 1024)); \
    echo "[build] Claude Code ${claude_want} and Codex ${codex_want} preinstalled"
# /usr/local/bin/pi-omnigent is a wrapper from rootfs (not a link to the plugin
# CLI): it refuses the plugin's own Pi Web 0.10 setup commands, as on Podman.
RUN ln -s /usr/local/lib/node_modules/@agegr/pi-web/node_modules /opt/woow/pi-omnigent-plugin/node_modules \
    && ln -s /usr/local/lib/node_modules/@agegr/pi-web/node_modules /opt/woow/pi-paseo-plugin/node_modules \
    && ln -s /opt/woow/pi-paseo-plugin/bin/cli.mjs /usr/local/bin/pi-paseo
ENV PI_OMNIGENT_PLUGIN_ROOT=/opt/woow/pi-omnigent-plugin \
    PI_OMNIGENT_SDK_ROOT=/usr/local/lib/node_modules/@agegr/pi-web \
    PI_PASEO_RUNTIME_DIR=/opt/woow/pi-paseo-runtime \
    PI_PASEO_PLUGIN_ROOT=/opt/woow/pi-paseo-plugin

# Shared skills/MCP runtime. The reviewed source revision is recorded below; the
# candidate payload is pinned by archive digest and package identity. Its
# dependencies are installed at build time so a tenant's first Pi Web boot does
# not need GitHub or npm access. `--legacy-peer-deps` is required by Pi's peer
# dependency contract and matches the package's documented installation mode.
COPY patches/patch-shared-runtime-discovery.mjs /opt/patches/patch-shared-runtime-discovery.mjs
COPY patches/npm-audit-gate.mjs /opt/patches/npm-audit-gate.mjs
COPY tests/image-engine-discovery.mjs /opt/woow/tests/image-engine-discovery.mjs
ARG PI_SHARED_RUNTIME_REF=e51849dfa340a2f91bcc7041092749d1b4859c70
COPY candidate-packages/woowtech-pi-agent-shared-runtime-0.1.6.tgz /tmp/shared-runtime.tgz
ARG PI_SHARED_RUNTIME_CANDIDATE_SHA256=0914069fb0cf83f258cf81034bb16573f6e4242e8779cea47b4a5e841f98a937
RUN set -euo pipefail; \
    echo "${PI_SHARED_RUNTIME_CANDIDATE_SHA256}  /tmp/shared-runtime.tgz" | sha256sum -c -; \
    install -d -m 0755 /opt/woow/pi-agent-shared-runtime; \
    tar xzf /tmp/shared-runtime.tgz -C /opt/woow/pi-agent-shared-runtime --strip-components=1; \
    node -e 'const p=require("/opt/woow/pi-agent-shared-runtime/package.json"); if(p.name!=="@woowtech/pi-agent-shared-runtime"||p.version!=="0.1.6") throw new Error("unexpected shared runtime candidate");'; \
    rm /tmp/shared-runtime.tgz; \
    npm ci --prefix /opt/woow/pi-agent-shared-runtime --omit=dev --legacy-peer-deps --ignore-scripts; \
    node /opt/patches/npm-audit-gate.mjs shared /opt/woow/pi-agent-shared-runtime --legacy-peer-deps; \
    node /opt/patches/patch-shared-runtime-discovery.mjs /opt/woow/pi-agent-shared-runtime/src/runtime.mjs; \
    node /opt/woow/tests/image-engine-discovery.mjs; \
    node -e 'const p=require("/opt/woow/pi-agent-shared-runtime/package.json"); if(p.name!=="@woowtech/pi-agent-shared-runtime") throw new Error("unexpected shared runtime package"); import("/opt/woow/pi-agent-shared-runtime/src/sync.mjs").then(()=>console.log("[build] shared runtime bundle OK"))'; \
    rm -rf /opt/woow/pi-agent-shared-runtime/.git; \
    chmod -R a+rX,go-w /opt/woow/pi-agent-shared-runtime

COPY rootfs/ /
COPY tests/image-startup.mjs /opt/woow/tests/image-startup.mjs
COPY tests/image-sessions-json.mjs /opt/woow/tests/image-sessions-json.mjs
COPY tests/sessions-http-json-acceptance.mjs /opt/woow/tests/sessions-http-json-acceptance.mjs
COPY tests/image-paseo.mjs /opt/woow/tests/image-paseo.mjs
COPY tests/image-cli-sharing.mjs /opt/woow/tests/image-cli-sharing.mjs
COPY tests/image-shared-sync-boundary.mjs /opt/woow/tests/image-shared-sync-boundary.mjs
COPY tests/image-shared-mcp-adapter.mjs /opt/woow/tests/image-shared-mcp-adapter.mjs
COPY tests/image-gateway-smoke.mjs /opt/woow/tests/image-gateway-smoke.mjs
COPY tests/image-video-tools.mjs /opt/woow/tests/image-video-tools.mjs

RUN chmod +x /usr/local/bin/pi \
             /usr/local/bin/pi-omnigent \
             /usr/local/bin/pi-web-start.sh \
             /usr/local/bin/pi-shared-runtime-seed.sh \
             /usr/local/bin/pi-omnigent-seed.mjs \
             /usr/local/bin/pi-paseo-seed.mjs \
             /usr/local/bin/pi-shell.sh \
             /usr/local/bin/ttyd-start.sh \
             /usr/local/bin/video-tools-init.sh \
    && sh -n /usr/local/bin/pi-omnigent \
    && test -x "$(command -v pi)" \
    && pi --version \
    && tmux -V \
    && node /opt/woow/tests/image-startup.mjs \
    && node /opt/woow/tests/image-paseo.mjs \
    && PI_VIDEO_TOOLS_BUILT="${VIDEO_TOOLS}" node /opt/woow/tests/image-video-tools.mjs \
    # Cross-stage ABI assertion: stage 1 compiled pty.node against ITS nodejs,
    # and this is the first moment the module is asked to load under the
    # nodejs that will actually run it.
    && node -e 'const p=require("/usr/local/lib/node_modules/@agegr/pi-web/node_modules/node-pty"); if (typeof p.spawn !== "function") { throw new Error("node-pty has no spawn()"); } console.log("[build] node-pty loads under the runtime node");'

ARG BUILD_VERSION=dev
ARG BUILD_REF=unknown
ARG BUILD_DATE=unknown
ARG PI_WEB_VERSION=0.12.0

ENV PI_AGENT_IMAGE_VERSION=${BUILD_VERSION} \
    PI_WEB_VERSION=${PI_WEB_VERSION} \
    TTYD_VERSION=${TTYD_VERSION} \
    PI_VIDEO_TOOLS_BUILT=${VIDEO_TOOLS}

# SHELL is what pi-web 0.9.0's browser terminal spawns:
#     process.env.SHELL || "/bin/sh"   with argv ["-l"]
# Debian's /bin/sh is dash, so leaving SHELL unset hands every browser
# terminal session a shell with no history, no completion and no arrays —
# while still appearing to work. Set on the image rather than in the chart so
# it is true for the pi-web process, which is what reads it.
ENV SHELL=/bin/bash

LABEL org.opencontainers.image.title="Woow k3s Pi Agent" \
      org.opencontainers.image.description="pi-web + pi coding agent, packaged for k3s" \
      org.opencontainers.image.vendor="WOOWTECH" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.source="https://github.com/WOOWTECH/Woow_k3s_pi_agent_package" \
      org.opencontainers.image.version="${BUILD_VERSION}" \
      org.opencontainers.image.revision="${BUILD_REF}" \
      org.opencontainers.image.created="${BUILD_DATE}" \
      io.woowtech.pi-agent.video-tools="${VIDEO_TOOLS}"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["/usr/local/bin/pi-web-start.sh"]
