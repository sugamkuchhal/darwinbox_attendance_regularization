#!/bin/bash
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
echo "Follow the pop-up boxes. Ignore this window."
node setup-login.js || { echo "SETUP NOT FINISHED. Tell Claude: setup failed"; exit 1; }
exec ./look-only.command
