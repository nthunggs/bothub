# Cài botHub (bot-cs) lên máy chủ

Các lệnh dưới đây dùng bí danh SSH `bothub-vps` cho máy chủ; đổi thành máy của bạn. Nên làm ngoài giờ làm việc: bước 4 khởi động lại Caddy, các trang khác trên cùng máy chập chờn vài giây.

## 0. Kiểm máy
```bash
ssh bothub-vps 'free -m; df -h /; docker ps --format "{{.Names}}" | wc -l'
```
Cần còn ≥ 1 GB RAM trống và ≥ 5 GB đĩa. Bot dùng ~450 MB RAM (3 container).

## 1. Đưa code lên
```bash
ssh bothub-vps
git clone <địa chỉ repo> ~/bot-cs   # hoặc rsync từ máy làm việc, không kèm .env, data/
cd ~/bot-cs
```

## 2. Secret (dán trực tiếp trên máy chủ, không qua git)
```bash
cp .env.example .env && chmod 600 .env
deploy/set-secret.sh --generate ENCRYPTION_KEY SESSION_SECRET
deploy/set-secret.sh ADMIN_PASSWORD
mkdir -p data && openssl rand -base64 24 | tr -d '\n' > data/db_password.txt && chmod 600 data/db_password.txt
# Sửa DATABASE_URL trong .env cho khớp mật khẩu DB:
#   postgres://botcs:<mật khẩu trong data/db_password.txt>@bot-cs-db:5432/botcs
# APP_ORIGIN=https://bot.example.com
```
Khoá Claude, khoá Sapo/POSCake: nhập trên trang quản trị sau khi chạy.

## 3. DNS
Tạo bản ghi A cho tên miền của bản cài (ví dụ `bot.example.com`) trỏ về địa chỉ IP của máy chủ.

## 4. Caddy
Thêm khối trong `deploy/Caddyfile.snippet` (đổi tên miền cho đúng) vào Caddyfile của reverse proxy trên máy chủ. Sao lưu Caddyfile trước khi sửa, ghi đè giữ inode (`cat new > Caddyfile`) rồi reload. Chứng chỉ HTTPS do Caddy tự cấp; trang trả 502 tới khi container `bot-cs-server` chạy trong mạng Docker của Caddy. Tên mạng đó đặt ở biến `PROXY_NETWORK` trong `.env` (mặc định `caddy_internal`).

## 5. Chạy
```bash
docker compose build
docker compose up -d bot-cs-db
sleep 5
docker compose run --rm bot-cs-server node dist/db/migrate.js
docker compose run --rm bot-cs-server npx tsx src/db/seed-kb.ts gymplaza
docker compose up -d
curl -s https://bot.example.com/healthz
```

## 6. Sau khi chạy
- Đăng nhập `https://bot.example.com/admin` bằng ADMIN_USERNAME / ADMIN_PASSWORD, đổi mật khẩu.
- Cài đặt → Agent AI → Kết nối AI → thêm Claude API (khoá có hạn mức tiền trên Anthropic).
- Chạy bộ chấm: `docker compose exec bot-cs-worker npx tsx eval/run-eval.ts --provider <id> --save` (eval/cases.jsonl phải có trong image hoặc mount vào). Đạt mới bật được.
- Kết nối → chọn nền tảng → nối gian (Meta, Shopee, TikTok Shop, Zalo…; xem `docs/ban-giao.md`).
- Bật gian, Inbox = Nháp, Comment = Nháp. Gửi 1 tin thử từ tài khoản khách thử, kiểm hội thoại vào hộp thư và có nháp của bot ở khung soạn.

## 7. Sao lưu và cảnh báo
```bash
(crontab -l; echo "30 3 * * * $HOME/bot-cs/deploy/backup.sh >> $HOME/bot-cs/data/backup.log 2>&1") | crontab -
```
vps-monitor: thêm `https://bot.example.com/healthz` (mong `ok: true`, `queued` < 50). Cảnh báo Lark: điền `LARK_ALERT_WEBHOOK` trong .env, server gửi khi mất kết nối page, lỗi AI liên tiếp, tiền AI tới 80%. Worker (khách chờ nhân viên, máy chủ không trả lời) gửi tin riêng cho người có `LARK_ALERT_OPEN_ID` qua app Lark (`LARK_APP_ID`/`LARK_APP_SECRET`), lỗi hoặc chưa đặt thì dùng webhook; chạy `npm run lark:alert-test` trong container để thử. Bật/tắt từng loại cảnh báo, người nhận và bot gửi (tin riêng từ bot của app Lark, hoặc bot của một nhóm qua webhook) sửa ở Cài đặt bot → Cảnh báo và báo cáo → Cảnh báo Lark, có hiệu lực trong một phút, không cần khởi động lại; các biến `LARK_ALERT_*` trong .env chỉ là giá trị ban đầu. Cảnh báo khách chờ nhân viên mặc định tắt, chỉ còn cảnh báo máy chủ không trả lời. Khi bật, worker gửi lúc hội thoại chờ quá ngưỡng `inbox_wait_minutes` (Cài đặt bot → Cảnh báo và báo cáo → Khách chờ nhân viên, mặc định 15 phút; mỗi hội thoại một tin, tối đa 5 tin mỗi phút, không báo bù hội thoại đã chờ quá 120 phút).

## Đăng nhập qua hub (từ 01/12/2026)
- Tuỳ chọn. Nhân viên vào bot từ hub của công ty bằng vé ký số (`GET /auth/hub?ticket=…`), phiên 1 giờ rồi tự xin vé mới. Địa chỉ hub nhập ở Connect → Hub đăng nhập (hoặc biến `HUB_ORIGIN`); để trống thì không có đăng nhập qua hub.
- Đăng nhập mật khẩu chỉ cho tài khoản cứu hộ (`users.allow_password`) và bản demo (`DEMO_MODE=true`).
- Thứ tự cài: sao lưu DB bot → cài bot (migration 005–008 chạy bằng `node dist/db/migrate.js`; 007 chỉ thêm bảng mẫu, nhãn và 3 cột ghi chú; 008 chỉ nới ràng buộc kênh cho gian Zalo; không cái nào sửa dữ liệu cũ) → đặt ký hiệu (`pages.code`) cho từng gian trùng ký hiệu ở hub → cài hub → Quản trị đặt lối vào bot ở hub (`PATCH /api/admin/apps/bot`, `ticket_url` = `https://bot.example.com/auth/hub`).

## Quay lui
```bash
docker compose down
# bỏ khối bot.example.com khỏi Caddyfile, reload
```
Dữ liệu ở `data/pg` giữ nguyên; muốn xoá sạch thì chỉ làm sau khi chủ hệ thống đồng ý.

## Cầu nối Zalo qua zalo-agent (từ 02/12/2026)
zalo-agent đã chạy trên VPS từ 22:30 ngày 02/12 (container `zalo-agent`, cổng 3397, sau `https://bot.example.com/zalo`), cầu nối đang tắt. Khi cài bản bot-cs có migration 008:
1. **Giữ khối Caddy của Zalo.** `~/caddy/Caddyfile`, khối `bot.example.com` đã có `handle @zalo` (cho `/zalo/webhooks/*`, `/zalo/auth/*`, `/zalo/admin*`, `/zalo/health`) đứng trước `handle { reverse_proxy bot-cs-server:3410 }`. Sửa Caddyfile thì sửa tại chỗ, không `mv` file mới đè lên (file mount theo inode). Bản trước khi thêm: `~/zalo-agent-backups/Caddyfile.bak-20261202-1529`.
2. **Khoá cầu nối:** chép ngay trên VPS từ dòng `BOT_BRIDGE_SECRET` của `~/zalo-agent/.env` sang `BRIDGE_ZALO_SECRET` trong `.env` của bot, không in ra màn hình. `BRIDGE_ZALO_URL=http://zalo-agent:3397`.
3. **Thêm gian** ở trang Kênh (hoặc `POST /api/channels/bridge-pages`): `source=zalo_oa`, `account=oa_gymplaza`; `source=zalo_personal`, `account=zalo_spl`. Đặt ký hiệu gian trùng hub (`ZL·…`, `ZC·…`).
4. **Bật cầu nối** ở zalo-agent (`BOT_BRIDGE_ENABLED=true`) sau khi bot đã nhận được `/hooks/zalo_oa`, `/hooks/zalo_personal`; việc bật cần duyệt.

## Gửi ảnh, tệp trong hội thoại (từ 02/12/2026)
- Tệp lưu trong volume `bot-cs-uploads` (`/app/data/uploads`), chỉ server dùng. Sao lưu cùng DB nếu cần giữ lịch sử tệp đã gửi.
- Facebook Messenger gửi thật (tải thẳng lên Send API). Instagram, bình luận và các nguồn cầu nối báo "Kênh này chưa nhận ảnh, tệp" cho tới khi bật.
- Bật cho nguồn cầu nối khi app sàn/Zalo đã nhận trường `attachments` (phụ lục hợp đồng cầu nối 02/12): đặt `BRIDGE_ATTACHMENTS=shopee,tiktok_shop` (ví dụ) trong `.env` rồi khởi động lại server. Cầu nối tải tệp qua `/files/out/:id` có chữ ký 10 phút.
- Ảnh và tệp (pdf, docx, xlsx, pptx, txt, csv) nhân viên gửi chỉ nằm tạm trên máy chủ: mỗi ngày lúc 00:00 giờ Việt Nam (tiến trình server), tệp của tin đã gửi thành công mà nền tảng đã lưu thì khung chat chuyển sang tệp của nền tảng và tệp bị xoá. Tệp không phải ảnh chỉ đổi ở Messenger (`facebook`); Shopee, TikTok Shop giữ nguyên. Tệp không phải ảnh sau khi đổi mở bằng link của nền tảng (không cần đăng nhập botHub; botHub xin link mới từ Meta rồi chuyển hướng, không giữ nội dung tệp). Mặc định không xoá gì; bật từng nguồn bằng `PLATFORM_IMAGE_SOURCES=shopee,facebook` (đủ: `shopee`, `tiktok_shop`, `facebook`) rồi khởi động lại server. Xem trước, không sửa gì: `docker exec bot-cs-server node dist/scripts/platform-image-sweep.js` (in số tệp sẽ đổi và số giữ lại theo lý do, theo nguồn, kèm riêng số tệp không phải ảnh); chạy thật ngay: thêm `--apply` cuối lệnh (chỉ nguồn đã bật). Chạy lại không làm gì thêm. Link ảnh Messenger hết hạn sau 30 ngày được xin lại từ Meta khi nhân viên mở ảnh; link tệp được xin lại mỗi lần nhân viên mở tệp. Công tắc cho người dùng nằm ở Cài đặt → Cài đặt chung → "Ảnh và tệp trên máy chủ" (chỉ Quản trị, theo từng nền tảng); đã lưu ở đó thì biến môi trường không còn tác dụng. Bật giữa ngày thì lượt xoá đầu tiên là 00:00 kế tiếp. Zalo OA (`zalo_oa`, chỉ ảnh): địa chỉ ảnh lấy bằng cách hỏi cầu nối lịch sử hội thoại theo mã tin (Zalo chỉ cho đọc lại 40 tin gần nhất của hội thoại; tin đã trôi quá thì giữ tệp).
- Giới hạn: ảnh jpg/png/webp/gif ≤ 8 MB; tệp pdf, doc(x), xls(x), ppt(x), txt, csv ≤ 25 MB; tối đa 10 mục mỗi lần.

## WhatsApp Business (từ 03/12/2026)
Số đang dùng **app WhatsApp Business** trên điện thoại nên nối theo **chế độ dùng song song (coexistence)**: điện thoại vẫn dùng app như cũ, bot nhận tin qua Cloud API, tin nhân viên gõ trên điện thoại dội về hộp thư (bot nhường nhân viên), lịch sử 6 tháng đồng bộ về. Không cần migration; dùng chung app Meta, webhook `/hooks/meta`.

**Biến môi trường:** `META_WA_CONFIG_ID` = `config_id` của cấu hình Embedded Signup (bước 2 bên dưới). Trống thì nút "Nối WhatsApp Business" ở trang Kết nối bị tắt, ghi "Chờ cấu hình trên Meta". Đặt xong khởi động lại server.

**Bên Meta (quản trị app Meta làm, trên app chính và tài khoản WhatsApp Business của doanh nghiệp):**
1. App → Add use case → **WhatsApp** ("Connect with customers through WhatsApp"). Xác minh doanh nghiệp (Business Verification) và duyệt quyền `whatsapp_business_management`, `whatsapp_business_messaging` ở chế độ Live (trong lúc chờ duyệt thì tài khoản có vai trò trong app vẫn thử được).
2. Facebook Login for Business → **Configurations** → Create → loại **WhatsApp Embedded Signup**, bật tuỳ chọn cho phép nối tài khoản đang dùng app WhatsApp Business (dùng song song). Quyền: `whatsapp_business_management`, `whatsapp_business_messaging`. Chép `config_id` vào `META_WA_CONFIG_ID`.
3. Webhooks → object **WhatsApp Business Account** → Callback URL `https://bot.example.com/hooks/meta`, Verify Token = `META_VERIFY_TOKEN` (cùng token đã dùng cho Facebook/Instagram) → Subscribe các field: `messages`, `smb_message_echoes`, `history`, `smb_app_state_sync`.
4. App Settings → Basic → thêm `bot.example.com` vào App Domains và Valid domains cho JS SDK (Facebook Login → Settings: bật Login with the JavaScript SDK, Allowed Domains for the JavaScript SDK = `https://bot.example.com`).
5. Điện thoại: app WhatsApp Business bản mới nhất, số đã dùng ít nhất 7 ngày; khi nối, chọn chia sẻ lịch sử (nếu từ chối thì không đồng bộ lại được).

**Nối số:** Quản trị vào Kết nối kênh → thẻ WhatsApp Business → "Nối WhatsApp Business (dùng song song app trên điện thoại)" → đăng nhập Facebook, chọn số, quét mã QR bằng app WhatsApp Business trên điện thoại. Máy chủ đổi mã lấy token doanh nghiệp (lưu mã hoá như token page), đăng ký webhook cho WABA, xin đồng bộ lịch sử và danh bạ, tạo gian (đang tắt, chế độ Tắt). Gắn bot, đặt ký hiệu `WA·…`, rồi bật chế độ ở bảng gian. Nối lại thì bấm cùng nút, chỉ làm mới token.

### Nối bằng token người dùng hệ thống (không qua cửa sổ đăng ký nhúng)
Dùng khi số nằm trong tài khoản WhatsApp của **chính doanh nghiệp sở hữu app Meta**: không cần Meta duyệt quyền nâng cao cho app. Nút **"Nối WhatsApp bằng token"** trên thẻ WhatsApp Business của trang Kết nối, chỉ Quản trị thấy. Không cần biến môi trường mới.

**Chuẩn bị trên Meta (làm một lần cho mỗi doanh nghiệp):**
1. Cài đặt doanh nghiệp (business.facebook.com/settings) → Người dùng → **Người dùng hệ thống** → Thêm (vai trò Quản trị viên).
2. Chọn người dùng hệ thống đó → **Gán tài sản** → Tài khoản WhatsApp → chọn tài khoản chứa số cần nối → bật Toàn quyền. Gán thêm tài sản **Ứng dụng**: đúng app Meta đang nối với botHub.
3. **Tạo token** → chọn đúng app đó → thời hạn "Không bao giờ" (hoặc 60 ngày) → tích `whatsapp_business_management` và `whatsapp_business_messaging` → chép token.
4. App đó phải có webhook WhatsApp trỏ về botHub (mục Webhooks ở trên: object WhatsApp Business Account, Callback URL `<APP_ORIGIN>/hooks/meta`). botHub kiểm điều này trước khi nối.

**Nối trên botHub:** dán token → **Kiểm tra token** → botHub hiện app của token, hạn dùng, quyền còn thiếu, các tài khoản WhatsApp và từng số kèm trạng thái → **Thêm gian** ở số cần nối. Meta không liệt kê tài khoản nào thì nhập mã tài khoản WhatsApp Business (dãy số ở Trình quản lý WhatsApp). Gian mới ở trạng thái tắt như mọi gian mới. Token lưu mã hoá ở `channel_credentials`, không hiện lại, không ghi nhật ký; đổi token thì mở lại hộp, dán token mới, bấm "Dùng token này".

**Trạng thái số và việc phải làm:**
- *Đang chạy trên Cloud API*: nối xong nhận và gửi tin được ngay.
- *Chưa đăng ký lên Cloud API*: nối được nhưng chưa nhận, gửi được. Bấm **"Đăng ký số…"** (chỉ hiện sau khi đã có gian), tự gõ PIN 6 số và tích xác nhận. PIN là PIN xác minh hai bước của số; số chưa bật thì PIN này thành PIN mới. **Đăng ký bằng lệnh này thì số không còn dùng được trên app WhatsApp Business ở điện thoại**; muốn dùng song song phải nối qua cửa sổ đăng ký nhúng (cần Meta duyệt quyền). botHub không tự gọi lệnh đăng ký ở bất kỳ bước nào khác.
- *Chưa xác minh số*: xác minh bằng mã SMS/cuộc gọi trong Trình quản lý WhatsApp trước.
- *On-Premises* hoặc *bị Meta hạn chế*: xử lý trên Meta trước, botHub không nối.

**Lỗi hay gặp:** "token được tạo cho app Meta khác" = lúc tạo token chọn sai app; "thiếu quyền" = chưa tích đủ hai quyền hoặc người dùng hệ thống chưa được gán tài khoản WhatsApp; "app chưa bật webhook WhatsApp" = làm bước 4. Lệnh: `POST /api/channels/whatsapp/token/inspect`, `/whatsapp/token/connect`, `GET /api/channels/pages/:id/whatsapp-status`, `POST /api/channels/pages/:id/whatsapp-register` (mã ở `src/channels/whatsapp/token-connect.ts`).

**Chưa kiểm với Meta thật (08/12/2026):** toàn bộ luồng mới chạy với Graph giả trong test; phương thức thanh toán của tài khoản WhatsApp theo tài liệu giá của Meta chỉ cần khi gửi tin mẫu ngoài 24 giờ (botHub chưa gửi tin mẫu), chưa xác nhận trên tài khoản thật.


**CSP:** khi `META_WA_CONFIG_ID` có giá trị, trang `/admin` được nới tối thiểu: `script-src` thêm `https://connect.facebook.net`; `frame-src https://www.facebook.com https://web.facebook.com https://staticxx.facebook.com`; `connect-src` thêm `https://www.facebook.com https://graph.facebook.com`. Trống thì CSP như cũ.

**Giới hạn cần biết:**
- Chỉ nhắn tự do trong 24 giờ kể từ tin khách cuối. Quá hạn: hộp thư báo "Quá 24 giờ, WhatsApp chỉ cho gửi tin mẫu (chưa hỗ trợ)"; bot chỉ soạn nháp. Chưa gửi tin mẫu chủ động.
- Gửi ảnh jpeg/png ≤ 5 MB dạng ảnh; ảnh khác và tệp gửi dạng tệp. Ảnh khách tải qua media id bằng token khi nhân viên mở, không lưu địa chỉ.
- Tin lịch sử đồng bộ chỉ lưu, không kích bot, không tính chưa đọc. Webhook `history` có thể lớn; server nhận tối đa 1 MB mỗi lần, quá thì 413 và Meta gửi lại, nếu thấy thiếu lịch sử thì kiểm log `413` ở `/hooks/meta`.
- Bước xin đồng bộ (`POST /{phone_number_id}/smb_app_data`) chạy một lần lúc nối, lỗi chỉ cảnh báo; phải làm trong 24 giờ sau khi nối.

## Nhận biết khách đến từ quảng cáo (từ 03/12/2026)

Không cần migration (dùng cột `conversations.source_ref`). Hộp thư ghi nguồn khi khách bấm quảng cáo Click-to-Messenger, Click-to-Instagram Direct hoặc Click-to-WhatsApp; hội thoại có viên "QC", khối "Nguồn" ở cột phải, dải "Khách đến từ quảng cáo" đầu khung chat và bộ lọc "Nguồn quảng cáo".

**Webhook cần bật (Meta app, một lần):**
- Object **Page**: thêm field `messaging_referrals` (cạnh `messages`, `message_echoes`, `messaging_postbacks`, `feed`). đã bật cấp app ngày 03/12.
- Từng page: đăng ký lại `subscribed_apps` với `messaging_referrals`. Page nối mới tự có (`PAGE_WEBHOOK_FIELDS` trong `src/channels/meta/graph.ts`). Page đã nối trước đó chạy một lần trong container: `npm run meta:resubscribe-pages` (in số page thành công, lỗi kèm tên page, không in token; thoát mã 1 nếu có page lỗi).
- Instagram: dùng field `messages` sẵn có (referral đi kèm tin), không cần thêm.
- WhatsApp: field `messages` sẵn có (referral nằm trong tin đầu), không cần thêm.

**Giới hạn:**
- Ảnh quảng cáo xem qua máy chủ bot (`/api/pk/conversation/conversations/:id/ad-photo`), chỉ tải từ CDN Meta trong danh sách cho phép.
- Bình luận Facebook (`feed`): chỉ ghi nguồn khi payload có `ad_id` hoặc bài có `post.promotion_status` đang chạy; chưa gọi thêm Graph để tra quảng cáo (chưa hỗ trợ).
- WhatsApp `source_type: post` ghi là bài viết, không tính quảng cáo. Mã theo dõi `ctwa_clid` không lưu.
- Shopee, TikTok Shop, Zalo: app nguồn không gửi thông tin quảng cáo nên chưa nhận biết được.

## Migration 027 (hai app Meta, 03/12/2026): chỉ đi tới
- Cài theo thứ tự thường: `docker compose up -d --build` (mã mới) rồi `npm run migrate`. Mã cũ (trước 027) dùng `ON CONFLICT (kind, account_id)`, nên chạy mã cũ trên DB đã có 027 thì nối Meta/WhatsApp lỗi 42P10.
- Quay lui mã về trước 027 thì phải hạ DB trước (sao lưu trước khi chạy):
```sql
BEGIN;
DELETE FROM channel_credentials WHERE meta_app_id IS NOT NULL;   -- token của app mới
ALTER TABLE channel_credentials DROP CONSTRAINT IF EXISTS channel_credentials_kind_account_app_key;
ALTER TABLE channel_credentials ADD CONSTRAINT channel_credentials_kind_account_id_key UNIQUE (kind, account_id);
ALTER TABLE channel_credentials DROP COLUMN meta_app_id;
ALTER TABLE pages DROP COLUMN meta_app_id;
DELETE FROM schema_migrations WHERE name = '027_meta_two_apps.sql';
COMMIT;
```
  Tên ràng buộc mới xem trong `db/migrations/027_meta_two_apps.sql` trước khi chạy.

## Migration 029 (bot tư vấn và tạo đơn, 03/12/2026): chạy TRƯỚC khi khởi động mã mới
- Mã mới đọc `pages.order_bot` (mọi sự kiện, cả Pancake lẫn hộp thư) và ghi `turns.tool_calls`. Khởi động mã mới trên DB chưa có 029 thì mọi sự kiện lỗi `column ... does not exist`, hết lượt thử thì khách không được bot trả lời.
- 029 chỉ thêm (cột có giá trị mặc định, bảng mới, `IF NOT EXISTS`), không sửa dữ liệu cũ; mã cũ chạy bình thường trên DB đã có 029. Vì vậy thứ tự là:
  1. Sao lưu DB.
  2. Chạy 029 bằng psql trong container DB, rồi ghi dấu đã chạy để `migrate.js` không chạy lại:
     ```bash
     docker cp db/migrations/029_order_bot.sql bot-cs-db:/tmp/029_order_bot.sql
     docker exec -i bot-cs-db sh -c 'psql -v ON_ERROR_STOP=1 -1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f /tmp/029_order_bot.sql'
     docker exec -i bot-cs-db sh -c "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -c \"INSERT INTO schema_migrations (name) VALUES ('029_order_bot.sql') ON CONFLICT DO NOTHING\""
     ```
  3. Mới `docker compose up -d --build` (mã mới).
- Bật thử: Quản trị bật cờ "Bot tư vấn và tạo đơn" ở một gian Facebook và chọn kho Sapo (README, mục "Bot tư vấn và tạo đơn"). Cờ tắt thì bot chạy như cũ.
- Quay lui mã: không cần hạ DB. Bỏ hẳn tính năng thì (sao lưu trước): `DROP TABLE draft_order_lines, draft_orders, bot_cart_items, bot_seen_products; ALTER TABLE pages DROP COLUMN order_bot, DROP COLUMN sapo_location_id; ALTER TABLE turns DROP COLUMN tool_calls; DELETE FROM schema_migrations WHERE name='029_order_bot.sql';`

## Migration 030 (bot tra trạng thái đơn, 03/12/2026): chạy TRƯỚC khi khởi động mã mới
- 030 chỉ thêm bảng `bot_order_lookup_failures` (đếm lần khách tra đơn không khớp để chặn dò đoán). Mã mới ghi và đọc bảng này khi bot tra đơn; mã cũ không đụng tới, chạy được trên DB đã có 030.
- Thứ tự như 029: sao lưu DB → chạy 030 bằng psql trong `bot-cs-db` (`-v ON_ERROR_STOP=1 -1 -f`) rồi ghi `INSERT INTO schema_migrations (name) VALUES ('030_order_lookup_failures.sql') ON CONFLICT DO NOTHING` → `docker compose up -d --build`.
- Bỏ tính năng: `DROP TABLE bot_order_lookup_failures; DELETE FROM schema_migrations WHERE name='030_order_lookup_failures.sql';`

## Migration 031 (nguồn gốc hàng, 04/12/2026): chạy TRƯỚC khi khởi động mã mới
- 031 chỉ thêm bảng `product_origins` (danh sách sản phẩm xách tay / tem phụ theo bot, Quản trị tải ở Cài đặt bot → Bot → Bot và nguồn giá → Nguồn gốc hàng). Mã mới đọc bảng này khi bot tìm sản phẩm; mã cũ không đụng tới.
- Thứ tự như 030: sao lưu DB → chạy 031 bằng psql trong `bot-cs-db` (`-v ON_ERROR_STOP=1 -f`) rồi ghi `INSERT INTO schema_migrations (name) VALUES ('031_product_origins.sql') ON CONFLICT DO NOTHING` → `docker compose up -d --build`.
- Bỏ tính năng: quay về ảnh `rollback-*` rồi `DROP TABLE product_origins; DELETE FROM schema_migrations WHERE name='031_product_origins.sql';`

## Migration 032 (mọi lần khách bấm quảng cáo, 04/12/2026): chạy TRƯỚC khi khởi động mã mới
- 032 thêm bảng `conversation_ad_touches` và điền ngược từ tin đầu có `ad_id` và `conversations.source_ref`. Mã mới ghi mỗi lần khách bấm quảng cáo; mã cũ không đụng tới.
- Thứ tự như 031: sao lưu DB → chạy 032 bằng psql trong `bot-cs-db` (`-v ON_ERROR_STOP=1 -f`) → `INSERT INTO schema_migrations (name) VALUES ('032_conversation_ad_touches.sql') ON CONFLICT DO NOTHING` → `docker compose up -d --build`.
- Báo cáo đơn chat theo quảng cáo: `docker exec -w /app bot-cs-server npx tsx eval/ad-orders.ts --from YYYY-MM-DD --to YYYY-MM-DD` (ngày Việt Nam).
- Bỏ tính năng: quay về ảnh `rollback-*` rồi `DROP TABLE conversation_ad_touches; DELETE FROM schema_migrations WHERE name='032_conversation_ad_touches.sql';`

## Migration 033 (nhân viên tạo đơn Sapo, phân quyền theo kho, 05/12/2026): chạy TRƯỚC khi khởi động mã mới
- 033 thêm 4 cột `users.sapo_*` (tài khoản Sapo đã gắn, quyền tạo đơn), bảng `user_sapo_locations` (kho mỗi người được tạo đơn) và 3 cột `draft_orders.location_id`, `created_by`, `source`. Mã mới đọc các cột này ở lệnh đơn nháp, Cài đặt › Nhân viên và worker (đồng bộ quyền Sapo mỗi ngày); mã cũ chạy được trên DB đã có 033.
- Thứ tự như 032: sao lưu DB → chạy 033 bằng psql trong `bot-cs-db` (`-v ON_ERROR_STOP=1 -1 -f`) → `INSERT INTO schema_migrations (name) VALUES ('033_staff_sapo_orders.sql') ON CONFLICT DO NOTHING` → `docker compose up -d --build`.
- Sau khi cài: Quản trị vào Cài đặt › Nhân viên, gắn tài khoản Sapo và tick kho cho từng người. Chưa gắn thì người đó không thấy nút "Tạo đơn" và không duyệt được đơn nháp.
- Bỏ tính năng: quay về ảnh `rollback-*` rồi `DROP TABLE user_sapo_locations; ALTER TABLE draft_orders DROP COLUMN location_id, DROP COLUMN created_by, DROP COLUMN source; ALTER TABLE users DROP COLUMN sapo_user_id, DROP COLUMN sapo_user_name, DROP COLUMN sapo_can_create_orders, DROP COLUMN sapo_synced_at; DELETE FROM schema_migrations WHERE name='033_staff_sapo_orders.sql';`

## Migration 034 (giảm giá, phí giao hàng khi nhân viên tạo đơn, 05/12/2026): chạy TRƯỚC khi khởi động mã mới
- 034 thêm `users.sapo_can_discount` (quyền giảm giá theo tài khoản Sapo) và `draft_orders.discount_vnd`, `draft_orders.shipping_fee_vnd` (mặc định 0). Mã mới đọc các cột này ở màn tạo đơn, nút "Đồng bộ Sapo" và worker; mã cũ chạy được trên DB đã có 034.
- Thứ tự như 033: sao lưu DB → chạy 034 bằng psql trong `bot-cs-db` (`-v ON_ERROR_STOP=1 -1 -f`) → `INSERT INTO schema_migrations (name) VALUES ('034_staff_discount_shipping.sql') ON CONFLICT DO NOTHING` → `docker compose up -d --build`.
- CSP trang quản trị nay cho ảnh từ `https://bizweb.dktcdn.net` (ảnh sản phẩm Sapo); Caddy không cần đổi.
- Sau khi cài: Cài đặt › Nhân viên → "Đồng bộ Sapo" để tự gắn người có email hoặc tên khớp, rồi tick kho cho từng người.
- Bỏ tính năng: quay về ảnh `rollback-*` rồi `ALTER TABLE draft_orders DROP COLUMN discount_vnd, DROP COLUMN shipping_fee_vnd; ALTER TABLE users DROP COLUMN sapo_can_discount; DELETE FROM schema_migrations WHERE name='034_staff_discount_shipping.sql';`

## Migration 044 (chỉ mục đơn Sapo Social để nhận ra khách cũ, 07/12/2026): chạy TRƯỚC khi khởi động mã mới
- 044 thêm bảng `sapo_social_orders` (mỗi đơn Sapo Social một dòng, theo mã Page và mã khách theo Page; không có tên, số điện thoại, địa chỉ) và cột `sapo_order_sync.history_from` (đơn cũ đã kéo lùi tới đâu). Chỉ thêm, mã cũ không đụng tới.
- Thứ tự như 035: sao lưu DB → chạy 044 bằng psql trong `bot-cs-db` (`-v ON_ERROR_STOP=1 -1 -f`) → ghi tên vào `schema_migrations` → cài mã mới.
- Sau khi cài: đêm đầu (23:00 đến 06:00) worker kéo lùi 12 tháng, khoảng 4.400 lệnh đọc Sapo; xem tiến độ bằng `SELECT history_from FROM sapo_order_sync` và dòng nhật ký "đồng bộ đơn Sapo xong" (`history_windows`).
- Bỏ tính năng: quay về ảnh `rollback-*` rồi `DROP TABLE sapo_social_orders; ALTER TABLE sapo_order_sync DROP COLUMN history_from; DELETE FROM schema_migrations WHERE name='044_sapo_social_orders.sql';`

## Migration 046 (đánh dấu đã tra địa chỉ trên Sapo, 07/12/2026): chạy TRƯỚC khi khởi động mã mới
- 046 thêm cột `conversations.sapo_addr_checked_at` (cho phép trống). Worker mỗi phút tra tối đa 5 hội thoại có số điện thoại mà chưa có địa chỉ,
  ghi địa chỉ mặc định của hồ sơ khách Sapo vào `customer_address` và đánh dấu cột này để không hỏi Sapo lại.
- Thứ tự như 044: sao lưu DB → chạy 046 bằng psql trong `bot-cs-db` → ghi tên vào `schema_migrations` → cài mã mới.
- Bỏ tính năng: quay về ảnh `rollback-*`; cột để lại không ảnh hưởng mã cũ. Địa chỉ đã điền thì giữ.

## Migration 035 (đồng bộ đơn Sapo cho giỏ hàng và lịch sử mua, 05/12/2026): chạy TRƯỚC khi khởi động mã mới
- 035 thêm bảng `conversation_sapo_orders` (đơn Sapo khớp hội thoại, không có tên, số điện thoại, địa chỉ) và `sapo_order_sync` (mốc đồng bộ, tên kho theo cửa hàng). Worker (không thêm tiến trình) đồng bộ ĐƠN MỚI mỗi 15 phút; mã cũ không đụng tới hai bảng.
- Thứ tự như 034: sao lưu DB → chạy 035 bằng psql trong `bot-cs-db` (`-v ON_ERROR_STOP=1 -1 -f`) → `INSERT INTO schema_migrations (name) VALUES ('035_conversation_sapo_orders.sql') ON CONFLICT DO NOTHING` → `docker compose up -d --build`.
- Lần chạy đầu (chưa có mốc) kéo đơn 30 ngày gần nhất: khoảng 28.000 đơn, ba trạng thái, khoảng 112 lệnh `orders.json` giãn 300 ms giữa các trang (khoảng 1 đến 2 phút, chỉ một lần). Các lần sau 3 đến 6 lệnh, cộng tối đa 50 lệnh đọc lại đơn còn mở dưới 14 ngày để bắt đơn huỷ, và 1 lệnh kho mỗi 6 giờ.
- Chạy lại đồng bộ từ đầu: `UPDATE sapo_order_sync SET watermark = NULL;` (lần chạy kế tiếp kéo lại 30 ngày; ghi đè theo mã đơn, không tạo trùng).
- Bỏ tính năng: quay về ảnh `rollback-*` rồi `DROP TABLE conversation_sapo_orders, sapo_order_sync; DELETE FROM schema_migrations WHERE name='035_conversation_sapo_orders.sql';`

## Migration 036 (thẻ đơn hàng gửi khách, chèn sản phẩm kèm link, 05/12/2026): chạy TRƯỚC khi khởi động mã mới
- 036 thêm `pages.order_confirm_text` (mẫu tin xác nhận theo gian) và `draft_orders.card_status`, `card_error`, `card_sent_at` (trạng thái gửi thẻ đơn hàng). Mã cũ chạy được trên DB đã có 036. Thẻ đơn hàng lưu trong `messages.meta` nên không thêm cột tin nhắn.
- Thứ tự như 035: sao lưu DB → chạy 036 bằng psql trong `bot-cs-db` (`-v ON_ERROR_STOP=1 -1 -f`) → `INSERT INTO schema_migrations (name) VALUES ('036_order_card.sql') ON CONFLICT DO NOTHING` → `docker compose up -d --build`.
- Sau khi cài, kiểm tay: tạo một đơn thử ở hội thoại Messenger có tích "Gửi thẻ đơn hàng cho khách" (xem thẻ hoá đơn và tin xác nhận ở Messenger của khách thử), một đơn ở Zalo hoặc Instagram (tin chữ tóm tắt), và hộp "Gửi sản phẩm" (Alt+S) ở ô soạn tin.
- Bỏ tính năng: quay về ảnh `rollback-*` rồi `ALTER TABLE draft_orders DROP COLUMN card_status, DROP COLUMN card_error, DROP COLUMN card_sent_at; ALTER TABLE pages DROP COLUMN order_confirm_text; DELETE FROM schema_migrations WHERE name='036_order_card.sql';`

## Migration 037 (giảm giá từng dòng của đơn đang tạo, 05/12/2026): chạy TRƯỚC khi khởi động mã mới
- 037 thêm `draft_order_lines.discount_vnd` (giảm trên mỗi đơn vị, mặc định 0), `discount_reason` và `conversations.customer_phone_source` (đánh dấu số điện thoại điền tự động từ đơn Sapo). Mã cũ chạy được trên DB đã có 037; đơn cũ không đổi.
- Thứ tự như 036: sao lưu DB → chạy 037 bằng psql trong `bot-cs-db` (`-v ON_ERROR_STOP=1 -1 -f`) → `INSERT INTO schema_migrations (name) VALUES ('037_line_discount.sql') ON CONFLICT DO NOTHING` → `docker compose up -d --build`.
- Lúc tạo đơn, giảm giá từng dòng gửi trên chính dòng (`line_items[].total_discount` = giảm mỗi đơn vị, đã thử thật 05/12), `discount_codes` chỉ còn giảm giá cả đơn, lý do giảm ghi vào ghi chú đơn. Worker đồng bộ đơn điền số điện thoại cho hội thoại khớp theo PSID mà chưa có số.
- Bỏ tính năng: quay về ảnh `rollback-*` rồi `ALTER TABLE draft_order_lines DROP COLUMN discount_vnd, DROP COLUMN discount_reason; ALTER TABLE conversations DROP COLUMN customer_phone_source; DELETE FROM schema_migrations WHERE name='037_line_discount.sql';`

## Kết nối dữ liệu, Dashboard Ads, lý do không chốt

Tất cả cấu hình ở giao diện, không cần biến môi trường mới.

- **Trang Kết nối → Sapo và → Quảng cáo** (trước ở Cài đặt bot → Kết nối dữ liệu; địa chỉ cũ `?muc=du-lieu` tự chuyển sang): kết nối Sapo API (bảng `sapo_connections`; bot có nguồn giá Sapo được chép sang một lần, đổi khoá ở đây thì ghi theo vào bot cùng cửa hàng) và kết nối quảng cáo Meta qua MCP (bảng `ads_connections`, `ads_accounts`). Mỗi kết nối quảng cáo là một máy chủ MCP (mặc định `https://mcp.facebook.com/ads`) cùng một mã truy cập, lưu mã hoá. MCP của Meta không cho botHub tự đăng ký OAuth, nên mã truy cập do Quản trị dán vào: mã của tài khoản hệ thống vai Employee có quyền `ads_read` và `ads_mcp_management`. botHub chỉ gọi công cụ đọc (`ads_get_ad_accounts`, `ads_get_ad_entities`, `ads_get_creatives`).
- **Đăng nhập bằng nút bấm** (từ `612444c`): "Đăng nhập Meta" dùng app Meta của máy chủ và chung địa chỉ callback `/api/channels/meta/callback` với nối Trang; app phải có quyền `ads_read` và `ads_mcp_management` trong phần quyền trên Meta, thiếu thì Meta báo "Invalid Scopes". "Đăng nhập TikTok" nối MCP quảng cáo của TikTok (`https://business-api.tiktok.com/open_mcp/tt-ads-mcp-layer`): botHub tự đăng ký client (lưu ở cài đặt `mcp_oauth_clients`), PKCE, callback `/api/ads-connect/callback`, tự làm mới mã khi sắp hết hạn. Phần đọc số liệu TikTok chưa có; tên công cụ của máy chủ được ghi vào cài đặt `ads_mcp_tools_<id>` sau khi kết nối.
- **Worker**: `ads-sync.ts` đọc chỉ số từng quảng cáo theo ngày của các tài khoản đã bật (mỗi 30 phút hôm qua và hôm nay; mỗi ngày một lượt 7 ngày sau 02:00). `sapo-daily-sales.ts` đọc doanh thu Sapo theo ngày và nguồn đơn (mỗi 30 phút hôm qua và hôm nay; ban đêm đọc lại 7 ngày và điền dần 30 ngày). `close-reasons.ts` cho AI chấm lý do không chốt của hội thoại từ quảng cáo chưa có đơn, mỗi ngày một lượt sau giờ đặt trong **Cài đặt bot → Cảnh báo và báo cáo → Lý do không chốt** (mặc định 22:00, tối đa 300 hội thoại mỗi lượt, model nhỏ; đo 08/12/2026: khoảng 11 đ mỗi hội thoại).
- **Thống kê → Dashboard Ads** (từ Trưởng nhóm CS): định nghĩa từng con số ghi ở đầu `src/server/pk-statistics/ads-dashboard.ts`.

## Đánh giá Google (Google Business Profile), migration 055, 08/12/2026: chạy TRƯỚC khi khởi động mã mới

- **Migration 055**: nới `pages.channel_kind` thêm `google`, bảng `google_reviews`, cột `page_review_sync.full_scan_at`. Chỉ thêm, mã cũ không đụng tới.
- **OAuth client** (việc của chủ dự án Google Cloud, không tự tạo): Google Cloud → API và dịch vụ → Thông tin xác thực → ID ứng dụng khách OAuth, loại "Ứng dụng web",
  URI chuyển hướng `https://<APP_ORIGIN>/api/channels/google/callback`. Màn hình xin phép phải ở "In production" (hoặc Nội bộ): ở "Testing" mã làm mới hết hạn sau 7 ngày.
  Dự án phải bật các API Business Profile (Account Management, Business Information, My Business v4) và được Google duyệt quyền API.
- **Nhập client (cách chính)**: Kết nối kênh → thẻ Google Business → khối "Cấu hình OAuth" (chỉ Quản trị): dán Client ID, Client secret, Lưu. Dùng ngay ở server và worker, không cần khởi động lại.
  Lưu ở `settings` khoá `google_oauth_client` (secret mã hoá bằng `ENCRYPTION_KEY` như token Meta); API chỉ trả Client ID che bớt, nguồn, lúc lưu, người lưu; audit `GOOGLE_OAUTH_CONFIG_SAVE` / `_DELETE` không kèm giá trị.
  Thứ tự dùng: cấu hình trên giao diện trước, không có thì `.env`. "Xoá cấu hình" trên giao diện thì về `.env`.
- **Dự phòng**: `deploy/set-google-oauth.sh` ghi `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` vào `.env` (cần terminal tương tác trên VPS: `ssh -t`), tự khởi động lại server và worker.
- **Migration 056**: `page_review_sync.initial_done_at` (mốc nhập lần đầu xong), `google_reviews.rule_state` thêm `running`. Đồng bộ một gian giữ khoá advisory Postgres, server và worker không chạy chồng.
- **Dùng**: Kết nối kênh → Google Business → "Nối Google Business" (Quản trị đăng nhập tài khoản chủ địa điểm) → "Thêm địa điểm". Mỗi địa điểm một gian, mỗi đánh giá một hội thoại bình luận.
  Mã làm mới lưu mã hoá ở `channel_credentials` kind `google` (dòng `user:<sub>` cho lần đăng nhập, một dòng cho mỗi gian).
- **Worker** `google-reviews.ts`: mỗi 5 phút xét gian nào quá 15 phút chưa hỏi Google; mỗi 6 giờ quét đủ hạn giữ dữ liệu (bắt câu trả lời viết thẳng trên Google).
  Lần nhập đầu: đánh giá trong hạn giữ dữ liệu về như lịch sử. Luật số sao ở Cài đặt gian → "Xử lý đánh giá Google", mặc định tắt; tự gửi lên Google cần bật riêng.

## Cấu hình tích hợp trên giao diện (Connect), 08/12/2026: không có migration

- **Nhập ở đâu:** Connect → khối "Cấu hình" trong thẻ Facebook (app Meta, dùng chung cho Instagram và WhatsApp), Shopee, TikTok Shop (dùng chung cho bình luận TikTok), Zalo OA (dùng chung cho Zalo cá nhân) và thẻ Lark. Google giữ khối "Cấu hình OAuth" riêng. Chỉ Quản trị thấy. Tab "Hướng dẫn kết nối" có các bước cho từng nền tảng và địa chỉ cần khai báo (sinh từ `APP_ORIGIN`).
- **Lưu ở đâu:** bảng `settings`, khoá `integration_meta`, `integration_shopee`, `integration_tiktok`, `integration_zalo`, `integration_lark`; bí mật mã hoá bằng `ENCRYPTION_KEY`. API `GET/PUT/DELETE /api/integrations[/:id]` không bao giờ trả bí mật; nhật ký `INTEGRATION_CONFIG_SAVE` / `_DELETE` chỉ ghi tên ô đã đổi. Mã: `src/lib/integration-config.ts`.
- **Thứ tự dùng:** nhóm đã lưu trên giao diện dùng trọn giá trị giao diện; chưa lưu thì dùng biến môi trường như trước (bản đang chạy không đổi hành vi khi chưa ai nhập). "Xoá cấu hình" thì về biến môi trường. Không tự chép bí mật từ `.env` vào DB.
- **Hiệu lực:** máy chủ dùng ngay sau khi lưu; máy chủ và worker nạp lại 15 giây một lần, không cần khởi động lại.
- **Giữ ở `.env` (hạ tầng):** `DATABASE_URL`, `ENCRYPTION_KEY`, `SESSION_SECRET`, `APP_ORIGIN`, `HOST`, `PORT`, `HUB_ORIGIN`, `WATCH_SERVER_URL`, `ADMIN_USERNAME/PASSWORD`, `BRIDGE_ATTACHMENTS`, `META_GRAPH_VERSION`, `META_APP2_SKIP_SCOPES`.
- **Đổi mặc định:** `BRIDGE_SHOPEE_URL`, `BRIDGE_TIKTOK_URL`, `BRIDGE_ZALO_URL` không còn giá trị mặc định; bản cài cũ phải có ba biến này trong `.env` hoặc nhập trên giao diện. Thêm `LARK_TENANT_KEY` vào lược đồ cấu hình (trước đọc thẳng biến môi trường).
