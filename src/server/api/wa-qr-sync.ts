// WhatsApp quét mã: danh sách người được đồng bộ (đẩy xuống cầu nối, lọc ngay tại đó) và kéo tin cũ của một người.
//   GET  /whatsapp-qr/pages/:id/sync        trạng thái + danh sách (Quản trị)
//   PUT  /whatsapp-qr/pages/:id/sync        đặt danh sách {entries:[{phone,note}]} (Quản trị; trống = mọi người)
//   POST /whatsapp-qr/pages/:id/pull        kéo tin cũ của một số {phone, days:3|7|30, add_to_list?} (Quản trị)
//   GET  /whatsapp-qr/pages/:id/pull        tiến độ lượt kéo của gian
//   POST|GET /conversations/:id/qr-pull     "Tải tin cũ hơn" trong hội thoại (kéo thêm theo mốc tin cũ nhất)
// Nhật ký chỉ ghi số lượng và 3 số cuối. Hội thoại của người ngoài danh sách giữ nguyên, không xoá.
import { Hono } from 'hono';
import { z } from 'zod';
import { one, query } from '../../db/index.js';
import { getSyncList, setSyncList, WhatsappQrError } from '../../channels/whatsapp-qr/client.js';
import { historyPullStatus, last3, normalizePhone, oldestAnchor, phoneKey, PULL_DAYS, pullErrorText, pullResultText, sinceForDays, startPull } from '../../inbox/wa-qr-pull.js';
import { audit } from '../audit.js';
import { requireAdmin, type AppEnv } from '../auth-middleware.js';
import { HttpError, idParam, parseBody } from '../util.js';
import { guard, loadConv } from './inbox.js';

const KEY = 'wa_sync_list';
const MAX_ENTRIES = 200;
export interface SyncEntry { phone: string; note: string }

const entriesSchema = z.object({
  entries: z.array(z.object({ phone: z.string().trim().min(1).max(40), note: z.string().trim().max(80).optional().default('') })).max(MAX_ENTRIES, `Tối đa ${MAX_ENTRIES} số`),
});

async function qrPage(id: number): Promise<{ id: number; account: string }> {
  const p = await one<{ id: number; channel_kind: string; external_id: string | null }>('SELECT id, channel_kind, external_id FROM pages WHERE id=$1', [id]);
  if (!p || p.channel_kind !== 'whatsapp_qr' || !p.external_id) throw new HttpError(400, 'Đây không phải gian WhatsApp quét mã');
  return { id: Number(p.id), account: p.external_id };
}

async function savedEntries(pageId: number): Promise<SyncEntry[]> {
  const r = await one<{ value: { entries?: SyncEntry[] } }>('SELECT value FROM page_settings WHERE page_id=$1 AND key=$2', [pageId, KEY]);
  return Array.isArray(r?.value?.entries) ? r!.value.entries : [];
}

/** Gộp số vào danh sách đã lưu (không trùng); trả danh sách mới. Chỉ dùng khi danh sách đã có số hoặc Quản trị chủ động tick. */
async function putEntries(pageId: number, account: string, entries: SyncEntry[], userId: number): Promise<void> {
  let ok: boolean;
  try {
    ok = await setSyncList(account, entries.map((e) => e.phone));
  } catch (e) {
    if (e instanceof WhatsappQrError) throw new HttpError(502, e.message);
    throw e;
  }
  if (!ok) throw new HttpError(502, 'Cầu nối không nhận danh sách. Danh sách chưa đổi.');
  await query(
    `INSERT INTO page_settings (page_id, key, value, updated_by) VALUES ($1,$2,$3::jsonb,$4)
     ON CONFLICT (page_id, key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [pageId, KEY, JSON.stringify({ entries }), userId],
  );
}

const view = (entries: SyncEntry[], bridge: { phones: string[]; dropped: number } | null) => ({
  entries,
  count: bridge ? bridge.phones.length : entries.length,
  mode: (bridge ? bridge.phones.length : entries.length) > 0 ? 'list' : 'all',
  dropped: bridge?.dropped ?? null,
  bridge_ok: bridge !== null,
});

async function currentPull(pageId: number, account: string) {
  const v = await historyPullStatus(account);
  if (!v) return { state: 'unknown' as const, text: 'Chưa hỏi được cầu nối WhatsApp.', conversation_id: null as number | null };
  let convId: number | null = null;
  if (v.conversation_id) {
    const r = await one<{ id: number }>('SELECT id FROM conversations WHERE page_id=$1 AND external_id=$2', [pageId, v.conversation_id]);
    convId = r ? Number(r.id) : null;
  }
  return { state: v.state, count: v.count, ended: v.ended, text: pullResultText(v), conversation_id: convId };
}

export const waQrSyncRoutes = new Hono<AppEnv>();

waQrSyncRoutes.get('/pages/:id/sync', requireAdmin, async (c) => {
  const page = await qrPage(idParam(c));
  const [entries, bridge] = await Promise.all([savedEntries(page.id), getSyncList(page.account)]);
  c.header('Cache-Control', 'no-store');
  return c.json(view(entries, bridge));
});

waQrSyncRoutes.put('/pages/:id/sync', requireAdmin, async (c) => {
  const page = await qrPage(idParam(c));
  const b = await parseBody(c, entriesSchema);
  const seen = new Map<string, SyncEntry>();
  for (const e of b.entries) {
    const phone = normalizePhone(e.phone);
    if (!phone) throw new HttpError(400, 'Có số không hợp lệ. Nhập số quốc tế, ví dụ +84901234567 hoặc +14155550101.');
    if (!seen.has(phone)) seen.set(phone, { phone, note: e.note });
  }
  const before = await savedEntries(page.id);
  const next = [...seen.values()];
  await putEntries(page.id, page.account, next, c.get('user').id);
  const was = new Set(before.map((e) => e.phone));
  const now = new Set(next.map((e) => e.phone));
  await audit(c.get('user').id, 'WA_QR_SYNC_LIST', 'page', page.id, { count: before.length }, {
    count: next.length, added: next.filter((e) => !was.has(e.phone)).map((e) => last3(e.phone)), removed: before.filter((e) => !now.has(e.phone)).map((e) => last3(e.phone)),
  });
  return c.json({ ok: true, ...view(next, await getSyncList(page.account)) });
});

waQrSyncRoutes.post('/pages/:id/pull', requireAdmin, async (c) => {
  const page = await qrPage(idParam(c));
  const b = await parseBody(c, z.object({ phone: z.string().trim().min(1).max(40), days: z.coerce.number().int().refine((d) => (PULL_DAYS as readonly number[]).includes(d), 'Chọn 3, 7 hoặc 30 ngày').default(3), add_to_list: z.boolean().optional().default(false) }));
  const phone = normalizePhone(b.phone);
  if (!phone) throw new HttpError(400, 'Số không hợp lệ. Nhập số quốc tế, ví dụ +84901234567 hoặc +14155550101.');
  if (b.add_to_list) {
    const entries = await savedEntries(page.id);
    if (!entries.some((e) => e.phone === phone)) {
      await putEntries(page.id, page.account, [...entries, { phone, note: '' }], c.get('user').id);
      await audit(c.get('user').id, 'WA_QR_SYNC_LIST', 'page', page.id, { count: entries.length }, { count: entries.length + 1, added: [last3(phone)], removed: [] });
    }
  }
  let r;
  try {
    r = await startPull(page.account, phoneKey(phone), { sinceMs: sinceForDays(b.days), max: 300 });
  } catch (e) {
    if (e instanceof WhatsappQrError) throw new HttpError(502, e.message);
    throw e;
  }
  await audit(c.get('user').id, 'WA_QR_PULL', 'page', page.id, undefined, { phone: last3(phone), days: b.days, added_to_list: b.add_to_list, ok: r.ok, ...(r.ok ? {} : { error: r.error }) });
  if (!r.ok) throw new HttpError(r.error === 'busy' || r.error === 'rate_limited' ? 429 : 409, pullErrorText(r.error), { code: r.error });
  return c.json({ ok: true });
});

waQrSyncRoutes.get('/pages/:id/pull', requireAdmin, async (c) => {
  const page = await qrPage(idParam(c));
  c.header('Cache-Control', 'no-store');
  return c.json(await currentPull(page.id, page.account));
});

/** "Tải tin cũ hơn" trong hội thoại WhatsApp quét mã: kéo tối đa 50 tin cũ hơn tin cũ nhất đang có. Cùng quyền với trả lời hội thoại. */
export function waQrConversationRoutes(): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  const target = async (c: Parameters<typeof idParam>[0]) => {
    const convId = idParam(c);
    const user = (c as unknown as { get: (k: 'user') => import('../auth-middleware.js').AuthUser }).get('user');
    const conv = await loadConv(convId, user);
    guard(conv, user, 'reply');
    if (conv.channel_kind !== 'whatsapp_qr' || !conv.account || !/^m:(\d{5,20}|\d{5,25}@lid)$/.test(conv.external_id)) throw new HttpError(400, 'Kênh này chưa hỗ trợ tải tin cũ');
    return { convId, conv, user };
  };
  r.post('/conversations/:id/qr-pull', async (c) => {
    const { convId, conv, user } = await target(c);
    const anchor = await oldestAnchor(convId);
    let res;
    try {
      res = await startPull(conv.account, conv.external_id, { anchor, max: 50 });
    } catch (e) {
      if (e instanceof WhatsappQrError) throw new HttpError(502, e.message);
      throw e;
    }
    await audit(user.id, 'WA_QR_PULL', 'conversation', convId, undefined, { from_conversation: true, anchored: anchor !== null, ok: res.ok, ...(res.ok ? {} : { error: res.error }) });
    if (!res.ok) throw new HttpError(res.error === 'busy' || res.error === 'rate_limited' ? 429 : 409, pullErrorText(res.error), { code: res.error });
    return c.json({ ok: true });
  });
  r.get('/conversations/:id/qr-pull', async (c) => {
    const { conv } = await target(c);
    c.header('Cache-Control', 'no-store');
    const v = await historyPullStatus(conv.account);
    if (!v) return c.json({ state: 'unknown', text: 'Chưa hỏi được cầu nối WhatsApp.' });
    return c.json({ state: v.state, count: v.count, ended: v.ended, text: pullResultText(v) });
  });
  return r;
}
