#!/usr/bin/env bash
# VERIFIER TRIAL ONLY (never merged): old image -> new image -> old image on ONE volume (pod restart each time).
set -Eeuo pipefail
OLD=$1 NEW=$2 SCENARIO=${3:-old,new,rollback}
owner="verify-upgrade-$RANDOM"
docker network create "$owner" >/dev/null; docker volume create "$owner" >/dev/null
cleanup() { set +e; docker rm -f "$owner" >/dev/null 2>&1; docker volume rm "$owner" >/dev/null; docker network rm "$owner" >/dev/null; }
trap cleanup EXIT
snapshot() { # names, modes, owners, inodes and hashes only; contents never printed
  docker run --rm --entrypoint sh --mount "type=volume,source=$owner,target=/data/pi-agent" "$OLD" -c \
    'cd /data/pi-agent && find . -xdev -type f ! -path "*/node_modules/*" ! -path "*/.cache/*" ! -path "*/logs/*" ! -name "*.log" ! -name "*.sock" ! -path "./tmp/*" -printf "%m %U %p\n" | sort -k3 > /tmp/meta; while read m u p; do printf "%s %s %s %s\n" "$(sha256sum "$p" | cut -c1-16)" "$m" "$u" "$p"; done < /tmp/meta' > "snap-$1.txt"
  echo "snapshot $1: $(wc -l < "snap-$1.txt") files"
}
probe() { docker exec "$owner" node -e 'const fs=require("fs");let p;try{const s=fs.readFileSync("/data/pi-agent/pi-paseo/daemon/paseo.pid","utf8");try{p=JSON.parse(s).pid}catch{p=parseInt(s)}}catch{};let c="none";try{c=fs.readFileSync("/proc/"+p+"/comm","utf8").trim()}catch{};console.log("pidfile pid="+p+" live-comm="+c)' | sed "s/^/$1 /"; }
phase() { # phase <name> <image>
  local name=$1 image=$2
  docker run -d --name "$owner" --network "$owner" --memory 3g --cpus 2 \
    --mount "type=volume,source=$owner,target=/data/pi-agent" \
    -e VIDEO_PIPELINE_ENABLED=false -e PI_WEB_HOSTNAME=0.0.0.0 "$image" >/dev/null
  local ip base t0; ip=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$owner\").IPAddress}}" "$owner"); base="http://$ip:30141"; t0=$(date +%s)
  until curl -fsS -o /dev/null "$base/paseo/setup"; do (( $(date +%s) - t0 < 300 )) || { echo "$name: page not ready"; exit 1; }; sleep 1; done
  docker exec "$owner" node -p '"plugin "+require("/opt/woow/pi-paseo-plugin/package.json").version'
  probe "$name before-click"
  node .github/verify-upgrade/page.mjs "$base" "$name" "page-$name.json"
  echo "$name runtime revisions in use: $(docker exec "$owner" sh -c 'cat /proc/[0-9]*/cmdline 2>/dev/null | tr "\\0" " "' | grep -o '0\.18\.1-r1-[0-9a-f]\{12\}' | sort -u | tr '\n' ' ')"
  docker exec "$owner" node -e 'const fs=require("fs");for(const f of ["/data/pi-agent/pi-paseo/supervisor-error.json","/data/pi-agent/pi-paseo/state.json"]){try{const j=JSON.parse(fs.readFileSync(f));const pick={};for(const k of ["code","errorCode","phase","lastError","reason","at","errorAt","desiredEnabled"])if(k in j)pick[k]=typeof j[k]==="object"&&j[k]?{code:j[k].code,message:String(j[k].message||"").slice(0,200)}:j[k];console.log(f,JSON.stringify(pick))}catch(e){console.log(f,"absent")}}' | sed "s/^/$name state: /"
  docker exec "$owner" sh -c 'f=/data/pi-agent/pi-paseo/daemon/.pi-paseo-owner.json; ls -li "$f" | cut -d" " -f1,2; sha256sum "$f" | cut -c1-16' | sed "s/^/$name identity: /"
  probe "$name after"
  docker logs "$owner" > "container-$name.log" 2>&1
  docker stop -t 30 "$owner" >/dev/null; docker rm "$owner" >/dev/null
  snapshot "$name"
}
prev=
IFS=, read -ra steps <<< "$SCENARIO"
for i in "${!steps[@]}"; do step=${steps[$i]}; name="$i-$step"
  case $step in old|rollback) img=$OLD;; new) img=$NEW;; esac
  phase "$name" "$img"
  if [ -n "$prev" ]; then echo "== files changed/added/removed $prev -> $name (hash mode uid path)"; diff "snap-$prev.txt" "snap-$name.txt" | grep '^[<>]' | grep -v '/shared-runtime/\|/.codex/tmp/' || echo "(none)"; fi
  prev=$name
done
grep -h '"start"' -A4 page-*.json | grep -E 'seconds|started|notice' || true
