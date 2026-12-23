#!/usr/bin/env bash
# TRIAL BRANCH ONLY (GitHub-only, never merged): restart containers on ONE volume like k3s restarts the pod on its
# PVC (each image update), and open Settings → Agent Connect in headless Chromium after every start.
#   run.sh <mode click|watch> <comma-separated steps: main|prev|new>
set -Eeuo pipefail
MODE=$1 SCENARIO=$2
owner="trial-restart-$RANDOM"
docker network create "$owner" >/dev/null; docker volume create "$owner" >/dev/null
cleanup() { set +e; docker rm -f "$owner" >/dev/null 2>&1; docker volume rm "$owner" >/dev/null; docker network rm "$owner" >/dev/null; }
trap cleanup EXIT
inspect() { # names, inode-free hashes and modes only; contents never printed
  docker exec "$owner" node -e '
    const fs=require("fs"),c=require("crypto"),d="/data/pi-agent/pi-paseo/daemon",h=f=>{try{return c.createHash("sha256").update(fs.readFileSync(d+"/"+f)).digest("hex").slice(0,16)}catch{return "absent"}};
    let pid="absent";try{pid=JSON.parse(fs.readFileSync(d+"/paseo.pid","utf8")).pid}catch{}
    let names=[];try{names=fs.readdirSync(d)}catch{}
    let st={};try{const j=JSON.parse(fs.readFileSync("/data/pi-agent/pi-paseo/state.json"));st={phase:j.phase,lastError:j.lastError&&j.lastError.code,desiredEnabled:j.desiredEnabled}}catch{}
    console.log(JSON.stringify({pidFile:pid,bootQuarantines:names.filter(n=>n.startsWith(".paseo.pid.stale-boot-")).length,pluginQuarantines:names.filter(n=>/^\.paseo\.pid\.stale-[0-9a-f]{8}-/.test(n)).length,
      identity:{owner:h(".pi-paseo-owner.json"),keypair:h("daemon-keypair.json"),serverId:h("server-id")},state:st}))'
}
IFS=, read -ra steps <<< "$SCENARIO"
for i in "${!steps[@]}"; do step=${steps[$i]}; name="$i-$step"
  case $step in main) img=$MAIN_IMAGE;; prev) img=$PREV_IMAGE;; new) img=$NEW_IMAGE;; *) echo "unknown step $step"; exit 2;; esac
  t0=$(date +%s%3N)
  docker run -d --name "$owner" --network "$owner" --memory 3g --cpus 2 \
    --mount "type=volume,source=$owner,target=/data/pi-agent" \
    -e VIDEO_PIPELINE_ENABLED=false -e PI_WEB_HOSTNAME=0.0.0.0 "$img" >/dev/null
  ip=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$owner\").IPAddress}}" "$owner"); base="http://$ip:30141"
  until curl -fsS -o /dev/null "$base/paseo/setup"; do (( $(date +%s%3N) - t0 < 300000 )) || { echo "$name: page not ready"; exit 1; }; sleep 0.5; done
  echo "$name: page ready after $(( $(date +%s%3N) - t0 )) ms; plugin $(docker exec "$owner" node -p 'require("/opt/woow/pi-paseo-plugin/package.json").version')"
  echo "$name boot: $(docker logs "$owner" 2>&1 | grep -F '[pi-paseo]' | grep -i 'PID' || echo '(no boot PID line)')"
  echo "$name before: $(inspect)"
  node .github/trial-restart/page.mjs "$base" "$name" "page-$name.json" "$MODE" "$t0"
  echo "$name after: $(inspect)"
  docker logs "$owner" > "container-$name.log" 2>&1
  docker stop -t 30 "$owner" >/dev/null; docker rm "$owner" >/dev/null
done
