#!/usr/bin/env bash
# usage: p.sh <probe[?query]> [body]   -- calls a gated spike probe on the deployed worker
U=${SPIKE_URL:-https://openbursar-spike.zhaodongz2013062-5fc.workers.dev}
PW=${SPIKE_PW:-$(cat /tmp/claude-0/-home-user/1ddcf621-f97f-5cd4-9817-bffbf458be68/scratchpad/ownerpw)}
if [ -n "$2" ]; then
  curl -s -m 90 -X POST "$U/api/spike/probe/$1" -H "x-owner-password: $PW" --data "$2"
else
  curl -s -m 90 -X POST "$U/api/spike/probe/$1" -H "x-owner-password: $PW"
fi
echo
