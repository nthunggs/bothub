#!/usr/bin/env bash
# Nhập một giá trị bí mật vào file .env mà không hiện lên màn hình, không ghi vào lịch sử shell.
# Dùng: deploy/set-secret.sh ENCRYPTION_KEY   (rồi dán giá trị, Enter)
#       deploy/set-secret.sh --generate ENCRYPTION_KEY SESSION_SECRET  (tự sinh ngẫu nhiên)
set -euo pipefail
cd "$(dirname "$0")/.."
ENV_FILE=".env"
[ -f "$ENV_FILE" ] || { cp .env.example "$ENV_FILE"; chmod 600 "$ENV_FILE"; }

set_kv() {
  local key="$1" val="$2"
  if grep -q "^${key}=" "$ENV_FILE"; then
    # thay giá trị, giữ nguyên các dòng khác
    awk -v k="$key" -v v="$val" 'BEGIN{FS=OFS="="} $1==k{$0=k"="v} {print}' "$ENV_FILE" > "$ENV_FILE.tmp"
    mv "$ENV_FILE.tmp" "$ENV_FILE"
  else
    printf '%s=%s\n' "$key" "$val" >> "$ENV_FILE"
  fi
  chmod 600 "$ENV_FILE"
  echo "Đã lưu $key (${#val} ký tự)"
}

if [ "${1:-}" = "--generate" ]; then
  shift
  for key in "$@"; do
    set_kv "$key" "$(openssl rand -base64 32 | tr -d '\n')"
  done
  exit 0
fi

key="${1:?Thiếu tên biến}"
read -r -s -p "Dán giá trị cho $key rồi Enter: " val
echo
[ -n "$val" ] || { echo "Bỏ qua, giá trị rỗng"; exit 1; }
set_kv "$key" "$val"
