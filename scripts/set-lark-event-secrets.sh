#!/bin/bash
# Đặt mã nhận sự kiện Lark cho botHub trên máy chủ, không hiện mã lên màn hình, không ghi ra file nào khác.
# Người chạy: người quản trị máy chủ, sau khi bật sự kiện nhận tin trong app Lark của botHub.
#   - Verification Token: Lark Developer Console › app › Events & Callbacks › Encryption strategy
#   - Encrypt Key: cùng chỗ; để trống nếu không bật mã hoá
# Chạy: bash scripts/set-lark-event-secrets.sh
set -u
HOST=${HOST:-bothub-vps}
printf 'Verification Token (dan Cmd+V roi Enter, khong hien chu): '
IFS= read -r -s TOKEN; echo
printf 'Encrypt Key (de trong neu khong bat ma hoa, Enter): '
IFS= read -r -s KEY; echo
# Bỏ dấu cách, xuống dòng thừa ở hai đầu (hay dính khi chép từ trang Lark)
TOKEN=$(printf '%s' "$TOKEN" | tr -d '[:space:]'); KEY=$(printf '%s' "$KEY" | tr -d '[:space:]')
[ -n "$TOKEN" ] || { echo "Chua nhap Verification Token, dung."; exit 1; }
echo "Da nhan: token ${#TOKEN} ky tu, key ${#KEY} ky tu (Verification Token cua Lark thuong 32 ky tu)"
# Gửi hai giá trị qua stdin của ssh; phía máy chủ ghi đè dòng cũ hoặc thêm mới trong ~/bot-cs/.env (sao lưu .env trước)
printf '%s\n%s\n' "$TOKEN" "$KEY" | ssh -o RequestTTY=no "$HOST" 'set -e
cd ~/bot-cs
IFS= read -r T; IFS= read -r K
cp -p .env ".env.bak-$(date +%Y%m%d-%H%M)"
setv() { grep -v "^$1=" .env > .env.tmp || true; printf "%s=%s\n" "$1" "$2" >> .env.tmp; cat .env.tmp > .env; rm -f .env.tmp; }
setv LARK_EVENT_VERIFICATION_TOKEN "$T"
setv LARK_EVENT_ENCRYPT_KEY "$K"
unset T K
docker compose up -d --no-build --force-recreate bot-cs-server >/dev/null 2>&1
for i in $(seq 1 40); do docker exec bot-cs-server wget -qO- http://127.0.0.1:3410/healthz >/dev/null 2>&1 && break; sleep 3; done
echo "da ghi 2 dong vao .env (co sao luu), da khoi dong lai bot-cs-server"'
RC=$?
unset TOKEN KEY
[ $RC -eq 0 ] || { echo "LOI (ma $RC)"; exit $RC; }
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{"type":"url_verification","challenge":"thu"}' https://bot.example.com/api/lark/events)
echo "Kiem dia chi nhan su kien: ma $CODE (404 = chua nhan ma; 200/400/401 = dia chi da bat, Lark tu xac minh khi luu Request URL)"
