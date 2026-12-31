#!/bin/zsh -l
set -e
cd -- "${0:A:h}"

app_url='http://127.0.0.1:47321/'
if curl --fail --silent --max-time 1 "${app_url}demo.json" -o /dev/null; then
  open "$app_url"
  exit
fi

if ! command -v node >/dev/null && [[ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]]; then
  source "${NVM_DIR:-$HOME/.nvm}/nvm.sh"
  nvm use --silent default
fi
if ! command -v node >/dev/null; then
  print '需要 Node.js 22.15 或更新版本。'
  exit 1
fi
if [[ ! -d node_modules/qrcode ]]; then
  npm ci
fi

(
  for attempt in {1..20}; do
    if curl --fail --silent --max-time 1 "${app_url}demo.json" -o /dev/null; then
      open "$app_url"
      break
    fi
    sleep 0.25
  done
) &
PORT=47321 exec npm start
