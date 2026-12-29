#!/bin/bash
# Started by macOS at 12:00 and at every login (see install-schedule.command).
# Runs once a day, at or after 12:00, once the internet is there.
cd "$(dirname "$0")" || exit 1
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
export NODE_USE_SYSTEM_CA=1
mkdir -p logs
today=$(date +%Y-%m-%d)
[ "$(date +%H)" -ge 12 ] || exit 0
[ "$(cat logs/last-success.txt 2>/dev/null)" = "$today" ] && exit 0

# After waking or logging in, Wi-Fi can take a while: wait up to 10 minutes.
for _ in $(seq 1 60); do
  curl -s -o /dev/null -m 8 https://login.microsoftonline.com && break
  sleep "${NET_WAIT:-10}"
done

log="logs/$(date +%Y-%m-%d_%H%M).log"
rm -f last-result.txt
if caffeinate -i node local.js --live > "$log" 2>&1; then
  echo "$today" > logs/last-success.txt
  osascript -e 'display notification "Finished with no problems." with title "Darwinbox automation"'
else
  osascript -e 'display alert "Darwinbox automation did not finish" message "Double-click run-now.command in Claude > darwinbox-automation to try again, or ask Claude to check it." giving up after 21600' > /dev/null
fi
