// Nhận tin từ Meta và cầu nối app sàn: ghi vào hàng chờ rồi trả lời ngay, không xử lý nặng ở đây.
// Gian chỉ nhận sự kiện từ đúng kênh đã chọn (pages.channel_kind); kênh khác ghi 'skipped' để không xử lý hai lần.
import { Hono } from 'hono';
import { integ } from '../lib/integration-config.js';
import { log } from './logger.js';
import { metaToInbound, parseMetaWebhook } from '../channels/meta/parse.js';
import { shouldLogRejectedWebhook, unverifiedWebhookObject, verifyMetaSignatureAny, verifyTokenMatches } from '../channels/meta/signature.js';
import { ownMetaAppIds, webhookSecrets } from '../channels/meta/apps.js';
import { isWhatsappPayload, parseWhatsappWebhook } from '../channels/whatsapp/parse.js';
import { applyWhatsappAccountUpdate, applyWhatsappContacts, applyWhatsappStatus } from '../channels/whatsapp/status.js';
import { bridgeTarget } from '../channels/bridge/client.js';
import { parseBridgeEvents } from '../channels/bridge/parse.js';
import { verifyBridge } from '../channels/bridge/signature.js';
import { applyWaQrStatus, parseWaQrStatus } from '../channels/whatsapp-qr/status.js';
import { queueInbound } from '../inbox/queue-inbound.js';
import type { BridgeSource } from '../inbox/types.js';

export const hookRoutes = new Hono();

const MAX_BODY = 1_000_000;

// ---- Meta (Facebook, Instagram, WhatsApp): app chính (META_APP_ID) và app thứ hai (META_APP2_ID) gửi thẳng về cùng địa chỉ.
// Hai app dùng chung verify token; chữ ký khớp secret của app nào cũng nhận. WhatsApp ở app theo META_WA_APP.
hookRoutes.get('/meta', (c) => {
  if (!webhookSecrets().length) return c.notFound();
  if (c.req.query('hub.mode') !== 'subscribe' || !verifyTokenMatches(c.req.query('hub.verify_token'), integ().META_VERIFY_TOKEN)) return c.text('forbidden', 403);
  return c.text(c.req.query('hub.challenge') ?? '');
});

hookRoutes.post('/meta', async (c) => {
  const secrets = webhookSecrets();
  if (!secrets.length) return c.notFound();
  const raw = Buffer.from(await c.req.arrayBuffer());
  if (raw.length > MAX_BODY) return c.json({ ok: false }, 413);
  const signature = c.req.header('x-hub-signature-256');
  if (!verifyMetaSignatureAny(raw, signature, secrets)) {
    // Từ chối mà không ghi gì thì không phân biệt được "Meta không gửi" với "Meta gửi nhưng ký bằng khoá khác" (vd. phần Instagram của app)
    const object = unverifiedWebhookObject(raw);
    if (shouldLogRejectedWebhook(object)) log.warn({ object, bytes: raw.length, hasSignature: Boolean(signature) }, 'Webhook Meta sai chữ ký, đã từ chối');
    return c.json({ ok: false }, 401);
  }
  let body: unknown;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    return c.json({ ok: false }, 400);
  }
  // WhatsApp Business (cùng chữ ký, app nào cũng nhận): tin khách, trạng thái gửi, tin nhân viên gõ trên điện thoại, lịch sử đồng bộ, account_update
  if (isWhatsappPayload(body)) {
    try {
      const wa = parseWhatsappWebhook(body);
      for (const m of wa.messages) await queueInbound(m);
      for (const s of wa.statuses) await applyWhatsappStatus(s);
      if (wa.contacts.length) await applyWhatsappContacts(wa.contacts);
      for (const u of wa.accountUpdates) await applyWhatsappAccountUpdate(u);
    } catch (e) {
      log.error({ err: (e as Error).message }, 'Không ghi được sự kiện WhatsApp');
      return c.json({ ok: false }, 500);
    }
    return c.json({ ok: true });
  }
  // Page tự bình luận cấp 1 trên bài của mình: không phải hội thoại với khách
  const events = parseMetaWebhook(body, ownMetaAppIds()).filter((e) => !(e.kind === 'comment' && e.fromPage && (e.threadId ?? e.messageId) === e.messageId));
  // Instagram ít sự kiện và hay vướng quyền phía Meta: ghi lại mỗi lần Meta gọi tới (loại, số mục, số tin đọc được; không ghi nội dung)
  // để phân biệt "Meta không gửi" với "gửi tới mà botHub không đọc được"
  const root = typeof body === 'object' && body !== null ? (body as { object?: unknown; entry?: unknown }) : {};
  if (root.object !== 'page') {
    const entries = Array.isArray(root.entry) ? (root.entry as Record<string, unknown>[]) : [];
    log.info({ object: String(root.object ?? ''), entries: entries.length, fields: entries.flatMap((e) => Object.keys(e ?? {})).filter((k) => k !== 'id' && k !== 'time').slice(0, 6), events: events.length }, 'Sự kiện Meta ngoài Page');
  }
  try {
    for (const e of events) await queueInbound(metaToInbound(e));
  } catch (e) {
    // Meta gửi lại khi nhận lỗi; không ghi nội dung tin ra log
    log.error({ err: (e as Error).message }, 'Không ghi được sự kiện Meta');
    return c.json({ ok: false }, 500);
  }
  return c.json({ ok: true });
});

// ---- Cầu nối app sàn (shopee-agent, tts-agent, zalo-agent) và WhatsApp quét mã (wa-bridge): /hooks/shopee | tiktok_shop | tiktok_comment | zalo_oa | zalo_personal | whatsapp_qr ----
hookRoutes.post('/:source{shopee|tiktok_shop|tiktok_comment|zalo_oa|zalo_personal|whatsapp_qr}', async (c) => {
  const source = c.req.param('source') as BridgeSource;
  const { secret } = bridgeTarget(source);
  if (!secret) return c.notFound();
  const raw = await c.req.text();
  if (raw.length > MAX_BODY) return c.json({ ok: false }, 413);
  if (!verifyBridge(secret, c.req.header('x-bot-timestamp'), c.req.header('x-bot-signature'), raw)) return c.json({ ok: false }, 401);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return c.json({ ok: false }, 400);
  }
  try {
    // WhatsApp quét mã: cầu nối báo thêm trạng thái phiên (nối được, mất kết nối, bị đăng xuất)
    const waStatus = source === 'whatsapp_qr' ? parseWaQrStatus(body) : null;
    if (waStatus) await applyWaQrStatus(waStatus);
    for (const m of parseBridgeEvents(source, body)) await queueInbound(m);
  } catch (e) {
    log.error({ err: (e as Error).message, source }, 'Không ghi được sự kiện cầu nối');
    return c.json({ ok: false }, 500); // app nguồn gửi lại
  }
  return c.json({ ok: true });
});
