#!/usr/bin/env bash
# TRIAL BRANCH ONLY: run one image in a disposable container and time Settings → Agent Connect start.
#   run.sh <label> <image> <cycles>
set -Eeuo pipefail
label=$1 image=$2 cycles=$3
owner="trial-timing-$label-$RANDOM"
cleanup() { set +e; docker logs "$owner" > "timing-$label-container.log" 2>&1; docker rm -f "$owner" >/dev/null; docker volume rm "$owner" >/dev/null; docker network rm "$owner" >/dev/null; }
trap cleanup EXIT
docker network create "$owner" >/dev/null
docker volume create "$owner" >/dev/null
docker run -d --name "$owner" --network "$owner" --memory 3g --cpus 2 \
  --mount "type=volume,source=$owner,target=/data/pi-agent" \
  -e VIDEO_PIPELINE_ENABLED=false -e PI_WEB_HOSTNAME=0.0.0.0 "$image" >/dev/null
ip=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$owner\").IPAddress}}" "$owner")
base="http://$ip:30141"
t0=$(date +%s)
until curl -fsS -o /dev/null "$base/paseo/setup"; do
  (( $(date +%s) - t0 < 300 )) || { echo "settings page not ready after 300 s"; exit 1; }
  sleep 1
done
echo "$label: settings page ready after $(( $(date +%s) - t0 )) s"
docker exec "$owner" node -p 'require("/opt/woow/pi-paseo-plugin/package.json").version+" / omnigent "+require("/opt/woow/pi-omnigent-plugin/package.json").version'
hook="docker exec $owner sh -c 'f=\$(find /data/pi-agent -name .pi-paseo-owner.json -print -quit); test -n \"\$f\"; ln \"\$f\" /data/pi-agent/.trial-owner-hardlink; ls -li \"\$f\"'"
node .github/trial-timing/start-timing.mjs "$base" "$label" "$cycles" "timing-$label.json" "$hook"
