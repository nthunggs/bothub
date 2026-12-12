// Gửi thẻ đơn hàng cho khách sau khi tạo đơn Sapo (nhân viên tích "Gửi thẻ đơn hàng cho khách"): một thẻ (Messenger: thẻ hoá đơn; kênh khác: tin chữ
// tóm tắt) rồi một tin xác nhận theo mẫu của gian. Hai tin đi qua đúng đường gửi của nhân viên (ghi vào bảng tin nhắn trước, sendToChannel, đánh dấu kết quả),
// nên hiện trong hội thoại với tên người gửi, có nhật ký, và tin dội về của Meta không tạo dòng trùng.
// - Lỗi gửi (quá 24 giờ, kênh từ chối...) KHÔNG làm hỏng việc tạo đơn: draft_orders.card_status = 'failed' kèm lý do, gửi lại được.
// - Chống gửi trùng: khoá card_status = 'sending' bằng một câu UPDATE có điều kiện (như approve_started_at), mỗi tin một khoá idempotency
//   theo mã đơn nháp và lần thử; lần gửi lại chỉ gửi phần chưa tới khách (đã 'sent' thì bỏ qua).
// - Hội thoại bình luận không gửi thẻ (tin sẽ thành bình luận công khai): card_status = 'skipped'.
// Nhật ký chỉ ghi mã và kết quả, không ghi tên, số điện thoại, địa chỉ.
import { one, query } from '../db/index.js';
import { inboxRepo } from '../inbox/repo.js';
import { defaultConfirmText, fillTemplate, moneyVi, receiptPayload, summaryText, type OrderCard } from '../inbox/order-card.js';
import { sendErrorNote, sendToChannel } from '../inbox/send.js';
import type { SapoClient } from '../lib/sapo/client.js';
import { applySignature } from './pk-settings/registry.js';
import { audit } from './audit.js';
import type { LoadedConv } from './api/inbox.js';
import { isMarketplace } from './api/send-products.js';

export interface DeliverDeps {
  send?: typeof sendToChannel;
  /** Client Sapo của gian để lấy ảnh, phân loại từ danh mục đã đệm; null thì thẻ không có ảnh */
  sapo?: SapoClient | null;
}

/** Khoá "đang gửi thẻ": chỉ một lượt thắng; đã gửi rồi hoặc đang gửi thì false. Khoá treo quá 5 phút (tiến trình chết giữa chừng) thì cho gửi lại. */
export async function claimOrderCard(draftId: number, convId: number): Promise<boolean> {
  const r = await one(
    `UPDATE draft_orders SET card_status='sending', card_error=NULL, updated_at=now()
     WHERE id=$1 AND conversation_id=$2 AND status='approved'
       AND (card_status IS NULL OR card_status IN ('failed','skipped') OR (card_status='sending' AND updated_at < now() - interval '5 minutes')) RETURNING id`,
    [draftId, convId],
  );
  return !!r;
}

/** Ghi nhận không gửi thẻ (nhân viên bỏ tích) */
export async function skipOrderCard(draftId: number, why: string | null = null): Promise<void> {
  await query("UPDATE draft_orders SET card_status='skipped', card_error=$2, updated_at=now() WHERE id=$1 AND card_status IS NULL", [draftId, why]);
}

interface Row {
  customer_name: string | null; address: string | null; discount_vnd: number; shipping_fee_vnd: number; sapo_order_name: string | null; sapo_order_id: string | null; sapo_total_vnd: string | null;
}

async function buildCard(draftId: number, sapo: SapoClient | null): Promise<{ card: OrderCard; address: string }> {
  const d = (await one<Row>('SELECT customer_name, address, discount_vnd, shipping_fee_vnd, sapo_order_name, sapo_order_id, sapo_total_vnd::text AS sapo_total_vnd FROM draft_orders WHERE id=$1', [draftId]))!;
  const lines = await query<{ variant_id: string; title: string; sku: string | null; price_vnd: string; qty: number; discount_vnd: string }>(
    'SELECT variant_id, title, sku, price_vnd::text AS price_vnd, qty, discount_vnd::text AS discount_vnd FROM draft_order_lines WHERE draft_order_id=$1 ORDER BY title, variant_id', [draftId],
  );
  // Ảnh và phân loại lấy từ danh mục Sapo đã đệm (chờ tối đa 3 giây, không có thì thẻ không ảnh)
  let byId = new Map<string, { image_url: string | null; variant: string | null }>();
  if (sapo) {
    try {
      const cat = await Promise.race([sapo.listCatalog(), new Promise<never>((_r, rej) => setTimeout(() => rej(new Error('timeout')), 3000))]);
      byId = new Map(cat.map((v) => [v.variant_id, { image_url: v.image_url ?? null, variant: v.variant ?? null }]));
    } catch {
      // thẻ không ảnh
    }
  }
  const items = lines.map((l) => ({ title: l.title, sku: l.sku, variant: byId.get(l.variant_id)?.variant ?? null, qty: Number(l.qty), price_vnd: Number(l.price_vnd), image_url: byId.get(l.variant_id)?.image_url ?? null }));
  const subtotal = items.reduce((a, i) => a + i.price_vnd * i.qty, 0);
  // Từng món ghi giá gốc; dòng "Giảm giá" = giảm cả đơn + giảm từng dòng
  const discount = Number(d.discount_vnd) + lines.reduce((a, l) => a + Number(l.discount_vnd) * Number(l.qty), 0);
  const shipping = Number(d.shipping_fee_vnd);
  // Tổng lấy từ số Sapo tính lúc tạo đơn; chỉ khi Sapo không trả mới tự tính
  const total = d.sapo_total_vnd !== null ? Number(d.sapo_total_vnd) : subtotal - discount + shipping;
  return { card: { order_name: d.sapo_order_name ?? '', sapo_order_id: d.sapo_order_id, customer_name: d.customer_name ?? '', items, subtotal_vnd: subtotal, shipping_vnd: shipping, discount_vnd: discount, total_vnd: total }, address: d.address ?? '' };
}

/**
 * Gửi thẻ và tin xác nhận. Gọi SAU khi claimOrderCard thành công. Không ném lỗi: kết quả ghi vào card_status ('sent' hoặc 'failed' kèm lý do).
 */
export async function deliverOrderCard(a: { draftId: number; convId: number; conv: LoadedConv; user: { id: number }; deps?: DeliverDeps }): Promise<{ ok: boolean; error?: string }> {
  const { draftId, convId, conv, user } = a;
  const send = a.deps?.send ?? sendToChannel;
  const finish = async (ok: boolean, error: string | null): Promise<{ ok: boolean; error?: string }> => {
    await query(
      `UPDATE draft_orders SET card_status=$2, card_error=$3, card_sent_at = CASE WHEN $2 = 'sent' THEN now() ELSE card_sent_at END, updated_at=now() WHERE id=$1`,
      [draftId, ok ? 'sent' : 'failed', error ? error.slice(0, 300) : null],
    );
    await audit(user.id, 'ORDER_CARD_SEND', 'draft_order', draftId, undefined, { conversation_id: convId, ok, ...(error ? { error: error.slice(0, 120) } : {}) });
    return ok ? { ok: true } : { ok: false, error: error ?? 'không gửi được' };
  };
  try {
    // Gian sàn: không đưa tên, giá, link web vào chat sàn (sàn phạt gian hàng); thẻ đơn hàng không gửi
    if (isMarketplace(conv.channel_kind, conv.platform)) {
      await query("UPDATE draft_orders SET card_status='skipped', card_error='Gian sàn không gửi thẻ đơn hàng vào chat sàn', updated_at=now() WHERE id=$1", [draftId]);
      return { ok: false, error: 'marketplace_channel' };
    }
    // Hội thoại bình luận: tin gửi vào sẽ thành bình luận công khai, không gửi thẻ
    if (conv.channel_kind === 'meta' && conv.external_id.startsWith('c:')) {
      await query("UPDATE draft_orders SET card_status='skipped', card_error='Hội thoại bình luận: không gửi thẻ đơn hàng (nhắn riêng cho khách rồi gửi)', updated_at=now() WHERE id=$1", [draftId]);
      return { ok: false, error: 'comment_conversation' };
    }
    if (!(await inboxRepo.claimForReply(convId, user.id, true))) return await finish(false, 'Hội thoại đang do người khác giữ, nhờ họ gửi hoặc nhận lại hội thoại rồi gửi lại thẻ');
    const { card, address } = await buildCard(draftId, a.deps?.sapo ?? null);
    const page = await one<{ name: string; order_confirm_text: string | null }>('SELECT name, order_confirm_text FROM pages WHERE id=$1', [conv.page_id]);
    const sig = await one<{ value: unknown }>("SELECT value FROM page_settings WHERE page_id=$1 AND key='signature'", [conv.page_id]);
    // Tên cửa hàng trên Sapo (store.json, đã đệm); không đọc được thì dùng tên gian
    const shopName = await (a.deps?.sapo?.storeName() ?? Promise.resolve(null)).catch(() => null);
    const confirm = fillTemplate(page?.order_confirm_text?.trim() || defaultConfirmText(address.trim() !== ''), {
      ten: card.customer_name || 'quý khách', ma_don: card.order_name, tong_tien: moneyVi(card.total_vnd), dia_chi: address, ten_gian: page?.name ?? 'Shop', ten_shop: shopName ?? page?.name ?? 'Shop',
    });
    const lastCustomer = await one<{ external_id: string | null }>("SELECT external_id FROM messages WHERE conversation_id=$1 AND sender='customer' ORDER BY at DESC LIMIT 1", [convId]);
    // Phần đã tới khách ở lần thử trước thì bỏ qua (gửi lại chỉ gửi phần còn thiếu)
    const prior = await query<{ idempotency_key: string; send_status: string | null }>('SELECT idempotency_key, send_status FROM messages WHERE conversation_id=$1 AND idempotency_key LIKE $2', [convId, `ordercard:${draftId}:%`]);
    const sentBefore = (part: string): boolean => prior.some((p) => p.send_status === 'sent' && p.idempotency_key.startsWith(`ordercard:${draftId}:${part}:`));
    const attempt = (part: string): number => prior.filter((p) => p.idempotency_key.startsWith(`ordercard:${draftId}:${part}:`)).length + 1;

    const receipt = conv.channel_kind === 'meta' && conv.platform === 'facebook' && conv.external_id.startsWith('m:');
    const parts: { part: 'card' | 'text'; text: string; meta: Record<string, unknown> | null; template?: Record<string, unknown> }[] = [
      receipt ? { part: 'card', text: '', meta: { message_type: 'order_card', order_card: card }, template: receiptPayload(card) } : { part: 'card', text: summaryText(card), meta: { message_type: 'order_card', order_card: card } },
      { part: 'text', text: applySignature(confirm, sig?.value), meta: null },
    ];
    for (const p of parts) {
      if (sentBefore(p.part)) continue;
      const key = `ordercard:${draftId}:${p.part}:${attempt(p.part)}`;
      const msgId = await inboxRepo.insertOutgoing(convId, 'staff', p.text, key, user.id, [], p.meta);
      if (msgId === null) return await finish(false, 'Thẻ đơn hàng đang được gửi, đợi một chút');
      const r = await send({
        channel: conv.channel_kind, platform: conv.platform, account: conv.account, conversationExternalId: conv.external_id, replyToMessageId: lastCustomer?.external_id ?? null,
        text: p.text, idempotencyKey: key, sentBy: 'staff', ...(p.template ? { metaTemplate: p.template } : {}),
      });
      if (r.ok) await inboxRepo.markOutgoing(msgId, 'sent', r.messageId, null, r.extraIds ?? []);
      else {
        await inboxRepo.markOutgoing(msgId, r.unknownOutcome ? 'unknown' : 'failed', null, r.error);
        if (r.unknownOutcome) await inboxRepo.flagCheck(convId, sendErrorNote(r.error));
        return await finish(false, `${p.part === 'card' ? 'Thẻ đơn hàng' : 'Tin xác nhận'}: ${sendErrorNote(r.error)}`);
      }
    }
    await inboxRepo.markRead(convId, user.id);
    return await finish(true, null);
  } catch (e) {
    // Lỗi lạ giữa chừng: không để khoá 'sending' treo, ghi lỗi để nhân viên gửi lại
    return finish(false, `Lỗi khi gửi thẻ đơn hàng (${(e as Error).name})`).catch(() => ({ ok: false, error: 'internal' }));
  }
}
