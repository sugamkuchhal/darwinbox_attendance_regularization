#!/bin/bash
# Started by macOS every day at 12:00 (see install-schedule.command).
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
export NODE_USE_SYSTEM_CA=1
mkdir -p logs
log="logs/$(date +%Y-%m-%d_%H%M).log"
rm -f last-result.txt
if /usr/bin/caffeinate -i node local.js --live > "$log" 2>&1; then
  /usr/bin/osascript -e 'display notification "Finished with no problems." with title "Darwinbox automation"'
else
  /usr/bin/osascript -e 'display alert "Darwinbox automation did not finish" message "Open last-result.txt in Claude > darwinbox-automation, or ask Claude to check it." giving up after 21600' > /dev/null
fi
