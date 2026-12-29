#!/bin/bash
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
export NODE_USE_SYSTEM_CA=1 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
mkdir -p logs
if [ ! -d node_modules/playwright ] || [ ! -d node_modules/nodemailer ]; then
  echo "Setting up (first time only)..."
  npm install --no-package-lock --no-audit --no-fund > logs/setup.log 2>&1
  [ -d node_modules/playwright ] || { tail -5 logs/setup.log; echo "SETUP FAILED. Tell Claude: setup failed"; exit 1; }
fi
rm -f last-result.txt
node local.js --live 2>&1 | tee logs/last-run.log
echo
[ -f last-result.txt ] && echo "DONE. Tell Claude: done" || echo "FAILED. Tell Claude: failed"
