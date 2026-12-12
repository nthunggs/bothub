# botHub — tài liệu kỹ thuật cho người vận hành

Cập nhật: 12/12/2026.

## 1. botHub là gì
Hộp thư chung cho mọi kênh chat của một doanh nghiệp bán lẻ, giao diện làm theo Pancake. Nhân viên CS trả lời khách ở một chỗ. Bot AI soạn nháp hoặc tự trả lời theo sổ tay. Quản lý xem thống kê và điểm của nhân viên.

- Bản chính: `https://<tên miền>/admin`. Bản thử (dữ liệu giả, `DEMO_MODE=true`) chạy riêng bằng `deploy/docker-compose.demo.yml`.
- Đăng nhập: tài khoản Lark công ty, hoặc qua hub đăng nhập nếu công ty có (tuỳ chọn). Có một tài khoản quản trị cứu hộ đăng nhập bằng mật khẩu (`ADMIN_USERNAME`).
- Người dùng: Quản trị, trưởng nhóm CS, nhân viên CS. Quyền gán theo từng gian ở Cài đặt → Nhân viên.

### Kênh đã nối
| Kênh | Đường vào | Ghi chú |
|---|---|---|
| Facebook Messenger, bình luận | Webhook Meta `/hooks/meta` | App Meta của doanh nghiệp (`META_APP_ID`) |
| Instagram | Webhook Meta `/hooks/meta` | Cùng app Meta |
| WhatsApp Business | Webhook Meta, chế độ dùng song song với app điện thoại | Nút "Nối WhatsApp Business" ở trang Kết nối (Embedded Signup) |
| WhatsApp quét mã QR (không chính thức) | Container riêng `bot-cs-wa` (Baileys) → `/hooks/whatsapp_qr` | Thiết bị liên kết như WhatsApp Web, xem mục "WhatsApp quét mã QR" bên dưới |
| Shopee | Cầu nối `shopee-mcp` → `/hooks/shopee` | App sàn chạy riêng trên VPS. Shopee chỉ đẩy tin khách; tin nhân viên trả trên app Shopee được worker hỏi lịch sử: 20 giây/lần cho hội thoại có tin trong 30 phút, 2 phút/lần cho phần còn lại trong 24 giờ; mở hội thoại bất kỳ trong botHub thì hỏi ngay (`src/worker/bridge-history-sync.ts`) |
| TikTok Shop | Cầu nối `tts-mcp` → `/hooks/tiktok_shop`, `/hooks/tiktok_comment` | App sàn chạy riêng trên VPS |
| Zalo OA, Zalo cá nhân | Cầu nối `zalo-agent` (gọi nội bộ trong mạng Docker) | Dịch vụ cầu nối chạy riêng |

Hướng dẫn thêm gian, kênh, page từng nền tảng (bước bấm trên giao diện và cấu hình cầu nối): tab Hướng dẫn của từng nền tảng ở trang Connect.


## 2. Kiến trúc
```
Khách ─► Meta / Shopee / TikTok / Zalo ─► webhook /hooks/* ─► bảng events (Postgres)
                                                              │
                                       bot-cs-worker ◄────────┘  xử lý tin: nhường nhân viên → câu mẫu → AI → lưới chặn → nháp / tự gửi
                                                              │
Nhân viên ─► trình duyệt ─► Caddy ─► bot-cs-server (API + giao diện /admin) ─► Postgres
```
- **Ngôn ngữ:** TypeScript, Node 24 (Docker `node:24-alpine`), cần Node ≥ 22 khi chạy ở máy.
- **Máy chủ:** Hono. **Giao diện:** React 18 + Vite + antd 5 + Phosphor icons. **DB:** Postgres 16. **Test:** vitest.
- **Thư mục:**
  - `src/server/`: API, webhook, phục vụ giao diện.
  - `src/worker/`: xử lý tin, cảnh báo chờ lâu, đồng bộ đánh giá trang, chấm điểm CS, dọn tệp.
  - `src/channels/`: gửi và nhận theo từng kênh (meta, bridge, zalo…).
  - `src/inbox/`: lõi hộp thư (hội thoại, tin, gán người, tệp đính kèm).
  - `web/src/pk/`: giao diện kiểu Pancake (hội thoại, bài viết, thống kê, cài đặt, bot, kết nối).
  - `db/migrations/`: SQL đánh số, chạy tuần tự, mỗi tệp chạy một lần.
  - `deploy/`: Caddy, sao lưu, lệnh nhập khoá ẩn, compose bản thử.
  - `eval/`, `kb/seed/`: bộ chấm bot và sổ tay mẫu.

## 3. Hạ tầng
| Hạng mục | Giá trị |
|---|---|
| Máy chủ | Một VPS Linux chạy Docker (tham khảo: 4 CPU, 8 GB RAM, đĩa 75 GB). Các lệnh trong tài liệu dùng bí danh SSH `bothub-vps`, tên miền `bot.example.com`; đổi thành giá trị của bản cài. |
| Thư mục bản chính | `~/bot-cs` (compose project `bot-cs`) |
| Thư mục bản thử | `~/bot-cs-demo` (`docker compose -p bot-cs-demo -f deploy/docker-compose.demo.yml`) |
| Container bản chính | `bot-cs-server` (cổng 3410 trong mạng Docker), `bot-cs-worker`, `bot-cs-db` (Postgres 16), `bot-cs-wa` (WhatsApp quét mã) |
| Container liên quan | Reverse proxy Caddy; tuỳ chọn: hub đăng nhập, các dịch vụ cầu nối Shopee, TikTok, Zalo |
| Tên miền, HTTPS | Bản ghi A của tên miền bản cài → IP máy chủ. Caddy tự cấp chứng chỉ. Khối cấu hình mẫu: `deploy/Caddyfile.snippet`. |
| Mạng Docker | Mạng của Caddy, tên đặt ở biến `PROXY_NETWORK` trong `.env` (Caddy thấy `bot-cs-server`) |
| Tệp người dùng gửi | volume `bot-cs-uploads` |
| Kiểm sống | `https://bot.example.com/healthz` trả `{"ok":true}`; gọi từ mạng nội bộ có thêm số tin đang chờ |

### Bí mật và cấu hình
- Tất cả ở `~/bot-cs/.env`, quyền 600, **không có trong git**. Mẫu và giải thích từng biến: `.env.example`.
- Nhập khoá bằng `deploy/set-secret.sh <TÊN>` (gõ ẩn, không lưu lịch sử shell).
- Token page Facebook, Instagram, WhatsApp; khoá AI; khoá Sapo, POSCake: lưu **mã hoá** trong DB (bảng `channel_credentials`, `ai_providers`…), mã hoá bằng `ENCRYPTION_KEY`. Mất `ENCRYPTION_KEY` là mất mọi token, phải nối lại kênh.
- Khoá cầu nối (`BRIDGE_*_SECRET`) phải khớp `BOT_BRIDGE_SECRET` trong `.env` của app cầu nối tương ứng.
- Cấu hình riêng của từng doanh nghiệp không ghi trong mã: app Meta, cầu nối, app Lark, địa chỉ hub đăng nhập và thông tin đơn vị vận hành (tên pháp nhân, mã số thuế, địa chỉ, email hiện ở `/privacy` và `/data-deletion`) nhập ở **Connect**, lưu bảng `settings` khoá `integration_<nhóm>`; chưa nhập thì dùng biến môi trường cùng tên.

### Tài khoản bên ngoài
| Dịch vụ | Dùng để |
|---|---|
| Meta for Developers (app Meta của doanh nghiệp) | Messenger, Instagram, WhatsApp, webhook |
| Lark (app tự tạo của công ty) | Đăng nhập, tên và ảnh nhân viên, cảnh báo nhóm |
| Nhà đăng ký tên miền | DNS của tên miền bản cài |
| Anthropic / nhà cung cấp AI | Bot soạn câu trả lời; khoá nhập ở Cài đặt → Agent AI → Kết nối AI |

### WhatsApp quét mã QR (thiết bị liên kết, không chính thức)
Cách thứ ba nối WhatsApp, ngoài Cloud API (đăng ký nhúng, token): Quản trị bấm **Kết nối › WhatsApp › Quét mã QR**, quét mã trong WhatsApp › Thiết bị đã liên kết. Cách này không chính thức, WhatsApp có thể khoá số. Nên thử bằng số phụ trước. Mặc định không nối số nào; gian mới (platform `whatsapp_qr`, kênh `whatsapp_qr`) luôn tắt và chưa gắn bot.
- **Dịch vụ riêng `bot-cs-wa`** (thư mục `wa-bridge/`, ảnh riêng, thư viện `baileys` 7.2.0 từ npm): giữ phiên WhatsApp, nhận và gửi tin. Cài botHub (server, worker) không dựng lại và không khởi động lại container này; nó chỉ khởi động lại khi mã trong `wa-bridge/` hoặc phần khai báo của nó trong `docker-compose.yml` đổi. Đổi mã `wa-bridge/` là làm rớt kết nối vài giây (tự nối lại, không cần quét lại).
- **Khoá, địa chỉ:** không cần nhập gì. Khoá ký cầu nối và khoá mã hoá phiên đều dẫn xuất từ `ENCRYPTION_KEY` (compose truyền `WA_MASTER_KEY: ${ENCRYPTION_KEY}`; dịch vụ không đọc phần còn lại của `.env`). Địa chỉ mặc định `http://bot-cs-wa:3420` (đổi bằng `WHATSAPP_QR_URL`). Đổi `ENCRYPTION_KEY` thì phiên WhatsApp không giải mã được: phải quét lại.
- **Dữ liệu:** volume `bot-cs-wa-data`: `sessions/<wa_số>.enc` (khoá phiên mã hoá AES-256-GCM, quyền 600) `media-refs/<tài khoản>/` (tham chiếu ảnh khách gửi và ảnh nhân viên đã gửi: địa chỉ trên máy chủ WhatsApp + khoá giải mã, mã hoá, giữ 7 ngày tính từ giờ của tin, không chứa ảnh), `media-view/<tài khoản>/` (ảnh vừa giải mã khi có người mở xem, đệm 3 giờ rồi xoá), `avatar-lookups.json` (nhớ đã hỏi ảnh đại diện của khách lúc nào) và `media/<tài khoản>/` (ảnh khách gửi tải sẵn từ bản cũ, xoá sau 7 ngày, không ghi thêm). Ảnh không nằm trên đĩa lâu: cầu nối tải từ WhatsApp rồi giải mã lúc mở xem (có xin điện thoại gửi lại khi link hết hạn). Cần sao lưu volume này nếu muốn khỏi quét lại khi dựng lại máy. Không có nội dung tin, số điện thoại hay khoá trong log.
- **Tin vào:** chỉ tin 1-1 (tin nhóm, trạng thái, kênh tin bỏ qua), không đồng bộ lịch sử khi liên kết (không bật `syncFullHistory`; chỉ nhận gói lịch sử on-demand do chính mình hỏi, xem mục kéo tin cũ). Tin khách → hội thoại `m:<số>`; tin anh gõ trên điện thoại → tin nhân viên, không kích bot. Chữ, ảnh, tài liệu, video và tin thoại (tải được khi bấm, theo cơ chế tham chiếu như ảnh; tối đa 50 MB, tải về luôn là tệp đính kèm, không chạy trong trình duyệt); nhãn dán, vị trí hiện thành dòng chữ. Cầu nối giữ hàng đợi trong bộ nhớ tối đa 10 phút nếu botHub đang cài lại.
- **Danh sách người được đồng bộ (Kết nối › WhatsApp, chỉ Quản trị):** trống = mọi người như trước; có số = chỉ tin 1-1 (cả tin đến lẫn tin gõ trên điện thoại) của các số đó vào botHub. Lọc ngay tại `wa-bridge` (`src/sync-list.ts`) trước khi lấy ảnh đại diện, tải ảnh hay báo botHub; danh sách lưu mã hoá ở `/data/sync-lists/`, ghi chú tên lưu ở `page_settings.wa_sync_list`. Mã ẩn danh (LID) không đối chiếu được ra số thì coi là ngoài danh sách (đếm số tin bỏ, không lưu ai). Hội thoại đã có của người ngoài danh sách giữ nguyên. Tệp danh sách hỏng thì chặn hết tin (không đồng bộ mọi người).
- **Kéo tin cũ của một người:** ô "Kéo tin cũ của một số" (Quản trị; chọn 3, 7 hoặc 30 ngày gần nhất tính từ 00:00 giờ Việt Nam) và nút "Tải tin cũ hơn" trong hội thoại (mọi người dùng được hội thoại, 50 tin mỗi lần, từ tin cũ nhất đang có). Cầu nối hỏi điện thoại bằng `fetchMessageHistory` (50 tin/lần, giãn 3–6 giây, trần 300 tin/lượt cấu hình `WA_HISTORY_PULL_MAX`, chờ 60 giây không thấy trả lời thì dừng); một lúc một lượt, tối đa 5 lượt/giờ/phiên; điện thoại phải đang bật mạng. Chỉ giữ tin của đúng người, tin về qua đường nhập lịch sử (`meta.backfill`): chỉ lưu, không bot, không thẻ Lark, không dịch, không chưa đọc. Chưa có tin nào thì hỏi bằng mốc là thời điểm hiện tại. Nhật ký `WA_QR_PULL`, `WA_QR_SYNC_LIST` chỉ ghi số lượng và 3 số cuối.
- **Ảnh đại diện khách:** cầu nối hỏi WhatsApp (`profilePictureUrl`) khi khách mới nhắn và gắn địa chỉ vào sự kiện; mỗi khách tối đa 1 lần hỏi mỗi ngày (nhớ cả kết quả "không có ảnh" của khách tắt riêng tư), các lần hỏi giãn cách 2 giây. botHub chỉ lưu địa chỉ (cột `customer_avatar_url`), không lưu ảnh, như các nền tảng khác. Địa chỉ hết hạn thì botHub hỏi cầu nối `GET /internal/wa/avatar`; cầu nối trả kết quả đã nhớ trong ngày nên link chết trong ngày chỉ được làm mới sau khi qua 24 giờ.
- **Ảnh nhân viên gửi:** chỉ nằm trên máy chủ botHub tới khi cầu nối báo gửi xong; ngay sau đó tin đổi sang xem bằng ảnh WhatsApp (`attachments[].mediaId`) và tệp trên máy chủ bị xoá (`src/inbox/qr-sent-media.ts`). Tệp không phải ảnh giữ như các kênh khác (xem mục "Hạn lưu tệp 7 ngày").
- **Tin ra:** chữ, ảnh, tệp, qua cùng đường gửi của nhân viên, bot và tính năng Lark. Không có giới hạn 24 giờ. Cầu nối giãn cách 2–5 giây giữa các tin, tối đa 20 tin mỗi 10 phút và 400 tin mỗi ngày mỗi số (vượt thì báo nhân viên, không xếp hàng).
- **Tự nối lại** khi rớt mạng (giãn cách tăng dần tới 5 phút). Quá khoảng 5 lần liền thì gian báo "mất kết nối" và báo nhóm Lark (nếu đã cấu hình cảnh báo). Bị đăng xuất (gỡ thiết bị trên điện thoại) thì gian báo "cần quét lại"; quét lại cùng số là dùng lại gian cũ, lịch sử giữ nguyên.
- **Ngắt kết nối** ở danh sách phiên trên bảng gian (gỡ thiết bị liên kết và xoá phiên). Xoá gian cũng đăng xuất phiên.
- **Chuyển tin về Lark, tự dịch** dùng được cho gian này như gian Cloud API (cùng công tắc ở Cài đặt gian); riêng gian quét mã không bị giới hạn 24 giờ khi trả lời từ Lark.
- Rủi ro đã biết: WhatsApp có thể khóa số; thư viện không chính thức nên một bản cập nhật của WhatsApp có thể làm hỏng kết nối đến khi nâng bản `baileys` (sửa `wa-bridge/package.json`, cài lại).

### Hạn lưu tệp (quyết 11/12/2026: WhatsApp 7 ngày, kênh khác đổi link nền tảng hoặc 30 ngày)
- **Gửi đi, còn nằm trên máy chủ botHub** (`outgoing_attachments`, gồm ảnh đợt gửi hàng loạt): hạn theo nền tảng của gian, tính từ lúc tạo. **WhatsApp (QR và Cloud API) 7 ngày** (`WHATSAPP_FILE_KEEP_DAYS`), **kênh khác 30 ngày** (`OTHER_FILE_KEEP_DAYS`), đặt tên rõ trong `src/inbox/outgoing-file-expiry.ts`. Quá hạn thì bị xoá cả dòng lẫn tệp trên đĩa; tin giữ lại, phần đính kèm thành nhãn "Ảnh đã hết hạn lưu (N ngày)" hoặc "Tệp đã hết hạn lưu (N ngày): <tên>" (N là 7 hoặc 30, ghi trong `keep_days` của phần tử đính kèm; nhãn cũ không có `keep_days` hiện 7). Chạy trong lượt dọn tệp của server (lúc khởi động rồi mỗi 6 giờ, cùng `file-sweep`), không phụ thuộc `retention_days` (tin bị xoá sớm hơn thì tệp đi theo). Ảnh đợt gửi hàng loạt: 7 ngày nếu đợt chỉ gửi gian WhatsApp, 30 ngày nếu có kênh khác. Chỉ đụng thư mục `UPLOAD_DIR/outgoing` (bỏ qua liên kết symlink), log chỉ ghi số lượng. Tệp gắn vào mẫu trả lời nhanh là tài nguyên của mẫu, không tính.
- **Đổi sang link của nền tảng trước hạn** (lượt hằng đêm 00:00 `platform-image-sweep`, nguồn nào Quản trị bật ở Cài đặt chung): Shopee, TikTok Shop (ảnh), Messenger (ảnh và tệp), Zalo OA (ảnh). Các kênh khác (Instagram, Zalo cá nhân, TikTok không phải Shop, Threads, WhatsApp) chưa có đường đọc lại tệp đã gửi mà botHub xác nhận được là link ổn định, mở được cho người xem, nên **không đổi link**: tệp ở đó giữ tới hạn 30 ngày (WhatsApp 7 ngày). Muốn thêm kênh nào phải thử trên gian thật xem link có hết hạn nhanh hay cần token không.
- **Gửi đến:** kênh khác chỉ lưu link của nền tảng, botHub không giữ tệp. WhatsApp quét mã: cầu nối chỉ giữ tham chiếu mã hoá 7 ngày từ giờ của tin (ảnh, tài liệu, video, tin thoại); quá hạn thì không tải được, khung chat hiện nhãn hết hạn. `zalo-agent` thuộc dự án khác, không đổi.

### Translator (dịch tự động trong khung chat, mọi gian; chốt 11/12/2026)
- **Cài đặt chung:** Cài đặt › **Translator** (chỉ Quản trị; ghi `audit_log` hành động `SETTINGS_UPDATE`; khoá `settings.translator`, giá trị ở `src/lib/translate/translator.ts`). Công tắc tổng (mặc định **tắt**: nút Translate không hiện với ai, 0 lượt gọi AI dịch từ tính năng này), mô hình AI (`Nhanh, rẻ` = mô hình nền, `Chất lượng cao` = `settings.translate_model`, hoặc một mô hình thật chọn trong danh sách của nhà cung cấp AI loại OpenAI đang bật), giọng văn câu gửi đi (tối đa 200 ký tự, làm sạch như `tone` của gian).
- **Công tắc "Translate" trên cửa sổ chat** (đầu khung chat, cạnh nút Nhận xử lý): lưu theo tài khoản nhân viên (`users.translator_on`, mặc định tắt, dùng cho mọi gian và mọi hội thoại), chỉ hiện khi công tắc tổng bật. API: `GET /api/translator/state`, `PUT /api/translator/me`.
- **Tin khách sang tiếng Việt:** người đang bật Translate mở hội thoại (hoặc có tin khách mới khi đang mở) thì tin chữ của khách trong 20 tin gần nhất, chưa có bản dịch, không phải tiếng Việt được dịch (`POST /api/pk/conversation/conversations/:id/translate`), lưu `meta.vi_translation` dùng chung; mỗi tin chỉ một người dịch (`meta.vi_claim`), AI báo là tiếng Việt thì ghi `meta.vi_checked` để khỏi hỏi lại. Người không bật không thấy dòng dịch, trừ gian đang bật chuyển tin về Lark.
- **Câu nhân viên gõ sang ngôn ngữ của khách:** ở `staffReply` (mọi nền tảng): người bật Translate, câu gõ là tiếng Việt, tin chữ gần nhất của khách (đoán trên máy) là ngôn ngữ khác thì dịch rồi gửi luôn; tin lưu là câu đã dịch kèm `meta.original_vi` (dòng câu đã gõ (có biểu tượng Translate nhỏ đứng trước)). Khách viết tiếng Việt, hoặc chưa có tin chữ để đoán: gửi nguyên văn, không gọi AI. Dịch hỏng: 409 `translate_failed`, không gửi, chữ giữ trong ô soạn. **Không dịch:** mẫu trả lời nhanh (giao diện báo `is_template` khi nội dung trùng mẫu đã điền biến), thẻ sản phẩm, nhãn dán, thẻ đơn, tin bot, tin gửi hàng loạt, tin theo luật bình luận, tin chỉ có tệp.
- **Lọc ngôn ngữ trên máy** (`src/lib/translate/lang-filter.ts`, có test): dấu tiếng Việt, bảng từ không dấu thông dụng, loại chữ viết (Hán, Hàn, Nhật, Thái, Kirin, Ả Rập…); tin quá ngắn, chỉ số, emoji, link, mã sản phẩm thì bỏ qua. Mục tiêu 0 lượt AI cho tin tiếng Việt.
- **Gian có cài đặt dịch riêng** (Chuyển tin về Lark đang bật) dùng chất lượng và giọng văn của gian; người nhận đã cài nhắn thẳng vẫn theo luồng cũ (chỉ tiếng Anh), không qua Translator nên không gọi AI hai lần.
- **Chi phí:** mọi lượt dịch cộng vào `usage_daily` (hạn mức tháng tính chung) và ghi riêng ở `usage_translate_daily` (dòng chi phí Translator trong Cài đặt › Translator và `GET /api/stats/today` trường `costTranslateMonthVnd`).
- **Bot trả lời theo ngôn ngữ của khách:** công tắc riêng trong Cài đặt › Translator (mặc định **tắt**, độc lập với công tắc tổng). Tắt: lời nhắc của hai bot giữ nguyên từng chữ ("bằng tiếng Việt"). Bật: câu mở đầu bỏ "bằng tiếng Việt" và thêm luật ngôn ngữ (`src/lib/translate/bot-language.ts`). Lưới chặn: câu trả lời tiếng Anh kiểm giá (nhận "1,250,000 VND", "1.25 million"), tồn kho và cụm cấm bản tiếng Anh; ngôn ngữ khác tiếng Việt và tiếng Anh (chốt 11/12/2026): bot **dịch ngược câu sang tiếng Việt** (một lượt mô hình nhanh của bộ dịch chung, tối đa 20 giây, ghi chi phí Translator; `src/lib/translate/back-translate.ts`) rồi dò cụm cấm tiếng Việt trên bản dịch. Sạch thì đi tiếp như câu tiếng Việt (gian Tự gửi thì tự gửi); có cụm cấm hoặc dịch ngược lỗi, quá giờ thì **giữ nháp, gắn "Cần kiểm"** kèm lý do. Chạy trên bản dịch: cụm cấm tiếng Việt, giá (chạy cả trên câu gốc), hàng hết. Chạy trên câu gốc: cụm cấm tiếng Anh (câu pha tiếng Anh), độ dài, độ chắc, đề nghị chuyển nhân viên. Không dịch ngược câu tiếng Việt, tiếng Anh, câu bot xin chuyển nhân viên. Bản dịch ngược lưu ở `turns.draft_vi` (người bật Translate xem lại, không dịch lần hai); câu có chữ Hán, Hàn, Thái dính số vẫn nhận là ngôn ngữ khác; câu mẫu sổ tay (tiếng Việt) không gửi cho khách nước ngoài; lời tự giới thiệu đầu hội thoại dùng bản tiếng Anh. Nháp bot tiếng nước ngoài: người bật Translate thấy bản dịch tiếng Việt dưới nháp (`turns.draft_vi`, dịch một lần). Màn Thử bot có ô "Ngôn ngữ trả lời" để thử trước khi bật (chỉ bot tư vấn và tạo đơn).

### Thẻ sản phẩm và thẻ generic của Messenger/Instagram (11/12/2026)
- Khách bấm sản phẩm trong danh mục (catalog) của Trang rồi nhắn, hoặc app khác (Pancake, Business Suite) gửi thẻ: tin có attachment `template`, `text` rỗng. Nội dung thẻ lưu ở `messages.meta.shared_cards` (tối đa 10 thẻ: tên, giá hoặc dòng phụ, ảnh, đường dẫn https, `retailer_id`, mã catalog; không lưu ảnh, chỉ địa chỉ). Mã: `src/inbox/shared-cards.ts`.
- Webhook (`payload.product.elements[]` hoặc `payload.elements[]`) chỉ kèm nội dung thẻ sản phẩm khi app Meta có quyền `catalog_management`; không kèm thì worker hỏi Graph một lần (`GET /{mã tin}?fields=message,shares{link,name,description,template}`, `src/inbox/shared-cards-sync.ts`), chờ tối đa 7 giây trước khi bot dựng ngữ cảnh, lỗi thì bỏ qua và khung chat vẫn hiện nhãn cũ.
- Khung chat vẽ thẻ (`web/src/pk/conversation/shared-cards-view.tsx`); ảnh lấy thẳng từ địa chỉ của nền tảng/cửa hàng (CSP `img-src` chỉ cho các máy chủ ảnh đã khai ở `src/server/csp.ts`, ảnh ngoài danh sách hiện ô trống). Thẻ không có đường dẫn mà có `retailer_id` khớp mã biến thể hoặc SKU trong danh mục Sapo của gian thì nối `https://<tên miền cửa hàng>/<alias>` (`src/server/shared-card-urls.ts`), không khớp thì không có nút. Dòng xem trước ở danh sách hội thoại: "Thẻ sản phẩm: <tên>".
- Bot, bot tạo đơn và AI soạn trả lời thấy dòng "[Khách gửi thẻ sản phẩm: <tên>, giá <giá>]" trong lịch sử hội thoại (`inboxRepo.context`); `messages.text` không đổi. Tin chỉ có thẻ, không kèm chữ, mặc định vẫn chuyển nhân viên như trước.
- **Công tắc "Bot trả lời khi khách chỉ gửi thẻ sản phẩm (Messenger, Instagram)"** (Bot › Cài đặt bot › Đọc hội thoại, cạnh công tắc thẻ sàn; chỉ Quản trị đổi, ghi `audit_log` `SETTINGS_UPDATE`; khoá `settings.read_shared_product_cards`; mặc định **tắt**, tắt thì hành vi giữ nguyên như trước). Bật thì tin Facebook/Instagram không chữ, mọi tệp là thẻ, và mọi thẻ là thẻ sản phẩm có tên (thẻ generic, thẻ không tên: không áp dụng) được xử lý như khách vừa hỏi về sản phẩm đó, cho cả bot tư vấn và bot tạo đơn theo gian. Trước khi gọi AI, worker kiểm sản phẩm của thẻ (thẻ đầu tiên) có trong danh mục của gian: tra `retailer_id` theo SKU hoặc mã biến thể, không khớp thì tra theo tên và chỉ nhận khi tên tìm ra giống tên thẻ (từ 60% số từ); không ra hoặc nguồn giá lỗi thì chuyển nhân viên như trước, không gọi AI. Ra thì AI nhận dòng "Khách gửi thẻ sản phẩm: <tên>, giá <giá>" và lời dặn tra công cụ (ưu tiên mã của gian), trả ngắn giá, còn hàng, hỏi cỡ hoặc vị; giá lấy từ công cụ, không lấy giá trên thẻ. Mọi lớp sau đó giữ nguyên (cụm cấm, giá, tồn kho, chế độ Nháp/Tự gửi, giờ làm việc, bot tắt). Nội dung thẻ do Graph bổ sung được đọc lại từ DB sau bước chờ 7 giây; Graph không trả thẻ thì chuyển nhân viên. Mã: `src/inbox/shared-card-ask.ts`, nối ở `src/inbox/responder.ts`. Tin kèm chữ hoặc kèm tệp khác không đổi.
- **Thử bot:** nút hình hộp "Gửi thẻ sản phẩm Messenger hoặc Instagram" cạnh nút thẻ sàn (hiện khi chưa chọn gian hoặc đã chọn gian Facebook/Instagram): chọn sản phẩm của bot (`GET /api/try/shared-products?bot_id=&q=`, nguồn giá Sapo/POSCake, từ 2 ký tự) hoặc nhập tay tên và mã. Thử luôn chạy như khi công tắc đã bật, dù công tắc thật đang tắt (các bước ghi rõ), không gửi gì cho khách. API `POST /api/try` nhận `shared_card: { title, price?, retailer_id? }`, không kèm chữ hay ảnh.
- CSP `img-src` có thêm `https://social.dktcdn.net` (ảnh thẻ sản phẩm Meta nằm ở kho này).
- Sửa tin cũ: `npm run meta:fix-shared-cards` (trong container `bot-cs-server`) xem trước, `-- --apply` ghi thật, `--days=30` đổi số ngày. Chỉ tin khách và tin Trang do app khác gửi; mỗi tin hỏi Graph một lần, cách nhau 0,5 giây, dừng khi Meta báo hết hạn mức (chạy lại để làm tiếp). Không đổi trạng thái, chưa đọc, giờ tin; chỉ đổi dòng xem trước khi tin đó là tin cuối và còn nhãn "[template]". Sao lưu DB trước khi `--apply` (lệnh cài đã làm bước này).

### Chuyển tin WhatsApp về Lark và tự dịch
Áp dụng cho cả gian Cloud API và gian quét mã QR. Tin chuyển về là **thẻ Lark (Card 2.0)** gửi riêng cho người nhận: tiêu đề tên khách, phụ đề số · WhatsApp · tên gian, nhãn ngôn ngữ, ô "Tin gốc" (xám) và ô "Bản dịch" (xanh; bỏ khi tin vốn tiếng Việt), dòng hướng dẫn reply; dòng xem trước trên thông báo điện thoại là "WhatsApp · <tên>: <đầu bản dịch>". Nội dung khách gõ được thoát ký tự markdown. Tin báo lại "Đã gửi cho …" và tin từ chối vẫn là chữ thường. Dùng cùng API gửi tin của app Lark (không cần quyền mới). Mỗi gian WhatsApp có công tắc riêng ở Cài đặt → Cài đặt chung → "Chuyển tin về Lark và tự dịch" (mặc định **tắt**; chỉ Quản trị sửa; có nhật ký thay đổi). Bật thì tin khách mới tới đi vào chat riêng của người nhận đã chọn trên Lark kèm bản dịch tiếng Việt; người nhận reply bằng tiếng Việt, botHub dịch sang ngôn ngữ của khách và gửi qua WhatsApp (chỉ trong 24 giờ kể từ tin cuối của khách, chỉ tin chữ).
- **Đường nhận sự kiện (cấu hình ở Lark):** `POST https://bot.example.com/api/lark/events` (Lark Developer Console → app của botHub → Events & Callbacks → Request URL; chế độ HTTP callback, không dùng kết nối dài).
- **Biến môi trường mới (`.env`, nhập bằng `deploy/set-secret.sh`):** `LARK_EVENT_VERIFICATION_TOKEN` (bắt buộc; trống thì đường nhận tắt, trả 404), `LARK_EVENT_ENCRYPT_KEY` (nếu bật Encrypt Key ở Lark thì đặt cùng giá trị; không bật thì để trống). Dùng chung `LARK_APP_ID`/`LARK_APP_SECRET` đã có để gửi tin.
- **Sự kiện và quyền Lark cần thêm:** đăng ký sự kiện `im.message.receive_v1` (Receive messages v2.0); quyền đọc tin nhắn chat riêng gửi cho bot (`im:message.p2p_msg:readonly`) và gửi tin (`im:message:send_as_bot`, đã có cho cảnh báo); bật bot cho app và phát hành phiên bản.
- **Dữ liệu:** bảng `lark_forward_links` (tin Lark ↔ hội thoại) và `lark_event_seen` (chống xử lý trùng sự kiện), worker tự xoá bản ghi quá 30 ngày. Dịch dùng nhà cung cấp AI đã cấu hình. Mỗi gian có thêm hai cài đặt (chỉ Quản trị): `translate_quality` (`fast` = model nền như trước, mặc định; `high` = model dịch chất lượng cao ở `settings.translate_model`, mặc định `cc/claude-sonnet-5-5` của 9router; lỗi thì tự thử lại một lần bằng model nền) và `tone` (văn phong câu gửi đi, tối đa 200 ký tự, trống = trung tính; đưa vào lời nhắc như dữ liệu cấu hình, đã bỏ xuống dòng và dấu rào). **Chỉ dịch khi người nhắn viết tiếng Anh** (`TRANSLATED_LANG` trong `src/lib/translate/translate.ts`): tin tiếng Anh có bản dịch tiếng Việt; tin tiếng Việt, tiếng Trung hay ngôn ngữ khác để nguyên. Chiều trả lời cũng vậy: khách viết tiếng Anh thì câu tiếng Việt được dịch sang tiếng Anh, khách viết ngôn ngữ khác thì gửi nguyên văn câu đã gõ (tin báo lại ghi rõ).
- **Nhắn thẳng từ khung soạn botHub (chỉ người nhận đã cài):** ở gian bật chuyển tin, khi tài khoản botHub có `users.lark_open_id` trùng người nhận gửi tin từ khung soạn thì cũng theo quy tắc trên (`src/inbox/lark-forward/staff-direct.ts`); nhân viên khác ở gian đó hoặc anh ở gian khác thì không dịch. Tin lưu là câu tiếng Anh đã gửi, kèm `meta.original_vi` (câu tiếng Việt gốc, hiện thành dòng nhỏ dưới tin). Tin khách tiếng Anh lưu thêm `meta.vi_translation` (bản dịch lúc chuyển về Lark, không gọi AI lần hai). Cả hai chỉ hiện ở khung chat khi gian còn bật chuyển tin. Dịch hỏng thì không gửi, báo lỗi ở khung soạn và giữ nguyên chữ đã gõ.

### Cài đặt bot đã dọn (duyệt 11/12/2026)
- **Chỉ còn nút đỏ "Tạm dừng toàn bộ"** (cột trái mục Bot, `settings.global_kill`) cùng nút bật/tắt bot của từng gian; cạnh nút luôn có nhãn "Bot đang chạy" hoặc "Bot đang tạm dừng". Bot, Auto inbox và gửi hàng loạt chỉ xét hai thứ này. **Công tắc tổng và lựa chọn "theo công tắc tổng" của gian đã ngừng dùng**: `settings.global_paused` và cột `pages.follow_global` vẫn nằm trong DB nhưng không đọc, không ghi, API không trả; `PUT /api/settings` và `PATCH /api/pages/:id` còn nhận hai trường này từ tab cũ thì bỏ qua. Dữ liệu cũ `global_paused=true` không làm dừng gì nữa.
- **Mục "Thẻ hội thoại" của Cài đặt bot đã bỏ, ba cài đặt `handoff_tag`, `draft_tag`, `unanswered_tag` đã ngừng dùng** (xem mục "Đường Pancake cũ đã gỡ" bên dưới): API không còn nhận hay trả; `PUT /api/settings` từ tab cũ còn gửi ba khoá này thì bỏ qua. Ba dòng cũ vẫn nằm trong bảng `settings`, không đọc, không xoá.
- **Số ngày giữ tin nhắn** (`settings.retention_days`, 7–3650, hiện 90) chuyển từ Cài đặt bot sang Cài đặt (gian) › **Cài đặt chung** › thẻ "Tin nhắn trong botHub" (`web/src/pk/settings/retention-card.tsx`): nhãn "Giữ tin nhắn trong botHub (ngày)", chỉ Quản trị sửa, ghi `audit_log` `SETTINGS_UPDATE`. Giá trị dùng chung cho mọi gian. Thẻ "Đọc và lưu hội thoại" trong Cài đặt bot đổi tên thành "Đọc hội thoại" (số tin bot đọc và hai công tắc thẻ sản phẩm).
- **Nhật ký xử lý tin (bảng `events`) giữ cố định 60 ngày** (chốt 11/12/2026): hằng số `EVENTS_KEEP_DAYS` trong `src/worker/retention.ts`, không theo `retention_days` (đổi `retention_days` không đổi hạn này). Mọi bảng khác trong lượt dọn vẫn theo `retention_days` như cũ. `/bridge-accounts` đọc `events` 60 ngày, khớp hạn giữ.

### Đường Pancake cũ đã gỡ (yêu cầu 11/12/2026)
Trước đây gian có thể nhận tin qua webhook Pancake, bot đọc và ghi thẻ, ghi chú khách qua API Pancake. Đường này không còn gian nào dùng (mọi sự kiện trong bảng `events` đều là `inbox`, không gian nào còn khoá Pancake) nên đã gỡ khỏi mã. Hộp thư botHub (`src/inbox/responder.ts`) không đổi.
- **Đã gỡ:** client Pancake (`src/lib/pancake-client.ts`), đường xử lý sự kiện kiểu Pancake trong `src/worker/pipeline.ts` (`processEvent`, `handoffFailedEvent`; file này giờ chỉ còn phần quyết định câu trả lời: câu mẫu, AI, lưới chặn, dùng chung với hộp thư, bot tạo đơn, màn Thử bot, bộ chấm), webhook `POST /hooks/pancake/<mã>` (giờ trả 404), `POST /api/pages` (thêm page bằng mã kết nối Pancake), `POST /api/pages/import-from-user-token`, `POST /api/turns/:id/release` (gỡ thẻ "Nhân viên đang xử lý" trên Pancake) và nút "Trả cho bot" của trang Hội thoại bot, hộp "Thêm page từ Pancake" và ô "Địa chỉ nhận tin" ở trang Kết nối, vòng phát lại sự kiện mẫu (`npm run replay`).
- **Sự kiện loại lạ còn sót trong hàng chờ** (bất kỳ `event_type` khác `inbox`): worker đánh dấu `skipped`, ghi lý do vào `events.last_error` ("loại sự kiện không còn xử lý: …"), không thử lại, không làm vỡ vòng lặp.
- **Tên cũ giữ nguyên trong DB, không migration:** `pages.pancake_page_id` và `events.pancake_page_id` (nay là mã ngoài của gian: mã page trên nền tảng, hoặc `<kênh>:<tài khoản>` với tin của gian chưa thêm), `pages.page_token_enc` (khoá Pancake cũ, không đọc nữa), giá trị `pages.channel_kind = 'pancake'` (ràng buộc CHECK của DB còn cho phép), bảng `channel_conv_map` (chỉ còn bị xoá khi xoá dữ liệu khách), cột `turns.sent_message_id`. Gian còn `channel_kind = 'pancake'` hiện "Kênh nhận tin cũ đã ngừng" ở trang Kết nối, Quản trị bấm "Chuyển sang app Meta" nếu là Facebook/Instagram.
- **Biến môi trường `WEBHOOK_SECRET`** (đường dẫn bí mật của webhook Pancake) không còn được đọc. Có thể gỡ khỏi `.env` trên VPS lúc nào tiện; để lại cũng không sao. Không còn biến nào khác chỉ dùng cho Pancake.
- Còn nhắc tên Pancake ở chỗ chỉ là mô tả công cụ ngoài mà nhân viên có thể vẫn dùng để gửi tin (mã app trong tin dội về của Meta, chú giải thống kê), tên tính năng làm theo Pancake (biến mẫu `#{FULL_NAME}`, quyền tương đương), và chữ "giao diện kiểu Pancake" chỉ kiểu thiết kế.

### Auto inbox theo từng bài viết (duyệt 11/12/2026)
Khách bình luận dưới bài được bật thì gian tự nhắn riêng (Facebook, Instagram qua Meta), tuỳ ô tích thì thích bình luận (chỉ Facebook), trả lời công khai, ẩn bình luận. Mã: `src/inbox/auto-inbox.ts` (mô hình, Mẫu chung), `src/inbox/text-template.ts` (bộ dựng câu), `src/inbox/comment-rules.ts` (`enqueueCommentRule` xếp việc), `src/worker/comment-rule-sender.ts` (gửi), `src/server/api/pk/auto-inbox.ts` (API), migration `069_post_auto_inbox.sql`, giao diện ở `web/src/pk/posts/auto-inbox-*.tsx` (xem mục "Giao diện" cuối phần này).

**Mô hình dữ liệu**
- `post_auto_inbox`: một dòng mỗi (gian, bài) với `post_ref` = mã bài như màn Bài viết (`post_id` trong meta của hội thoại bình luận). **Không có dòng hoặc `enabled=false` thì không bao giờ chạy; bài mới luôn tắt.** Cột: `enabled`, `enabled_at` (lần bật gần nhất: bình luận có giờ trước mốc này, dung sai 2 giây, không được nhắn), `use_shared_dm` (true = dùng mẫu chung; false = `dm_templates` + ảnh riêng của bài), `dm_templates` (1–10), `match_all` / `keywords` (≤30) / `match_accents`, `once_per_customer`, `hide_comment`, `auto_like`, `auto_reply`, `reply_templates` (rỗng = ngẫu nhiên cả bộ mẫu của gian; có = chỉ bốc trong danh sách này). Dùng bảng mới thay vì `comment_rules` vì cần đúng một dòng mỗi bài, danh sách mẫu, ảnh, hai ô thích/trả lời và không dùng biến cũ `{ten}`, `{gian}`.
- `auto_inbox_files`: ảnh đính kèm tin nhắn riêng, một ảnh cho Mẫu chung (`post_ref` NULL) hoặc một ảnh riêng mỗi bài. Quy tắc giữ tệp: là tài nguyên của mẫu như tệp gắn vào mẫu trả lời nhanh (không tính hạn 7/30 ngày của tin gửi đi, vì mẫu dùng lại nhiều lần): giữ tới khi đổi ảnh, gỡ ảnh hoặc xoá gian; `file-sweep` coi dòng ở đây là tệp còn dùng và dọn tệp mồ côi. Chỉ jpg, png, gif, tối đa 8 MB. Meta tải ảnh qua địa chỉ ký 10 phút `/files/out/<id>` (cùng cơ chế tệp gửi đi); xem trong giao diện qua `GET /api/pk/auto-inbox/files/<id>`.
- `comment_rule_actions` (hàng chờ và nhật ký, dùng chung với luật cũ): thêm `auto_inbox_id`, `like_status`, `deferred_at`.
- Mẫu chung của gian nằm ở `page_settings`: `auto_inbox_shared` (`dm_templates` 1–10 mẫu, `greetings` {morning, afternoon, evening: 1–5 câu mỗi buổi}, `emojis` ≤20), **`private_reply_comment`** (bộ mẫu trả lời bình luận: mẫu, lời kết, xưng hô nam/nữ/chưa rõ, nhãn dán, `enabled` = áp dụng cả khi nhân viên nhắn riêng bằng tay; giữ nguyên dữ liệu và hành vi cũ), **`auto_like_comment`** (thích bình luận khi nhân viên trả lời tay; giữ nguyên hành vi cũ), `comment_rule_limits` (`gap_seconds` 1–30, mặc định 1; `daily_cap` 50–20.000, mặc định 5.000). Ô thích và trả lời của **từng bài** (`auto_like`, `auto_reply`) quyết định việc tự động; hai ô ở mức gian chỉ điều khiển việc nhân viên làm tay. Gian chưa lưu `auto_inbox_shared` thì `GET` trả gợi ý mặc định (`saved:false`) và **không** bật được bài dùng Mẫu chung (409) cho tới khi lưu.

**Bộ dựng câu** (tin nhắn riêng và trả lời bình luận): `#{GENDER}` (xưng hô theo giới tính đã chọn hoặc đoán theo tên, không rõ thì chữ "chưa rõ" của gian), `#{FULL_NAME}`, `#{PAGE_NAME}`, `#{CLOSING}` (lời kết ngẫu nhiên), `#{GREETING}` (sáng 5–11 giờ, chiều 12–17 giờ, tối còn lại, giờ Việt Nam), `#{EMOJI}`, `#{STICKER}` (chỉ trả lời bình luận). Nhóm xoay vòng `{Dạ|Vâng}` chọn ngẫu nhiên một phương án (không lồng; phương án chứa được biến). Mẫu bốc ngẫu nhiên mỗi lần, **nhưng số ngẫu nhiên lấy theo mã bình luận** nên gửi lại cùng bình luận ra đúng câu cũ. Biến kiểu cũ `{ten}`, `{gian}` không dùng trong Auto inbox (báo lỗi khi lưu). Lúc lưu kiểm: biến lạ, ngoặc sai, độ dài lớn nhất sau thay biến (tên 60, gian 80, xưng hô, lời kết, lời chào, biểu tượng dài nhất; nhóm xoay vòng lấy phương án dài nhất) theo giới hạn nền tảng (Instagram 1000, Facebook 2000), cụm cấm (cứng + sổ tay bot của gian). Giá tiền được phép trong mẫu, vì mẫu do nhân viên soạn cho bài viết (thường là bài khuyến mãi), không phải câu AI tự sinh.

**Luồng gửi**
1. `enqueueCommentRule` (worker, mỗi bình luận khách mới): chỉ bài có dòng `post_auto_inbox` đang bật mới chạy (tắt, không có dòng, bình luận cũ hơn lúc bật, hoặc không chứa từ khoá: không làm gì). Luật nhiều tầng cũ (`comment_rules`) đã gỡ khỏi luồng này; bảng và dữ liệu còn trong DB (bản chính 0 dòng, kiểm 11/12/2026), việc cũ trong hàng chờ không thuộc Auto inbox nào bị worker bỏ qua với lý do "luật cũ đã gỡ". Mỗi khách một lần mỗi bài: lần sau ghi `skipped`/`da_nhan_tren_bai`, bot xử lý bình luận như thường.
2. `comment-rule-sender`: kiểm lại lúc gửi (gian bật, không dừng khẩn, Auto inbox của bài còn bật, chưa quá 7 ngày, chưa ai nhắn riêng bình luận này), rồi nhắn riêng, sau đó **ba việc phụ độc lập**: thích (`like_status`), trả lời công khai (`public_status`, có nhãn dán nếu mẫu có `#{STICKER}`, Meta từ chối hình thì gửi lại chỉ chữ), ẩn (`hide_status`). Lỗi việc phụ chỉ ghi vào `error`, không làm hỏng tin đã gửi. Mọi tin tự gửi hiện trong khung chat của hội thoại bình luận và trong nhật ký.
3. **Quá trần ngày không còn bỏ qua**: việc và mọi việc đang chờ của gian được dồn tới 00:00 hôm sau (giờ Việt Nam), nhắn tiếp theo thứ tự cũ trước, miễn còn trong 7 ngày (quá hạn thì `skipped`). Lần đầu bị dồn, hội thoại vào "Chờ nhân viên" (`deferred_at` đánh dấu). Nhân viên nhắn riêng tay bình luận đó (`POST /api/inbox/conversations/:id/comments/:commentId/private-reply`) thì việc chờ chuyển `skipped` ("nhân viên đã nhắn riêng bằng tay"). Tắt bài thì việc chờ đến hạn ngay, worker bỏ qua và chuyển hội thoại cho nhân viên. Việc bỏ qua trước khi chạm Meta không chiếm giãn cách. Khi còn việc đến hạn mà đang chờ giãn cách, vòng gửi quét mỗi 250 ms (không phải 1 giây) để đạt khoảng 1 tin mỗi giây.
4. **Ảnh trong tin nhắn riêng** (Meta: mọi loại tin của Send API dùng được cho private reply, nhưng chỉ **một** tin mỗi bình luận, và một tin chữ không đi chung ảnh rời): ảnh gửi dưới dạng **thẻ generic** (`image_url` + `title` ≤80 + `subtitle` ≤80), nên chữ chỉ đi cùng ảnh khi cả câu ≤160 ký tự. Câu dài hơn: gửi chữ, bỏ ảnh, ghi `ảnh không gửi được: câu dài quá 160 ký tự…` vào `error` của lần chạy. Meta từ chối thẻ (chắc chắn chưa gửi): gửi lại một lần chỉ chữ, ghi `ảnh không gửi được (<mã lỗi>), đã gửi chữ`. **Chưa thử với Meta thật** (cần điều phối cho gửi thử một tin): thẻ generic có được nhận trong private reply Facebook và Instagram không, và Meta có tải được địa chỉ ký không.

**API** (gắn ở `/api/pk/auto-inbox`; xem: mọi người có quyền với gian, ngoài phạm vi 404; sửa: Trưởng nhóm CS trở lên, thiếu vai 403 `Chỉ Trưởng nhóm CS trở lên sửa được Auto inbox`; mọi lần sửa ghi `audit_log`; lỗi dạng `{ "error": "<tiếng Việt, nói rõ chỗ sai>" }`, 400 dữ liệu sai, 404 không thấy, 409 chưa đủ điều kiện bật)
| Đường dẫn | Việc |
|---|---|
| `GET /:pageId` | Tổng quan cho hộp "Mẫu chung": `supported`, `platform`, `can_edit`, `can_like`, `shared` {`dm_templates`, `greetings`, `emojis`, `saved`, `image`}, `reply` (= `private_reply_comment` + `saved`), `auto_like_comment`, `limits`, `bounds`, `defaults`, `variables` (danh sách biến, dùng cho nút chèn biến), `rotation_help`, `text_limit`, `counts` {`enabled_posts`, `pending`}, `recent` (20 lần chạy) |
| `PUT /:pageId/shared` | Lưu Mẫu chung, **mỗi phần tuỳ chọn, ít nhất một**: `dm_templates` (1–10 chuỗi ≤1000), `greetings`, `emojis`, `reply` (đủ trường của `private_reply_comment`: `enabled`, `templates`, `closings`, `male`, `female`, `unknown`, `stickers`), `auto_like_comment` (bool), `limits` {`gap_seconds` 1–30, `daily_cap` 50–20000}. Trả `{ok:true}`. `reply` và `auto_like_comment` ghi như màn Cài đặt chung (có lịch sử, khôi phục được) |
| `PUT /:pageId/shared/image` | Multipart, trường `file` (jpg, png, gif ≤8 MB). Trả `{image:{id,name,mime,size,url}}`; thay ảnh cũ |
| `DELETE /:pageId/shared/image` | Gỡ ảnh Mẫu chung (404 nếu chưa có) |
| `GET /files/:id` | Xem ảnh đã tải (cần quyền với gian) |
| `GET /:pageId/posts` | Các bài đã có cấu hình: `items[]` {`id`, `post_ref`, `enabled`, `auto_like`, `auto_reply`, `hide_comment`, `pending`}, `counts` |
| `GET /:pageId/posts/:postRef` | Cấu hình một bài (bài chưa có dòng: mặc định, `exists:false`, `enabled:false`): `enabled`, `enabled_at`, `use_shared_dm`, `dm_templates`, `match_all`, `keywords`, `match_accents`, `once_per_customer`, `hide_comment`, `auto_like`, `auto_reply`, `reply_templates`, `image`, `pending`, `can_edit` |
| `PUT /:pageId/posts/:postRef` | Lưu cấu hình (tạo nếu chưa có). Thân: các trường trên (mặc định `use_shared_dm:true`, `match_all:true`, `once_per_customer:true`, còn lại false/rỗng) + `enabled` tuỳ chọn (không gửi thì giữ trạng thái; bài mới tắt). Lỗi: bài không có hội thoại bình luận 404; thiếu từ khoá khi `match_all:false`, nội dung riêng không có mẫu, mẫu sai, `auto_like` trên Instagram: 400; bật mà dùng Mẫu chung chưa lưu: 409. Trả như `GET` |
| `PUT /:pageId/posts/:postRef/enabled` | `{enabled:boolean}`: bật/tắt nhanh, giữ cấu hình (bài chưa có dòng: tạo với mặc định, dùng Mẫu chung). Trả như `GET` |
| `PUT` / `DELETE /:pageId/posts/:postRef/image` | Ảnh riêng của bài (khi `use_shared_dm:false`); như ảnh Mẫu chung |
| `GET /:pageId/log?post_ref=` | 20 lần chạy gần nhất (của gian, hoặc của một bài): `status` (`queued`,`running`,`sent`,`failed`,`skipped`), `private_status`, `public_status`, `hide_status`, `like_status`, `error` (lý do, ghi chú lỗi việc phụ, "ảnh không gửi được…"), `deferred_at` (bị dồn sang hôm sau), `post_ref` |
| `POST /:pageId/preview` | Xem trước, không gửi, không ghi. Thân: `kind:'dm'|'reply'`, `templates` (mẫu đang soạn; bỏ trống = mẫu đã lưu, hoặc của bài nếu có `post_ref`), `variables` {`male`,`female`,`unknown`,`closings`,`greetings`,`emojis`} (đang soạn, tuỳ chọn), `full_name` (mặc định "Lan"), `count` 1–5. Trả `{male:[…], female:[…], unknown:[…]}`. Mẫu sai: 400 như lúc lưu |
| `GET /api/pk/posts?...&auto_inbox=on|off` | Danh sách bài của màn Bài viết, thêm mỗi bài `auto_inbox_id`, `auto_inbox_enabled`, `auto_inbox_pending` (bình luận đang chờ nhắn, còn trong 7 ngày); lọc `auto_inbox=on` (chỉ bài đang bật) hoặc `off`; thân trả thêm `auto_inbox_on` (số bài đang bật ở các gian đang xem) |

**API đã gỡ** (11/12/2026): `/api/pk/automation/comment-rules/...` (quản lý luật cũ) không còn (404). `PUT /api/pk/settings/:pageId/values` với `private_reply_comment`, `auto_like_comment` vẫn chạy (hộp Mẫu chung ghi cùng hai khoá này; lịch sử cài đặt dùng chung). Nhật ký `recent` của gian gồm mọi việc Auto inbox (`rule_name` không còn).

**Giao diện** (trang Bài viết, `/p/<gian>/post`)
- Mỗi dòng bài của gian Facebook, Instagram có công tắc **Auto inbox**, nút bánh răng và số bình luận đang chờ nhắn (khi lớn hơn 0). Chỉ Trưởng nhóm CS trở lên bật, sửa được; người khác thấy trạng thái nhưng công tắc và bánh răng bị khoá. Đầu trang: nút **Mẫu chung** (nhiều gian trong phạm vi thì chọn gian), bộ lọc **Đang bật Auto inbox** kèm số bài đang bật (`auto_inbox_on`).
- Bật bài khi gian chưa lưu Mẫu chung và bài dùng Mẫu chung: máy chủ trả 409, giao diện mở hộp Mẫu chung kèm lời nhắc; lưu xong bài vừa chọn được bật.
- **Bánh răng của bài** (một hộp rộng 720 px, `auto-inbox-post-modal.tsx`): đầu hộp là ảnh, dòng đầu nội dung, nền tảng · giờ đăng · số bình luận · "Xem bài" của bài đang cài, kèm **công tắc Auto inbox của chính bài** (cùng hàm `toggleAuto` với công tắc ở bảng, gồm cả trường hợp 409 chưa có Mẫu chung). Bốn khối: **Tin nhắn riêng** (nút hai nhánh "Mẫu chung" | "Riêng cho bài này"; Mẫu chung thì hiện dòng "Khách sẽ nhận một trong N mẫu", tối đa 3 bong bóng chat dựng từ `POST /preview` cho khách nam và nữ, ảnh của Mẫu chung, link "Sửa Mẫu chung"; gian chưa lưu Mẫu chung thì nút "Soạn Mẫu chung"; riêng thì ô soạn 1–10 mẫu, ảnh riêng và xem trước bong bóng) · **Gửi cho** (mọi bình luận | có từ khoá, kèm "Khớp đúng dấu"; ô "Mỗi khách chỉ nhắn một lần trên bài này") · **Làm kèm sau khi nhắn riêng** (thích, trả lời bình luận kèm "ngẫu nhiên trong N mẫu" hoặc "M mẫu đã chọn" và link "Chọn mẫu", ẩn bình luận) · chân hộp có "Nhật ký của bài · K đang chờ" (mở bảng 20 lần chạy ngay trong hộp), Đóng, Lưu. Hàm thuần (chọn bong bóng, dòng tóm tắt, đếm mẫu đã chọn) ở `auto-inbox-lib.ts`, có test ở `test/auto-inbox-web.test.ts`; xem trước dạng bong bóng ở `auto-inbox-chat.tsx`.
- **Mẫu chung** (năm tab, rộng 920 px): Tin nhắn riêng (mẫu, ảnh) · Trả lời và thích bình luận (ô "Áp dụng cả khi nhân viên nhắn riêng bằng tay" = công tắc `private_reply_comment.enabled`, ô tự thích = `auto_like_comment`, bộ mẫu trả lời, lời kết, nhãn dán) · Danh sách dùng cho biến (xưng hô, lời kết, lời chào, biểu tượng) · Nhịp gửi (hai số đang đặt hiện to kèm đơn vị và khoảng cho phép) · Nhật ký. Hai tab đầu chia hai cột: bên trái ô soạn (tối thiểu 3 dòng, nút chèn biến một hàng, bộ đếm), bên phải cột xem trước dạng bong bóng chat (nhãn Khách nam, Khách nữ, nút làm mới, ảnh đính kèm) dính theo khi cuộn. Lời kết sửa được ở tab 2 và tab 3 (cùng một dữ liệu). Lỗi khi lưu hiện cạnh ô sai.
- **Cài đặt gian đã gọn:** bỏ mục "Bình luận → nhắn riêng" (đường dẫn `/p/<gian>/setting/comment-rules` chuyển sang trang Bài viết), bỏ thẻ "Trả lời bình luận khi nhắn riêng" và ô "Tự động thích bình luận khi trả lời" ở Cài đặt chung; còn một dòng dẫn sang Bài viết › Mẫu chung. Dữ liệu và hành vi cũ giữ nguyên: nhân viên nhắn riêng tay thì gian tự trả lời bình luận theo bộ mẫu (khi ô áp dụng bật), nhân viên trả lời thì tự thích (khi ô tự thích bật).

## 4. Vận hành hằng ngày
### Cài bản mới (deploy)
Chạy từ máy có mã nguồn:
```bash
# 1. Kiểm
npm run typecheck && npm test && npm run test:db && npm run build
# 2. Sao lưu trên VPS (DB, .env, ảnh docker để hoàn tác)
ssh bothub-vps 'TS=$(date +%Y%m%d-%H%M); docker exec bot-cs-db pg_dump -U botcs botcs | gzip > ~/bot-cs-backups/db-$TS.sql.gz; cp ~/bot-cs/.env ~/bot-cs-backups/env-$TS; chmod 600 ~/bot-cs-backups/env-$TS; for s in server worker; do docker tag $(docker inspect bot-cs-$s --format "{{.Image}}") bot-cs-$s:rollback-$TS; done'
# 3. Đưa mã lên (không kèm .env, data, node_modules, dist)
rsync -rc --exclude-from=deploy/rsync-exclude.txt ./ bothub-vps:bot-cs/
# 4. Dựng lại và chạy migration
ssh bothub-vps 'cd ~/bot-cs && docker compose up -d --build && docker exec bot-cs-server npm run -s migrate'
# 5. Kiểm
curl -s https://bot.example.com/healthz
```
Giờ VPS là UTC, tên bản sao lưu theo giờ UTC.

Lưu ý:
- Có migration mới thì worker có thể ghi vài dòng lỗi trong vài giây đầu (bảng chưa có). Hết sau khi bước 4 chạy migration xong, không cần làm gì.
- Không rsync khi đang có người sửa mã dở: cây mã nào trên máy cũng sẽ được dựng lên bản chính.

### Hoàn tác
```bash
ssh bothub-vps
cd ~/bot-cs
docker tag bot-cs-server:rollback-<TS> bot-cs-bot-cs-server:latest
docker tag bot-cs-worker:rollback-<TS> bot-cs-bot-cs-worker:latest
docker compose up -d --no-build
# Nếu migration làm hỏng dữ liệu: khôi phục DB
gunzip -c ~/bot-cs-backups/db-<TS>.sql.gz | docker exec -i bot-cs-db psql -U botcs -d botcs
```
Migration chỉ thêm bảng, cột (không xoá), nên thường chỉ cần hoàn tác ảnh docker.

### Xem log
```bash
ssh bothub-vps 'docker logs --since 30m bot-cs-server'
ssh bothub-vps 'docker logs --since 30m bot-cs-worker'
```
Log không chứa token, khoá hay nội dung chat (đường dẫn `/hooks/*` được che).

### Sao lưu
- **Hằng đêm:** `deploy/backup.sh` (đặt cron, xem `deploy/DEPLOY.md` mục 7) dump DB `botcs` ra máy chủ. Nên đẩy thêm một bản ra nơi lưu ngoài máy chủ và giữ ít nhất 30 ngày.
- **Tệp bí mật và tệp người dùng:** sao lưu `.env` và volume `bot-cs-uploads` cùng lượt, mã hoá trước khi đưa ra ngoài; khoá giải mã để ngoài máy chủ.
- **Trước mỗi lần cài:** bản chụp tay ở `~/bot-cs-backups/` (mục "Cài bản mới").

## 5. Phát triển
```bash
npm install && npm --prefix web install
cp .env.example .env && chmod 600 .env
deploy/set-secret.sh --generate ENCRYPTION_KEY SESSION_SECRET
# Postgres cục bộ, sửa DATABASE_URL
npm run migrate
npm run dev:server   # http://127.0.0.1:3410/admin
npm run dev:worker
npm run dev:web      # Vite, proxy /api về server
```
- `npm test`: bài kiểm không cần DB. `npm run test:db`: bài kiểm cần Postgres (`TEST_DATABASE_URL`).
- Mỗi thay đổi DB là một tệp mới trong `db/migrations/`, số tiếp theo, chỉ thêm, không sửa tệp cũ.
- Quy ước commit: conventional commits (`feat:`, `fix:`…), tiếng Việt hoặc Anh, không ghi mã kế hoạch.

## 6. Tài liệu liên quan
- Cài lần đầu: `deploy/DEPLOY.md`
