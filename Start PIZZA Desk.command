#!/bin/zsh
set -eu
task_dir="${0:A:h}"
cd "$task_dir"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  print 'Node.js is required. Install Node.js 22 or newer, then open this launcher again.'
  read '?Press Return to close.'
  exit 1
fi
if [[ ! -d node_modules/ethers ]]; then
  print 'Preparing the local desk…'
  npm ci
fi
desk_port="${PIZZA_PORT:-4317}"
desk_url="http://127.0.0.1:$desk_port"
if /usr/bin/curl -fsS --max-time 2 "$desk_url/api/state" >/dev/null 2>&1; then
  /usr/bin/open "$desk_url"
  exit 0
fi
node src/server.mjs &
desk_pid=$!
trap 'kill "$desk_pid" 2>/dev/null || true' EXIT INT TERM
for desk_attempt in {1..50}; do
  if /usr/bin/curl -fsS --max-time 1 "$desk_url/api/state" >/dev/null 2>&1; then
    /usr/bin/open "$desk_url"
    break
  fi
  sleep 0.2
done
wait "$desk_pid"
