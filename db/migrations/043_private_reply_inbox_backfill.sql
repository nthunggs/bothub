-- Hội thoại hộp thư sinh ra sau khi nhắn riêng từ bình luận bị trống tên khách và trống nội dung (tin nhắn riêng chỉ nằm ở hội thoại bình luận).
-- Bù cho các lần nhắn riêng đã có mã khách: tên và ảnh khách lấy từ hội thoại bình luận, chép tin nhắn riêng sang hội thoại hộp thư.
-- Hội thoại hộp thư chưa có tin khách, chưa ai nhận thì để "đã xong" (khách trả lời sẽ mở lại vào Chờ nhân viên). Chạy lại không ghi trùng.

UPDATE conversations ic SET
  customer_name = src.customer_name,
  customer_external_id = COALESCE(ic.customer_external_id, src.recipient_id),
  customer_avatar_url = COALESCE(ic.customer_avatar_url, src.customer_avatar_url),
  customer_avatar_at = COALESCE(ic.customer_avatar_at, src.customer_avatar_at)
FROM (
  SELECT DISTINCT ON (pr.page_id, pr.recipient_id) pr.page_id, pr.recipient_id, cc.customer_name, cc.customer_avatar_url, cc.customer_avatar_at
  FROM private_replies pr
  JOIN messages cm ON cm.external_id = pr.comment_id AND cm.sender = 'customer'
  JOIN conversations cc ON cc.id = cm.conversation_id AND cc.page_id = pr.page_id
  WHERE pr.recipient_id IS NOT NULL AND cc.customer_name IS NOT NULL
  ORDER BY pr.page_id, pr.recipient_id, pr.sent_at DESC
) src
WHERE ic.page_id = src.page_id AND ic.external_id = 'm:' || src.recipient_id AND ic.customer_name IS NULL;

-- Tin nhắn riêng của đúng lần gửi đó: cùng hội thoại bình luận và gửi sát giờ ghi nhận (một luồng bình luận có thể có nhiều người)
INSERT INTO messages (conversation_id, external_id, sender, staff_user_id, text, meta, at, created_at, send_status)
SELECT DISTINCT ON (ic.id, pm.external_id) ic.id, pm.external_id, pm.sender, pm.staff_user_id, pm.text, pm.meta, pm.at, pm.created_at, 'sent'
FROM private_replies pr
JOIN messages cm ON cm.external_id = pr.comment_id AND cm.sender = 'customer'
JOIN conversations cc ON cc.id = cm.conversation_id AND cc.page_id = pr.page_id
JOIN conversations ic ON ic.page_id = pr.page_id AND ic.external_id = 'm:' || pr.recipient_id
JOIN messages pm ON pm.conversation_id = cc.id AND pm.meta->>'message_type' = 'private_reply' AND pm.send_status = 'sent' AND pm.external_id IS NOT NULL
  AND pm.at BETWEEN pr.sent_at - interval '2 minutes' AND pr.sent_at + interval '10 seconds'
WHERE pr.recipient_id IS NOT NULL
ORDER BY ic.id, pm.external_id
ON CONFLICT (conversation_id, external_id) WHERE external_id IS NOT NULL DO NOTHING;

UPDATE conversations ic SET
  last_message_at = l.at,
  last_preview = left(l.text, 140),
  closed_from = CASE WHEN ic.status = 'bot' AND ic.last_customer_at IS NULL AND ic.assignee_user_id IS NULL THEN 'staff' ELSE ic.closed_from END,
  status = CASE WHEN ic.status = 'bot' AND ic.last_customer_at IS NULL AND ic.assignee_user_id IS NULL THEN 'closed' ELSE ic.status END
FROM (
  SELECT DISTINCT ON (conversation_id) conversation_id, at, text FROM messages WHERE meta->>'message_type' = 'private_reply' ORDER BY conversation_id, at DESC
) l
WHERE l.conversation_id = ic.id AND ic.source = 'inbox' AND ic.last_message_at IS NULL;
