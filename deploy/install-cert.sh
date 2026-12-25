#!/usr/bin/env bash
set -euo pipefail
DEST=/etc/letsencrypt/live/api.anbanhealth.top
SRC=/home/ubuntu/anban-ai/deploy/certs
CRT=${1:-$(find "$SRC" -maxdepth 1 -name '*.crt' -o -name '*.pem' | head -n 1)}
KEY=${2:-$(find "$SRC" -maxdepth 1 -name '*.key' | head -n 1)}
if [[ -z "$CRT" || ! -f "$CRT" || -z "$KEY" || ! -f "$KEY" ]]; then
  echo "用法: $0 <Nginx证书.crt> <Nginx私钥.key>" >&2
  echo "或先将腾讯云下载的 bundle.crt 与 .key 放入 $SRC" >&2
  exit 1
fi
sudo mkdir -p "$DEST"
sudo cp "$CRT" "$DEST/fullchain.pem"
sudo cp "$KEY" "$DEST/privkey.pem"
sudo chown root:root "$DEST/fullchain.pem" "$DEST/privkey.pem"
sudo chmod 644 "$DEST/fullchain.pem"
sudo chmod 600 "$DEST/privkey.pem"
openssl x509 -in "$DEST/fullchain.pem" -noout -subject -issuer -dates
sudo nginx -t
sudo systemctl reload nginx
if [[ "$KEY" == "$SRC"/* ]]; then
  find "$SRC" -maxdepth 1 -type f \( -name '*.key' -o -name '*.crt' -o -name '*.pem' \) -delete
fi
echo "正式证书已安装并重载 Nginx"
