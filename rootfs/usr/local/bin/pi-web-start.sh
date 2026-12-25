#!/bin/bash
# Entrypoint for the pi-web container.
#
# Replaces the add-on's s6 `pi-web/run`. Everything bashio used to read from
# the Supervisor's options.json now arrives as plain env from the Helm chart.
set -euo pipefail

# Both streams to stdout so crash traces land in `kubectl logs` next to the
# ordinary output instead of being split across two channels.
exec 2>&1

# Next 16.4 preview-mode secrets (the x-prerender-revalidate bypass): the image
# holds read-only copies; each start copies them into this container's private
# /tmp/pi-web-preview (directory 0700, files 0600), where Pi Web replaces them
# with fresh ones. If that cannot be prepared, Pi Web does not start.
node /usr/local/lib/pi-web/prepare-preview.mjs \
  /usr/local/lib/node_modules/@agegr/pi-web/.next/prerender-manifest.image.json \
  /tmp/pi-web-preview \
  /usr/local/lib/node_modules/@agegr/pi-web/.next/server/preview-props.image.json

# shellcheck source=/dev/null
source /usr/local/bin/pi-agent-env.sh

DATA_DIR="${PI_AGENT_DATA_DIR:-/data/pi-agent}"
log() { printf '[pi-web] %s\n' "$*"; }

mkdir -p "${DATA_DIR}/sessions" "${DATA_DIR}/home" "${DATA_DIR}/skills" "${DATA_DIR}/rclone"

# --- Credential file modes ----------------------------------------------------
# models.json holds the provider API key in plaintext and pi-web creates it 0644
# on a volume that is also mounted into the root ttyd terminal. Tightened on
# every boot because pi-web rewrites the file whenever the Models page is saved.
#
# This is defence in depth ONLY. It does not fix the two real problems, which
# are upstream: GET /api/models-config returns the key unredacted and
# unauthenticated, and the agent's own read tool can open the file. See README.
for f in models.json models-store.json auth.json rclone/rclone.conf; do
  [ -f "${DATA_DIR}/${f}" ] && chmod 600 "${DATA_DIR}/${f}" || true
done

# --- Skills path bridge -------------------------------------------------------
# pi-web reads skills from ${PI_CODING_AGENT_DIR}/skills, but the `skills` CLI
# (and `pi install`) writes to the agent's own home at $HOME/.pi/agent/skills.
# On the HA add-on those happen to coincide; here they do not, so an install
# succeeds and then the skill never shows up in a session. Bridge the two with
# a symlink, migrating anything already written to the wrong side.
AGENT_SKILLS_DIR="${HOME}/.pi/agent/skills"
mkdir -p "$(dirname "${AGENT_SKILLS_DIR}")"
if [ -d "${AGENT_SKILLS_DIR}" ] && [ ! -L "${AGENT_SKILLS_DIR}" ]; then
  log "migrating existing skills from ${AGENT_SKILLS_DIR} into ${DATA_DIR}/skills"
  cp -an "${AGENT_SKILLS_DIR}/." "${DATA_DIR}/skills/" 2>/dev/null || true
  rm -rf "${AGENT_SKILLS_DIR}"
fi
if [ ! -e "${AGENT_SKILLS_DIR}" ]; then
  ln -sfn "${DATA_DIR}/skills" "${AGENT_SKILLS_DIR}"
  log "skills bridged: ${AGENT_SKILLS_DIR} -> ${DATA_DIR}/skills"
fi

# --- Shared Claude/Codex runtime ---------------------------------------------
# New data volumes need the image-bundled runtime registered once before Pi Web
# loads packages. The seed respects existing package configuration and deliberate
# removal, and starts its watcher without creating a chat session or prompt.
/usr/local/bin/pi-shared-runtime-seed.sh

# The Paseo daemon of the previous container died with it and left its PID file
# on the volume; a new process here can get that PID and make the first Agent
# Connect start fail. Moved aside (never deleted) before anything starts Paseo.
node /usr/local/bin/pi-paseo-boot-pid.mjs || log "Paseo PID check needs attention"

# Seed once before package discovery. Registration and service preparation do
# not create conversations; both integrations are configured from Settings.
node /usr/local/bin/pi-paseo-seed.mjs || log "Paseo setup needs attention in Plugins"
node /usr/local/bin/pi-omnigent-seed.mjs || log "Omnigent setup needs attention in Plugins"
if omnigent_root=$(node /usr/local/bin/pi-omnigent-seed.mjs --resolve-root); then
  export PI_OMNIGENT_PLUGIN_ROOT="${omnigent_root}"
fi
export PATH="${HOME}/.local/bin:${PATH}"

# --- Video tools reset (maintenance escape hatch) -----------------------------
# Ported from the add-on's reset_video_tools option. Without it, recovering a
# half-written venv means exec'ing in and deleting the sentinel by hand — and a
# venv on NFS is exactly the thing that ends up half-written.
if [ "${RESET_VIDEO_TOOLS:-false}" = "true" ]; then
  log "RESET_VIDEO_TOOLS=true — clearing venv, playwright cache and sentinel"
  rm -rf "${DATA_DIR}/.video-tools-installed" "${DATA_DIR}/venv" "${DATA_DIR}/playwright-cache"
  log "  set it back to false once the reinstall completes, or every restart re-downloads ~720MB"
fi

# --- Timezone -----------------------------------------------------------------
# Debian defaults to UTC, which makes session timestamps and any SRT cue the
# video pipeline generates awkward for a Taipei team. Node reads TZ from the
# environment, not /etc/timezone, so both are set.
if [ -n "${TZ:-}" ]; then
  if [ -f "/usr/share/zoneinfo/${TZ}" ]; then
    ln -sf "/usr/share/zoneinfo/${TZ}" /etc/localtime
    echo "${TZ}" > /etc/timezone
    log "timezone set to ${TZ}"
  else
    log "WARNING: timezone '${TZ}' not found in /usr/share/zoneinfo — staying on UTC"
  fi
fi

# --- Video pipeline bootstrap -------------------------------------------------
# Deliberately backgrounded rather than run as an initContainer.
#
# The first-run install pulls ~720MB (Python venv + Playwright's Chromium). As
# a blocking initContainer that delays the pi-web container by 10-20 minutes on
# a cold volume, and any hiccup in the download becomes a pod that never serves
# traffic. The add-on ran it as an s6 oneshot with no dependency edge — chat
# stays usable while the video tools install behind it. Same semantics here:
# non-blocking, non-fatal, sentinel-guarded.
#
# Skipped outright on an image built with VIDEO_TOOLS=0 (the PaaS edition's
# base): it has no ffmpeg, Chromium libraries or rclone, so the bootstrap could
# only download ~720MB that nothing can use. Same guard as the Podman image.
if [ "${PI_VIDEO_TOOLS_BUILT:-1}" != "1" ]; then
  log "video pipeline skipped — image built with VIDEO_TOOLS=0 (no ffmpeg, Chromium libraries or rclone)"
elif [ "${VIDEO_PIPELINE_ENABLED:-true}" = "true" ]; then
  log "video pipeline enabled — bootstrapping in background"
  /usr/local/bin/video-tools-init.sh &
else
  log "video pipeline disabled (VIDEO_PIPELINE_ENABLED=${VIDEO_PIPELINE_ENABLED:-})"
fi

# --- pi-web runtime -----------------------------------------------------------
export PI_WEB_HOSTNAME="${PI_WEB_HOSTNAME:-127.0.0.1}"
export PI_WEB_NO_OPEN=1
export PORT="${PI_WEB_PORT:-30141}"
export LOG_LEVEL="${LOG_LEVEL:-info}"

cd "${HOME}"

log "starting pi-web on ${PI_WEB_HOSTNAME}:${PORT}"
log "  data dir : ${PI_CODING_AGENT_DIR}"
log "  home     : ${HOME}"
log "  image    : ${PI_AGENT_IMAGE_VERSION:-dev} (pi-web ${PI_WEB_VERSION:-?}, ttyd ${TTYD_VERSION:-?})"

# Same chain as the HA add-on and the Podman image. The settings gateway takes
# PORT and serves Settings → Agent Connect, Omnigent and AI 帳號 from their own
# sockets in the agent directory; everything else, WebSockets included, goes to
# Pi Web on 127.0.0.1 (PI_WEB_UPSTREAM_PORT, default 30143). It starts the
# Agent Connect launcher, which starts the Omnigent launcher, which starts Pi Web.
exec node /usr/local/lib/pi-connect/launch.mjs
