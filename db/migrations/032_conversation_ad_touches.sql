-- Mỗi lần khách bấm quảng cáo (hoặc bài đẩy) dẫn vào hội thoại (duyệt 04/12/2026):
-- conversations.source_ref chỉ giữ lần gần nhất nên quảng cáo bám đuổi được tính hết đơn; bảng này giữ đủ các lần để tính
-- quảng cáo đầu tiên, gần nhất và số lần bấm lại. Chỉ thêm bảng mới; mã cũ không đụng tới.
-- Cài: chạy migration này TRƯỚC khi khởi động mã mới (deploy/DEPLOY.md).
CREATE TABLE IF NOT EXISTS conversation_ad_touches (
  id BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  ad_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'ad',   -- 'ad' quảng cáo, 'post' bài đẩy
  at TIMESTAMPTZ NOT NULL,           -- lúc khách bấm (theo sự kiện Meta)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (conversation_id, ad_id, at)
);
CREATE INDEX IF NOT EXISTS conversation_ad_touches_conv_idx ON conversation_ad_touches (conversation_id, at);
CREATE INDEX IF NOT EXISTS conversation_ad_touches_ad_idx ON conversation_ad_touches (ad_id, at);

-- Điền ngược phần đã có: tin đầu mang ad_id (lần bấm kèm tin) và nguồn gần nhất của hội thoại.
-- Các lần bấm lại trước migration không còn dấu vết nên không điền được.
INSERT INTO conversation_ad_touches (conversation_id, ad_id, kind, at)
SELECT m.conversation_id, m.meta->>'ad_id', 'ad', m.at FROM messages m WHERE m.meta ? 'ad_id'
ON CONFLICT DO NOTHING;
INSERT INTO conversation_ad_touches (conversation_id, ad_id, kind, at)
SELECT c.id, c.source_ref->>'id', COALESCE(c.source_ref->>'type', 'ad'), (c.source_ref->>'at')::timestamptz
FROM conversations c WHERE c.source_ref ? 'id' AND c.source_ref ? 'at'
ON CONFLICT DO NOTHING;
