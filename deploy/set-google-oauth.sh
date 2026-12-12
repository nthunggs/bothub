#!/usr/bin/env bash
# Nhập OAuth client Google (loại "Ứng dụng web") cho kênh Google Business Profile vào .env, không hiện ký tự, không ghi lịch sử shell,
# rồi khởi động lại máy chủ và worker để nhận cấu hình. Đường dự phòng: cách chính là khối "Cấu hình OAuth" trên giao diện (cấu hình giao diện được ưu tiên hơn .env).
# Chạy trên VPS trong terminal tương tác: ssh -t <vps> "cd ~/bot-cs && deploy/set-google-oauth.sh"
# Trên Google Cloud, URI chuyển hướng được phép phải là: <APP_ORIGIN>/api/channels/google/callback (vd https://bot.example.com/api/channels/google/callback)
set -euo pipefail
cd "$(dirname "$0")/.."
echo "Dán Client ID (dạng ...apps.googleusercontent.com), rồi Client secret. Ký tự không hiện ra màn hình."
deploy/set-secret.sh GOOGLE_OAUTH_CLIENT_ID
deploy/set-secret.sh GOOGLE_OAUTH_CLIENT_SECRET
docker compose up -d bot-cs-server bot-cs-worker
echo "Xong. Vào botHub → Kết nối kênh → Google Business → Nối Google Business."
