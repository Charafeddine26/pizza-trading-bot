#!/bin/zsh
set -eu
task_dir="${0:A:h}"
live_data_dir="${PIZZA_DATA_DIR:-$task_dir/.local}"
mkdir -p "$live_data_dir"
chmod 700 "$live_data_dir"
print 'User requested stop' > "$live_data_dir/STOP"
chmod 600 "$live_data_dir/STOP"
print 'Stop requested. The runner will send no new transactions after it checks this flag.'
print 'A transaction already broadcast can still complete. Check Activity in the desk.'
read '?Press Return to close.'
