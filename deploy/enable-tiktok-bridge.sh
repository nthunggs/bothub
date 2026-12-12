#!/usr/bin/env bash
# Bật cầu nối TikTok giữa tts-agent và bot-cs bằng một khoá chung sinh ngẫu nhiên.
# Khoá chỉ ghi vào hai file .env (quyền 600), không in ra màn hình, không vào lịch sử shell.
# Chạy trên VPS: ACCOUNTS=comment:<bí danh>,shop:<bí danh> bash ~/bot-cs/deploy/enable-tiktok-bridge.sh
# Bí danh gian phải khớp bí danh token trong tts-agent và cột external_id của gian TikTok trong bot.
set -euo pipefail
BOT=~/bot-cs/.env
TTS=~/tts-agent/.env
ACCOUNTS="${ACCOUNTS:?Đặt ACCOUNTS=comment:<bí danh>,shop:<bí danh>,... trước khi chạy}"
TS=$(date -u +%Y%m%d-%H%M)

[ -f "$BOT" ] && [ -f "$TTS" ] || { echo "Thiếu file .env của bot-cs hoặc tts-agent"; exit 1; }
mkdir -p ~/bot-cs-backups && chmod 700 ~/bot-cs-backups
cp "$BOT" ~/bot-cs-backups/bot-cs.env.bak-"$TS"
cp "$TTS" ~/bot-cs-backups/tts-agent.env.bak-"$TS"
chmod 600 ~/bot-cs-backups/*.env.bak-"$TS"

set_kv() { # file key value: thay dòng có sẵn hoặc thêm cuối file
  local f="$1" k="$2" v="$3"
  if grep -q "^${k}=" "$f"; then
    awk -v k="$k" -v v="$v" 'index($0, k"=")==1{$0=k"="v} {print}' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
  else
    printf '%s=%s\n' "$k" "$v" >> "$f"
  fi
  chmod 600 "$f"
}

SECRET=$(openssl rand -hex 32)
set_kv "$BOT" BRIDGE_TIKTOK_SECRET "$SECRET"
set_kv "$TTS" BOT_BRIDGE_SECRET "$SECRET"
set_kv "$TTS" BOT_BRIDGE_ENABLED true
set_kv "$TTS" BOT_BRIDGE_ACCOUNTS "$ACCOUNTS"
# Đẩy sự kiện qua mạng docker nội bộ; gọi địa chỉ công khai từ trong container bị treo
set_kv "$TTS" BOT_BRIDGE_URL "http://bot-cs-server:3410"
unset SECRET
echo "Đã ghi khoá chung (64 ký tự) vào hai file .env; bản cũ ở ~/bot-cs-backups/*.env.bak-$TS"

(cd ~/tts-agent && docker compose up -d 2>&1 | tail -1)
(cd ~/bot-cs && docker compose up -d 2>&1 | tail -1)
echo "Xong. Báo Dev để kiểm thẻ, sản phẩm TikTok trên bot."
