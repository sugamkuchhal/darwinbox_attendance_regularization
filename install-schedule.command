#!/bin/bash
# Sets this Mac to run the automation every day at 12:00. Safe to run again.
cd "$(dirname "$0")" || exit 1
name="in.arvind.darwinbox-automation"
plist="$HOME/Library/LaunchAgents/$name.plist"
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$name</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$PWD/scheduled-run.sh</string></array>
  <key>RunAtLoad</key><true/>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>12</integer><key>Minute</key><integer>0</integer></dict>
</dict></plist>
PLIST
# Loading the schedule also starts it once. Mark today as done so that
# installing never sets off a real run.
mkdir -p logs; date +%Y-%m-%d > logs/last-success.txt
launchctl bootout "gui/$(id -u)/$name" 2>/dev/null
if launchctl bootstrap "gui/$(id -u)" "$plist" && launchctl print "gui/$(id -u)/$name" > /dev/null; then
  echo "installed $(date)" > schedule-status.txt
  echo; echo "DONE. It will run every day at 12:00, from tomorrow. You can close this window."
else
  echo "failed $(date)" > schedule-status.txt
  echo; echo "FAILED. Tell Claude: schedule failed"
fi
