// API màn Cài đặt kiểu Pancake, gắn ở /api/pk/settings/:pageId/...
// Đọc: ai có quyền với gian (ngoài phạm vi: 404). Sửa: Trưởng nhóm CS trở lên trên gian đó (thiếu vai: 403), mọi lần sửa có nhật ký.
import net from 'node:net';
import { Hono } from 'hono';
import { z } from 'zod';
import { one, query, setSetting, withTx } from '../../../db/index.js';
import { hasRole, PERSONAL_SETTINGS_ROLE, roleRank, ROLE_LABEL, SYSTEM_SETTINGS_ROLE } from '../../access.js';
import type { AppEnv } from '../../auth-middleware.js';
import { HttpError, parseBody, parseQuery } from '../../util.js';
import { loadHistory, loadHistoryEntry, recordSetting, restoreKeysOf, HISTORY_TABS, RESTORED_FROM, SETTING_RESTORE, SETTING_UPDATE, type AuditGroup, type HistoryTab } from '../../pk-settings/history.js';
import { hexColor, toneOfColor, colorOfLabel } from '../../pk-settings/label-color.js';
import { pageAccess, loadPeople, loadStaff } from '../../pk-settings/page-access.js';
import { PERMISSION_COLUMNS, PERMISSION_ROWS, rowKeyOf } from '../../pk-settings/permissions.js';
import { describeValue, isSettingKey, mergeValues, SETTINGS, SETTING_KEYS, type SettingKey } from '../../pk-settings/registry.js';
import { loadRotation, savePayload, saveRotation, setStaffStatus, STAFF_STATUSES } from '../../pk-settings/rotation.js';
import { bulkLabel, bulkLabelBody, markAllRead, markReadBody, refreshPreviewBody, refreshPreviewUrl, tiktokAdsStatus } from '../../pk-settings/tools.js';
import { labelKey, MAX_LABELS, MAX_QUICK_REPLIES, MAX_QUICK_REPLY_FILES, QUICK_REPLY_FILES_SQL } from '../inbox-tools.js';
import { limitedFormData } from '../inbox.js';
import { productRefsForPage, QUICK_REPLY_PRODUCTS_SQL, quickReplyProductsInput, replaceQuickReplyProducts, searchForPage } from '../../quick-reply-products.js';
import { audit } from '../../audit.js';
import { fixStaffText, fixWordsSchema } from '../../../inbox/text-fix.js';
import { FIX_WORDS_KEY, loadFixWords } from '../../staff-text-fix.js';
import { hubOrigin } from '../../hub-ticket.js';
import { FILE_ID_RE, removeStored, sniffFile, storeFile } from '../../../inbox/attachments.js';
import { bulkCommentVisibility } from '../../../inbox/comment-hide.js';
import { listPackStickers, listStickerPacks, STICKER_ID_RE, StickerError } from '../../../channels/meta/stickers.js';

export const pkSettingsRoutes = new Hono<AppEnv>();

/** Cài đặt hệ thống của gian (thẻ, trả lời nhanh, chủ đề, công cụ, xoay vòng): chỉ Quản trị sửa. */
const SYSTEM_DENIED = `Chỉ ${ROLE_LABEL[SYSTEM_SETTINGS_ROLE]} sửa được cài đặt hệ thống của gian`;

const pageIdOf = (c: { req: { param: (n: string) => string } }): number => {
  const n = Number(c.req.param('pageId'));
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Mã gian không hợp lệ');
  return n;
};
const numParam = (c: { req: { param: (n: string) => string } }, name: string): number => {
  const n = Number(c.req.param(name));
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Mã không hợp lệ');
  return n;
};
const isDuplicate = (e: unknown): boolean => typeof e === 'object' && e !== null && (e as { code?: string }).code === '23505';

async function storedValues(pageId: number): Promise<Record<string, unknown>> {
  const rows = await query<{ key: string; value: unknown }>('SELECT key, value FROM page_settings WHERE page_id=$1', [pageId]);
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

interface IpEntry {
  ip: string;
  note: string;
  by: string | null;
  at: string;
}

// ---- Giá trị tuỳ chọn ----

pkSettingsRoutes.get('/:pageId', async (c) => {
  const user = c.get('user');
  const { page, role } = await pageAccess(user, pageIdOf(c));
  const stored = await storedValues(page.id);
  const meta = await query<{ key: string; name: string | null; updated_at: string }>(
    `SELECT s.key, u.display_name AS name, s.updated_at FROM page_settings s LEFT JOIN users u ON u.id = s.updated_by WHERE s.page_id=$1 AND s.key NOT LIKE 'staff_info:%'`,
    [page.id],
  );
  // Mã trang Facebook để dựng đường dẫn m.me (Công cụ); gian khác không có
  const fb = page.platform === 'facebook' ? await one<{ external_id: string | null }>("SELECT external_id FROM pages WHERE id=$1 AND channel_kind='meta'", [page.id]) : null;
  return c.json({
    page,
    m_me_page_id: fb?.external_id ?? null,
    role,
    role_label: ROLE_LABEL[role],
    can_edit: roleRank(role) >= roleRank(PERSONAL_SETTINGS_ROLE),
    // Thẻ, trả lời nhanh, chủ đề, công cụ, xoay vòng và mọi tuỳ chọn hệ thống: chỉ Quản trị
    can_system: roleRank(role) >= roleRank(SYSTEM_SETTINGS_ROLE),
    locked_keys: SETTING_KEYS.filter((k) => roleRank(role) < roleRank(SETTINGS[k].minRole)),
    values: mergeValues(stored),
    supported: Object.fromEntries(SETTING_KEYS.map((k) => [k, SETTINGS[k].supported])),
    updated: Object.fromEntries(meta.map((m) => [m.key, { by: m.name, at: m.updated_at }])),
    ip_allowlist: (Array.isArray(stored.ip_allowlist) ? stored.ip_allowlist : []) as IpEntry[],
  });
});

type SettingChanges = Map<AuditGroup, { before: Record<string, unknown>; after: Record<string, unknown> }>;

/** Ghi các giá trị đã kiểm xong trong một giao dịch rồi ghi nhật ký theo nhóm. Dùng chung cho lưu tay và khôi phục. */
async function persistSettings(userId: number, pageId: number, toWrite: [SettingKey, unknown][], changes: SettingChanges, action: string, restoredFrom?: number): Promise<void> {
  if (!toWrite.length) return;
  await withTx(async (cx) => {
    for (const [k, v] of toWrite) {
      await cx.query(
        `INSERT INTO page_settings (page_id, key, value, updated_by, updated_at) VALUES ($1,$2,$3,$4, now())
         ON CONFLICT (page_id, key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=now()`,
        [pageId, k, JSON.stringify(v), userId],
      );
    }
  });
  for (const [g, d] of changes) await recordSetting(userId, g, pageId, action, d.before, restoredFrom === undefined ? d.after : { ...d.after, [RESTORED_FROM]: restoredFrom });
}

const valuesBody = z.object({ values: z.record(z.string(), z.unknown()).refine((v) => Object.keys(v).length > 0, 'Chưa có giá trị nào để lưu') });

pkSettingsRoutes.put('/:pageId/values', async (c) => {
  const user = c.get('user');
  const { page, role } = await pageAccess(user, pageIdOf(c), 'lead');
  const { values } = await parseBody(c, valuesBody);
  const current = mergeValues(await storedValues(page.id));
  const changes: SettingChanges = new Map();
  const toWrite: [SettingKey, unknown][] = [];
  for (const [k, raw] of Object.entries(values)) {
    if (!isSettingKey(k)) throw new HttpError(400, `Tuỳ chọn không có: ${k}`);
    const def = SETTINGS[k];
    if (roleRank(role) < roleRank(def.minRole)) throw new HttpError(403, `Chỉ ${ROLE_LABEL[def.minRole]} trở lên sửa được "${def.label}"`);
    if (k === 'lark_forward' && page.platform !== 'whatsapp' && page.platform !== 'whatsapp_qr') throw new HttpError(400, 'Chuyển tin về Lark chỉ có ở gian WhatsApp');
    const parsed = def.schema.safeParse(raw);
    if (!parsed.success) throw new HttpError(400, `${def.label}: ${parsed.error.issues[0]?.message ?? 'giá trị không hợp lệ'}`);
    if (JSON.stringify(parsed.data) === JSON.stringify(current[k])) continue;
    toWrite.push([k, parsed.data]);
    const g = changes.get(def.group) ?? { before: {}, after: {} };
    g.before[k] = current[k];
    g.after[k] = parsed.data;
    changes.set(def.group, g);
  }
  await persistSettings(user.id, page.id, toWrite, changes, SETTING_UPDATE);
  return c.json({ ok: true, changed: toWrite.map(([k]) => k), values: mergeValues(await storedValues(page.id)) });
});

// Tự sửa câu chữ: công tắc theo gian nằm ở values.text_fix; danh sách từ gõ tắt dùng chung mọi gian, chỉ Quản trị sửa.
pkSettingsRoutes.get('/:pageId/text-fix', async (c) => {
  const user = c.get('user');
  await pageAccess(user, pageIdOf(c), 'lead');
  return c.json({ ...(await loadFixWords()), can_edit_words: hasRole(user, 'admin') });
});

pkSettingsRoutes.put('/:pageId/text-fix/words', async (c) => {
  const user = c.get('user');
  await pageAccess(user, pageIdOf(c), 'lead');
  if (!hasRole(user, 'admin')) throw new HttpError(403, 'Chỉ Quản trị sửa được danh sách từ gõ tắt (dùng chung cho mọi gian)');
  const { words } = await parseBody(c, z.object({ words: fixWordsSchema }));
  const before = await loadFixWords();
  await setSetting(FIX_WORDS_KEY, words);
  await audit(user.id, 'SETTINGS_UPDATE', 'settings', null, { [FIX_WORDS_KEY]: before.custom ? before.words : null }, { [FIX_WORDS_KEY]: words });
  return c.json({ ok: true, ...(await loadFixWords()), can_edit_words: true });
});

/** Thử một câu với danh sách đang lưu, hoặc danh sách đang sửa dở trên màn hình. Không gửi gì cho khách. */
pkSettingsRoutes.post('/:pageId/text-fix/preview', async (c) => {
  await pageAccess(c.get('user'), pageIdOf(c), 'lead');
  const { text, words } = await parseBody(c, z.object({ text: z.string().max(2000), words: fixWordsSchema.optional() }));
  return c.json({ text: fixStaffText(text, words ?? (await loadFixWords()).words) });
});

/** Giá trị gọn cho khu hội thoại: thông báo, âm, đẩy chưa đọc, Enter 2 lần, bỏ qua sticker, giờ làm việc, chữ ký, hiển thị. */
// Kho nhãn dán Messenger cho thẻ "Trả lời bình luận khi nhắn riêng": danh sách bộ và nhãn dán của bộ đang chọn (địa chỉ hình có hạn,
// giao diện hỏi lại mỗi lần mở). Ai xem được Cài đặt của gian thì xem được kho.
pkSettingsRoutes.get('/:pageId/comment-stickers', async (c) => {
  await pageAccess(c.get('user'), pageIdOf(c));
  const want = c.req.query('pack');
  if (want !== undefined && !STICKER_ID_RE.test(want)) throw new HttpError(400, 'Mã bộ nhãn dán không hợp lệ');
  try {
    const packs = await listStickerPacks();
    // Bộ đã lưu trong cài đặt có thể không còn trong danh sách đầu trang của Meta: vẫn hỏi thẳng bộ đó
    const pack = want ?? packs[0]?.id ?? null;
    return c.json({ packs, pack, stickers: pack ? await listPackStickers(pack) : [] });
  } catch (e) {
    if (e instanceof StickerError) throw new HttpError(502, `Không tải được kho nhãn dán: ${e.message}`);
    throw e;
  }
});

pkSettingsRoutes.get('/:pageId/effective', async (c) => {
  const { page } = await pageAccess(c.get('user'), pageIdOf(c));
  const v = mergeValues(await storedValues(page.id)) as Record<SettingKey, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- giá trị đã qua zod theo registry
  return c.json({
    page_id: page.id,
    notify_browser: v.notify_browser as boolean,
    notify_sound: v.notify_sound as string,
    push_unread_top: v.push_unread_top as boolean,
    enter_twice_next_unread: v.enter_twice_next_unread === 'enter_twice',
    skip_sticker: v.skip_sticker as boolean,
    human_agent_reply: v.human_agent_reply as boolean,
    timezone: v.timezone as string,
    work_hours: v.work_hours,
    signature: v.signature,
    show_assignee: v.show_assignee as boolean,
    show_viewer: v.show_viewer as boolean,
    show_page_name: v.show_page_name as boolean,
    show_page_code: v.show_page_code as boolean,
    page_color: v.page_color as string | null,
    conversation_tasks: v.conversation_tasks as boolean,
    multi_label: v.multi_label as boolean,
    full_label_name: v.full_label_name as boolean,
    label_filter_mode: v.label_filter_mode as string,
    sync_label_by_customer: v.sync_label_by_customer as boolean,
    suggest_on_slash: v.suggest_on_slash as boolean,
    send_on_pick: v.send_on_pick as boolean,
  });
});

// ---- Giới hạn IP (chỉ Quản trị; chặn thật ở máy chủ cần sửa file chung) ----

const ipRe = /^[0-9a-fA-F:.]+(\/\d{1,3})?$/;
export function validIp(s: string): boolean {
  if (!ipRe.test(s)) return false;
  const [addr, prefix] = s.split('/') as [string, string | undefined];
  const v = net.isIP(addr);
  if (!v) return false;
  if (prefix === undefined) return true;
  return Number(prefix) <= (v === 4 ? 32 : 128);
}

const ipBody = z.object({ entries: z.array(z.object({ ip: z.string().trim().refine(validIp, 'Địa chỉ IP không hợp lệ'), note: z.string().trim().max(60).default('') })).max(100, 'Tối đa 100 địa chỉ IP') });

pkSettingsRoutes.put('/:pageId/ip-allowlist', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), 'admin', 'Chỉ Quản trị sửa được giới hạn IP truy cập');
  const { entries } = await parseBody(c, ipBody);
  if (new Set(entries.map((e) => e.ip.toLowerCase())).size !== entries.length) throw new HttpError(400, 'Có địa chỉ IP bị nhập hai lần');
  const old = ((await storedValues(page.id)).ip_allowlist ?? []) as IpEntry[];
  const now = new Date().toISOString();
  const next: IpEntry[] = entries.map((e) => {
    const same = old.find((o) => o.ip.toLowerCase() === e.ip.toLowerCase() && o.note === e.note);
    return same ?? { ip: e.ip, note: e.note, by: user.display_name, at: now };
  });
  await query(
    `INSERT INTO page_settings (page_id, key, value, updated_by, updated_at) VALUES ($1,'ip_allowlist',$2,$3, now())
     ON CONFLICT (page_id, key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=now()`,
    [page.id, JSON.stringify(next), user.id],
  );
  await recordSetting(user.id, 'general', page.id, 'PK_SETTING_UPDATE', { event: 'ip_allowlist', detail: `${old.length} địa chỉ` }, { event: 'ip_allowlist', detail: `${next.length} địa chỉ: ${next.map((e) => e.ip).join(', ')}`.slice(0, 300) });
  return c.json({ ok: true, ip_allowlist: next });
});

// ---- Thẻ hội thoại ----

interface LabelRow {
  id: number;
  name: string;
  tone: number;
  color: string | null;
  position: number;
  archived_at: string | null;
  usage: number;
  description: string | null;
}

const shapeLabel = (l: LabelRow) => ({ id: Number(l.id), name: l.name, tone: l.tone, color: colorOfLabel(l.color, l.tone), position: l.position, archived_at: l.archived_at, usage: l.usage, description: l.description });

/** Mô tả thẻ: tối đa 200 ký tự; chuỗi trống coi như bỏ mô tả. */
const labelDescription = z.string().trim().max(200, 'Mô tả thẻ tối đa 200 ký tự').nullable().transform((s) => (s ? s.normalize('NFC') : null));
const labelCreate = z.object({
  name: z.string().trim().min(1, 'Tên thẻ đang trống').max(24, 'Tên thẻ tối đa 24 ký tự').transform((s) => s.normalize('NFC')),
  color: hexColor,
  description: labelDescription.optional(),
});
const labelPatch = z.object({
  name: labelCreate.shape.name.optional(),
  color: hexColor.optional(),
  archived: z.boolean().optional(),
  description: labelDescription.optional(),
}).refine((b) => Object.keys(b).length > 0, 'Chưa có gì để sửa');
const orderBody = z.object({ ids: z.array(z.number().int().positive()).max(200) });

pkSettingsRoutes.get('/:pageId/labels', async (c) => {
  await pageAccess(c.get('user'), pageIdOf(c));
  const rows = await query<LabelRow>(
    `SELECT l.id, l.name, l.tone, l.color, l.position, l.archived_at, l.description, (SELECT count(*)::int FROM conversation_labels cl WHERE cl.label_id = l.id) AS usage
     FROM labels l ORDER BY l.position, l.id`,
  );
  return c.json({ labels: rows.map(shapeLabel) });
});

pkSettingsRoutes.post('/:pageId/labels', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), SYSTEM_SETTINGS_ROLE, SYSTEM_DENIED);
  const { name, color, description } = await parseBody(c, labelCreate);
  const n = await one<{ n: number; max: number }>('SELECT count(*)::int AS n, COALESCE(max(position),0)::int AS max FROM labels');
  if ((n?.n ?? 0) >= MAX_LABELS) throw new HttpError(409, `Đã đủ ${MAX_LABELS} thẻ, ngưng sử dụng hoặc xoá bớt thẻ không dùng rồi thêm`);
  try {
    const row = await one<{ id: number }>(
      'INSERT INTO labels (name, name_key, tone, color, position, created_by, description) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
      [name, labelKey(name), toneOfColor(color), color, (n?.max ?? 0) + 1, user.id, description ?? null],
    );
    await recordSetting(user.id, 'tag', page.id, 'PK_LABEL_CREATE', undefined, { event: 'label_create', name, detail: `${name} (${color})` });
    return c.json({ id: Number(row!.id) });
  } catch (e) {
    if (isDuplicate(e)) throw new HttpError(409, `Đã có thẻ "${name}"`);
    throw e;
  }
});

pkSettingsRoutes.put('/:pageId/labels/order', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), SYSTEM_SETTINGS_ROLE, SYSTEM_DENIED);
  const { ids } = await parseBody(c, orderBody);
  await query('UPDATE labels l SET position = o.ord FROM (SELECT x AS id, ord::int FROM unnest($1::bigint[]) WITH ORDINALITY AS t(x, ord)) o WHERE l.id = o.id', [ids]);
  await recordSetting(user.id, 'tag', page.id, 'PK_LABEL_ORDER', undefined, { event: 'label_order', detail: `${ids.length} thẻ` });
  return c.json({ ok: true });
});

pkSettingsRoutes.put('/:pageId/labels/:id', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), SYSTEM_SETTINGS_ROLE, SYSTEM_DENIED);
  const id = numParam(c, 'id');
  const b = await parseBody(c, labelPatch);
  const old = await one<LabelRow>('SELECT id, name, tone, color, position, archived_at, description, 0 AS usage FROM labels WHERE id=$1', [id]);
  if (!old) throw new HttpError(404, 'Không thấy thẻ này');
  const name = b.name ?? old.name;
  const color = b.color ?? old.color ?? colorOfLabel(null, old.tone);
  const archivedAt = b.archived === undefined ? old.archived_at : b.archived ? (old.archived_at ?? new Date().toISOString()) : null;
  try {
    const description = b.description === undefined ? old.description : b.description;
    await query('UPDATE labels SET name=$2, name_key=$3, color=$4, tone=$5, archived_at=$6, description=$7 WHERE id=$1', [id, name, labelKey(name), color, toneOfColor(color), archivedAt, description]);
  } catch (e) {
    if (isDuplicate(e)) throw new HttpError(409, `Đã có thẻ "${name}"`);
    throw e;
  }
  const event = b.archived === true && !old.archived_at ? 'label_archive' : b.archived === false && old.archived_at ? 'label_restore' : 'label_update';
  await recordSetting(user.id, 'tag', page.id, 'PK_LABEL_UPDATE', { event, detail: `${old.name} (${colorOfLabel(old.color, old.tone)})` }, { event, name, detail: `${name} (${color})` });
  return c.json({ ok: true });
});

// ---- Hỗ trợ trả lời: chủ đề và mẫu ----

interface TopicRow {
  id: number;
  name: string;
  color: string;
  position: number;
}
const topicBody = z.object({ name: z.string().trim().min(1, 'Tên chủ đề đang trống').max(40).transform((s) => s.normalize('NFC')), color: hexColor });

pkSettingsRoutes.get('/:pageId/reply-topics', async (c) => {
  await pageAccess(c.get('user'), pageIdOf(c));
  const rows = await query<TopicRow & { usage: number }>(
    'SELECT t.id, t.name, t.color, t.position, (SELECT count(*)::int FROM quick_replies q WHERE q.topic_id = t.id) AS usage FROM quick_reply_topics t ORDER BY t.position, t.id',
  );
  return c.json({ topics: rows.map((t) => ({ ...t, id: Number(t.id) })) });
});

pkSettingsRoutes.post('/:pageId/reply-topics', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), SYSTEM_SETTINGS_ROLE, SYSTEM_DENIED);
  const { name, color } = await parseBody(c, topicBody);
  const max = await one<{ n: number; max: number }>('SELECT count(*)::int AS n, COALESCE(max(position),0)::int AS max FROM quick_reply_topics');
  if ((max?.n ?? 0) >= 30) throw new HttpError(409, 'Đã đủ 30 chủ đề');
  try {
    const row = await one<{ id: number }>('INSERT INTO quick_reply_topics (name, name_key, color, position, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id', [name, labelKey(name), color, (max?.max ?? 0) + 1, user.id]);
    await recordSetting(user.id, 'reply', page.id, 'PK_TOPIC_CREATE', undefined, { event: 'topic_create', name });
    return c.json({ id: Number(row!.id) });
  } catch (e) {
    if (isDuplicate(e)) throw new HttpError(409, `Đã có chủ đề "${name}"`);
    throw e;
  }
});

pkSettingsRoutes.put('/:pageId/reply-topics/order', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), SYSTEM_SETTINGS_ROLE, SYSTEM_DENIED);
  const { ids } = await parseBody(c, orderBody);
  await query('UPDATE quick_reply_topics t SET position = o.ord FROM (SELECT x AS id, ord::int FROM unnest($1::bigint[]) WITH ORDINALITY AS t(x, ord)) o WHERE t.id = o.id', [ids]);
  await recordSetting(user.id, 'reply', page.id, 'PK_TOPIC_ORDER', undefined, { event: 'topic_order', detail: `${ids.length} chủ đề` });
  return c.json({ ok: true });
});

pkSettingsRoutes.put('/:pageId/reply-topics/:id', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), SYSTEM_SETTINGS_ROLE, SYSTEM_DENIED);
  const id = numParam(c, 'id');
  const { name, color } = await parseBody(c, topicBody);
  try {
    const old = await one<{ name: string }>('SELECT name FROM quick_reply_topics WHERE id=$1', [id]);
    if (!old) throw new HttpError(404, 'Không thấy chủ đề này');
    await query('UPDATE quick_reply_topics SET name=$2, name_key=$3, color=$4 WHERE id=$1', [id, name, labelKey(name), color]);
    await recordSetting(user.id, 'reply', page.id, 'PK_TOPIC_UPDATE', { event: 'topic_update', detail: old.name }, { event: 'topic_update', detail: name });
  } catch (e) {
    if (isDuplicate(e)) throw new HttpError(409, `Đã có chủ đề "${name}"`);
    throw e;
  }
  return c.json({ ok: true });
});

pkSettingsRoutes.delete('/:pageId/reply-topics/:id', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), SYSTEM_SETTINGS_ROLE, SYSTEM_DENIED);
  const row = await one<{ name: string }>('DELETE FROM quick_reply_topics WHERE id=$1 RETURNING name', [numParam(c, 'id')]);
  if (!row) throw new HttpError(404, 'Không thấy chủ đề này');
  await recordSetting(user.id, 'reply', page.id, 'PK_TOPIC_DELETE', undefined, { event: 'topic_delete', name: row.name });
  return c.json({ ok: true });
});

export const PAGE_GROUPS = ['shopee', 'tiktok', 'facebook', 'instagram', 'zalo_oa', 'zalo_personal'] as const;
const replyBody = z.object({
  shortcut: z.string().trim().toLowerCase().regex(/^[a-z0-9_-]{1,24}$/, 'Ký tự tắt chỉ gồm chữ thường không dấu, số, gạch ngang, tối đa 24 ký tự'),
  topic_id: z.number().int().positive().nullable().default(null),
  blocks: z.array(z.string().trim().min(1, 'Có khối nội dung đang trống').max(2000)).min(1, 'Mẫu cần ít nhất một khối nội dung').max(10),
  page_groups: z.array(z.enum(PAGE_GROUPS)).max(PAGE_GROUPS.length).default([]),
  /** Sản phẩm gắn vào mẫu theo thứ tự gửi; bỏ trống trường này thì giữ nguyên, danh sách rỗng thì gỡ hết */
  products: quickReplyProductsInput.optional(),
}).refine((b) => b.blocks.join('\n').length <= 2000, 'Nội dung mẫu tối đa 2.000 ký tự');

interface ReplyRow {
  id: number;
  shortcut: string;
  body: string;
  blocks: string[] | null;
  topic_id: number | null;
  page_groups: string[];
  files: unknown;
  products: unknown;
}

pkSettingsRoutes.get('/:pageId/quick-replies', async (c) => {
  await pageAccess(c.get('user'), pageIdOf(c));
  const q = parseQuery(c, z.object({ q: z.string().trim().max(80).optional(), topic_id: z.coerce.number().int().min(0).optional() }));
  const rows = await query<ReplyRow>(
    `SELECT q.id, q.shortcut, q.body, q.blocks, q.topic_id, q.page_groups, ${QUICK_REPLY_FILES_SQL} AS files, ${QUICK_REPLY_PRODUCTS_SQL} AS products FROM quick_replies q
     WHERE ($1::text IS NULL OR q.shortcut ILIKE '%' || $1 || '%' OR q.body ILIKE '%' || $1 || '%')
       AND ($2::bigint IS NULL OR ($2 = 0 AND q.topic_id IS NULL) OR q.topic_id = $2)
     ORDER BY q.shortcut`,
    [q.q ?? null, q.topic_id ?? null],
  );
  // API cũ sửa body thì khối cũ không còn khớp: coi body là một khối
  return c.json({ items: rows.map((r) => ({ ...r, id: Number(r.id), topic_id: r.topic_id === null ? null : Number(r.topic_id), blocks: r.blocks && r.blocks.join('\n') === r.body ? r.blocks : [r.body] })) });
});

/** Tìm sản phẩm của cửa hàng nối với gian này để gắn vào mẫu; gian chưa nối cửa hàng thì `store` null kèm lý do; không có `q` thì chỉ hỏi cửa hàng của gian */
pkSettingsRoutes.get('/:pageId/quick-reply-products', async (c) => {
  const { page } = await pageAccess(c.get('user'), pageIdOf(c), 'lead');
  const q = parseQuery(c, z.object({ q: z.string().trim().max(100).optional() }));
  c.header('Cache-Control', 'private, no-store');
  return c.json(await searchForPage(page.id, q.q ?? null));
});

async function assertTopic(id: number | null): Promise<void> {
  if (id !== null && !(await one('SELECT 1 FROM quick_reply_topics WHERE id=$1', [id]))) throw new HttpError(400, 'Chủ đề đã bị xoá, tải lại rồi thử tiếp');
}

pkSettingsRoutes.post('/:pageId/quick-replies', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), SYSTEM_SETTINGS_ROLE, SYSTEM_DENIED);
  const b = await parseBody(c, replyBody);
  await assertTopic(b.topic_id);
  const refs = b.products === undefined ? undefined : await productRefsForPage(page.id, b.products.map((x) => x.variant_id));
  const n = await one<{ n: number }>('SELECT count(*)::int AS n FROM quick_replies');
  if ((n?.n ?? 0) >= MAX_QUICK_REPLIES) throw new HttpError(409, `Đã đủ ${MAX_QUICK_REPLIES} mẫu, xoá bớt mẫu không dùng rồi thêm`);
  try {
    const row = await one<{ id: number }>(
      'INSERT INTO quick_replies (shortcut, body, blocks, topic_id, page_groups, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
      [b.shortcut, b.blocks.join('\n'), JSON.stringify(b.blocks), b.topic_id, b.page_groups, user.id],
    );
    if (refs !== undefined) await replaceQuickReplyProducts(Number(row!.id), refs);
    await recordSetting(user.id, 'reply', page.id, 'PK_REPLY_CREATE', undefined, { event: 'reply_create', detail: `/${b.shortcut}` });
    return c.json({ id: Number(row!.id) });
  } catch (e) {
    if (isDuplicate(e)) throw new HttpError(409, `Đã có mẫu tên /${b.shortcut}, đặt tên khác`);
    throw e;
  }
});

pkSettingsRoutes.put('/:pageId/quick-replies/:id', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), SYSTEM_SETTINGS_ROLE, SYSTEM_DENIED);
  const id = numParam(c, 'id');
  const b = await parseBody(c, replyBody);
  await assertTopic(b.topic_id);
  const refs = b.products === undefined ? undefined : await productRefsForPage(page.id, b.products.map((x) => x.variant_id));
  try {
    const old = await one<{ shortcut: string }>('SELECT shortcut FROM quick_replies WHERE id=$1', [id]);
    if (!old) throw new HttpError(404, 'Không thấy mẫu này');
    await query('UPDATE quick_replies SET shortcut=$2, body=$3, blocks=$4, topic_id=$5, page_groups=$6, updated_at=now() WHERE id=$1', [id, b.shortcut, b.blocks.join('\n'), JSON.stringify(b.blocks), b.topic_id, b.page_groups]);
    if (refs !== undefined) await replaceQuickReplyProducts(id, refs);
    await recordSetting(user.id, 'reply', page.id, 'PK_REPLY_UPDATE', { event: 'reply_update', detail: `/${old.shortcut}` }, { event: 'reply_update', detail: `/${b.shortcut}` });
  } catch (e) {
    if (isDuplicate(e)) throw new HttpError(409, `Đã có mẫu tên /${b.shortcut}, đặt tên khác`);
    throw e;
  }
  return c.json({ ok: true });
});

/** Gắn một ảnh hoặc tệp vào mẫu (multipart, phần `file`). Loại và dung lượng như tệp gửi kèm tin; tối đa MAX_QUICK_REPLY_FILES tệp mỗi mẫu. */
pkSettingsRoutes.post('/:pageId/quick-replies/:id/files', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), SYSTEM_SETTINGS_ROLE, SYSTEM_DENIED);
  const id = numParam(c, 'id');
  const reply = await one<{ shortcut: string; n: number }>('SELECT q.shortcut, (SELECT count(*)::int FROM quick_reply_files f WHERE f.quick_reply_id = q.id) AS n FROM quick_replies q WHERE q.id=$1', [id]);
  if (!reply) throw new HttpError(404, 'Không thấy mẫu này');
  if (reply.n >= MAX_QUICK_REPLY_FILES) throw new HttpError(409, `Mỗi mẫu gắn tối đa ${MAX_QUICK_REPLY_FILES} ảnh, tệp`);
  const read = await limitedFormData(c);
  if (read instanceof Response) return read;
  const part = read.get('file');
  if (!part || typeof part === 'string') throw new HttpError(400, 'Chưa chọn tệp');
  const data = Buffer.from(await part.arrayBuffer());
  const sniffed = sniffFile(data, part.name);
  if (!sniffed.ok) throw new HttpError(400, sniffed.error);
  const f = await storeFile(data, sniffed, part.name);
  try {
    await query('INSERT INTO quick_reply_files (id, quick_reply_id, kind, file_name, mime, size_bytes, sha256, storage_path, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [f.id, id, f.kind, f.name, f.mime, f.size, f.sha256, f.path, user.id]);
  } catch (e) {
    await removeStored([f]);
    throw e;
  }
  await recordSetting(user.id, 'reply', page.id, 'PK_REPLY_UPDATE', undefined, { event: 'reply_update', detail: `/${reply.shortcut}: thêm ${f.kind === 'image' ? 'ảnh' : 'tệp'}` });
  return c.json({ id: f.id, kind: f.kind, name: f.name, mime: f.mime, size: f.size });
});

/** Gỡ một ảnh, tệp khỏi mẫu; tệp trên đĩa được việc dọn tệp mồ côi xoá sau. */
pkSettingsRoutes.delete('/:pageId/quick-replies/:id/files/:fileId', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), SYSTEM_SETTINGS_ROLE, SYSTEM_DENIED);
  const id = numParam(c, 'id');
  const fileId = c.req.param('fileId');
  const row = FILE_ID_RE.test(fileId)
    ? await one<{ shortcut: string }>('DELETE FROM quick_reply_files f USING quick_replies q WHERE f.id=$1 AND f.quick_reply_id=$2 AND q.id = f.quick_reply_id RETURNING q.shortcut', [fileId, id])
    : null;
  if (!row) throw new HttpError(404, 'Không thấy tệp này trong mẫu');
  await recordSetting(user.id, 'reply', page.id, 'PK_REPLY_UPDATE', undefined, { event: 'reply_update', detail: `/${row.shortcut}: gỡ tệp` });
  return c.json({ ok: true });
});

pkSettingsRoutes.delete('/:pageId/quick-replies/:id', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), SYSTEM_SETTINGS_ROLE, SYSTEM_DENIED);
  const row = await one<{ shortcut: string }>('DELETE FROM quick_replies WHERE id=$1 RETURNING shortcut', [numParam(c, 'id')]);
  if (!row) throw new HttpError(404, 'Không thấy mẫu này');
  await recordSetting(user.id, 'reply', page.id, 'PK_REPLY_DELETE', undefined, { event: 'reply_delete', detail: `/${row.shortcut}` });
  return c.json({ ok: true });
});

// Thông tin nhân viên cho biến #{STAFF_INFO}: của riêng từng người, ai có quyền với gian cũng sửa phần của mình
const staffInfoBody = z.object({ text: z.string().trim().max(300, 'Thông tin tối đa 300 ký tự') });
pkSettingsRoutes.get('/:pageId/staff-info', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c));
  const row = await one<{ value: { text?: string } }>('SELECT value FROM page_settings WHERE page_id=$1 AND key=$2', [page.id, `staff_info:${user.id}`]);
  return c.json({ text: row?.value?.text ?? '' });
});
pkSettingsRoutes.put('/:pageId/staff-info', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c));
  const { text } = await parseBody(c, staffInfoBody);
  await query(
    `INSERT INTO page_settings (page_id, key, value, updated_by, updated_at) VALUES ($1,$2,$3,$4, now())
     ON CONFLICT (page_id, key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=now()`,
    [page.id, `staff_info:${user.id}`, JSON.stringify({ text }), user.id],
  );
  await recordSetting(user.id, 'reply', page.id, 'PK_STAFF_INFO', undefined, { event: 'staff_info', detail: `${text.length} ký tự` });
  return c.json({ ok: true });
});

// ---- Chế độ xoay vòng (chỉ lưu cấu hình) ----

pkSettingsRoutes.get('/:pageId/rotation', async (c) => {
  const { page, role } = await pageAccess(c.get('user'), pageIdOf(c));
  const [rotation, staff] = await Promise.all([loadRotation(page), loadStaff(page)]);
  return c.json({
    ...rotation,
    candidates: staff,
    // Xoay vòng là cài đặt hệ thống: chỉ Quản trị sửa danh sách, chế độ và quyền xem
    can: { edit_lists: roleRank(role) >= roleRank(SYSTEM_SETTINGS_ROLE), change_mode: roleRank(role) >= roleRank(SYSTEM_SETTINGS_ROLE), change_view: roleRank(role) >= roleRank(SYSTEM_SETTINGS_ROLE) },
  });
});

const rotationSnapshot = (r: Awaited<ReturnType<typeof loadRotation>>): Record<string, unknown> => ({
  mode: r.mode,
  ...r.config,
  staff: r.staff.map((s) => `${s.user_id}×${s.weight}${s.for_messages ? 'T' : ''}${s.for_comments ? 'B' : ''}`),
  groups: r.groups.map((g) => `${g.name}×${g.weight}[${g.user_ids.join(',')}]`),
  shifts: r.shifts.map((s) => `${s.name} ${s.start_min}-${s.end_min} ${s.weekdays.join('')}`),
});

pkSettingsRoutes.put('/:pageId/rotation', async (c) => {
  const user = c.get('user');
  const { page, role } = await pageAccess(user, pageIdOf(c), SYSTEM_SETTINGS_ROLE, SYSTEM_DENIED);
  const body = await parseBody(c, savePayload);
  const { before, after } = await saveRotation(page, role, user.id, body);
  const b = rotationSnapshot(before);
  const a = rotationSnapshot(after);
  const keys = Object.keys(a).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
  if (keys.length) await recordSetting(user.id, 'rotation', page.id, 'PK_ROTATION_UPDATE', Object.fromEntries(keys.map((k) => [k, b[k]])), Object.fromEntries(keys.map((k) => [k, a[k]])));
  return c.json({ ok: true, changed: keys, ...after });
});

const statusBody = z.object({ user_id: z.number().int().positive(), status: z.enum(STAFF_STATUSES) });
pkSettingsRoutes.put('/:pageId/rotation/status', async (c) => {
  const user = c.get('user');
  const { page, role } = await pageAccess(user, pageIdOf(c));
  const { user_id, status } = await parseBody(c, statusBody);
  const before = await setStaffStatus(page, role, user.id, user_id, status);
  if (before !== status) await recordSetting(user.id, 'rotation', page.id, 'PK_STAFF_STATUS', { event: 'status', detail: `#${user_id}: ${before}` }, { event: 'status', detail: `#${user_id}: ${status}` });
  return c.json({ ok: true, status });
});

// ---- Công cụ ----

// Đánh dấu đã đọc toàn bộ áp dụng cho cả đội (mốc đọc chung của gian): việc hệ thống, chỉ Quản trị
pkSettingsRoutes.post('/:pageId/tools/mark-all-read', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), SYSTEM_SETTINGS_ROLE, SYSTEM_DENIED);
  const { kind } = await parseBody(c, markReadBody);
  const n = await markAllRead(user.id, page.id, kind);
  await recordSetting(user.id, 'tools', page.id, 'PK_MARK_ALL_READ', undefined, { event: 'mark_all_read', detail: `${kind}: ${n} hội thoại` });
  return c.json({ ok: true, count: n });
});

pkSettingsRoutes.post('/:pageId/tools/bulk-label', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), SYSTEM_SETTINGS_ROLE, SYSTEM_DENIED);
  const b = await parseBody(c, bulkLabelBody);
  const multi = mergeValues(await storedValues(page.id)).multi_label as boolean;
  const r = await bulkLabel(user.id, page.id, b, multi);
  if (!b.dry_run) await recordSetting(user.id, 'tools', page.id, 'PK_BULK_LABEL', undefined, { event: 'bulk_label', detail: `thẻ #${b.label_id}: gắn ${r.tagged}, bỏ qua ${r.skipped}` });
  return c.json({ ok: true, ...r });
});

/** Ẩn hoặc hiện hàng loạt bình luận khách của một bài (Facebook, Instagram). Mỗi lượt tối đa BULK_LIMIT bình luận, còn thì bấm lại. */
pkSettingsRoutes.post('/:pageId/tools/comment-visibility', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), SYSTEM_SETTINGS_ROLE, SYSTEM_DENIED);
  const b = await parseBody(c, z.object({ post_ref: z.string().trim().min(1).max(200), action: z.enum(['hide', 'show']) }));
  if (page.platform !== 'facebook' && page.platform !== 'instagram') throw new HttpError(400, 'Chỉ gian Facebook, Instagram mới ẩn, hiện được bình luận');
  const acc = await one<{ external_id: string | null }>('SELECT external_id FROM pages WHERE id=$1', [page.id]);
  if (!acc?.external_id) throw new HttpError(400, 'Gian này chưa nối với Meta');
  const r = await bulkCommentVisibility({ id: page.id, platform: page.platform, account: acc.external_id }, b.post_ref, b.action);
  await recordSetting(user.id, 'tools', page.id, 'PK_BULK_COMMENT_VISIBILITY', undefined, {
    event: 'comment_visibility', detail: `${b.action === 'hide' ? 'ẩn' : 'hiện'} ${r.done} bình luận, lỗi ${r.failed}, còn ${r.remaining}`,
  });
  return c.json({ ok: true, ...r });
});

/** Làm mới xem trước link: xoá bản nhớ, đọc lại, nhờ Facebook quét lại (gian Facebook nối Meta). */
pkSettingsRoutes.post('/:pageId/tools/refresh-preview', async (c) => {
  const user = c.get('user');
  const { page } = await pageAccess(user, pageIdOf(c), SYSTEM_SETTINGS_ROLE, SYSTEM_DENIED);
  const { url } = await parseBody(c, refreshPreviewBody);
  const acc = await one<{ external_id: string | null }>('SELECT external_id FROM pages WHERE id=$1', [page.id]);
  const r = await refreshPreviewUrl(user.id, { platform: page.platform, account: acc?.external_id ?? null }, url);
  return c.json({ ok: true, ...r });
});

/** Tình trạng kết nối quảng cáo TikTok (chỉ đọc), để dòng Công cụ biết đã kết nối chưa. */
pkSettingsRoutes.get('/:pageId/tools/tiktok-ads', async (c) => {
  await pageAccess(c.get('user'), pageIdOf(c));
  return c.json(await tiktokAdsStatus());
});

// ---- Phân quyền (đọc) ----

pkSettingsRoutes.get('/:pageId/permissions', async (c) => {
  const { page } = await pageAccess(c.get('user'), pageIdOf(c));
  const people = await loadPeople(page);
  return c.json({
    columns: PERMISSION_COLUMNS,
    rows: PERMISSION_ROWS.map((r) => ({
      ...r,
      people: people.filter((p) => rowKeyOf(p.role) === r.role).map((p) => ({ id: p.user.id, display_name: p.user.display_name })),
    })),
    hub_url: hubOrigin(),
  });
});

// ---- Lịch sử ----

const historyQuery = z.object({
  tab: z.enum(['general', 'tag', 'reply', 'rotation', 'tools']).default('general'),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  before: z.coerce.number().int().positive().optional(),
});
pkSettingsRoutes.get('/:pageId/history', async (c) => {
  const { page } = await pageAccess(c.get('user'), pageIdOf(c));
  const q = parseQuery(c, historyQuery);
  const entries = await loadHistory(page.id, q.tab as HistoryTab, q.limit, q.before ?? null);
  return c.json({ tabs: HISTORY_TABS, entries, next_before: entries.length === q.limit ? entries.at(-1)!.id : null });
});

// Khôi phục theo từng dòng: đưa các tuỳ chọn của dòng đó về giá trị trước, qua cùng quy tắc quyền và kiểm giá trị như lưu tay.
// Thiếu quyền với bất kỳ khoá nào: từ chối cả lần (403), không lưu nửa chừng. dry_run chỉ trả bảng "hiện tại → sẽ khôi phục".
pkSettingsRoutes.post('/:pageId/history/:id/restore', async (c) => {
  const user = c.get('user');
  const { page, role } = await pageAccess(user, pageIdOf(c), 'lead');
  const id = numParam(c, 'id');
  const { dry_run } = await parseBody(c, z.object({ dry_run: z.boolean().default(false) }));
  const entry = await loadHistoryEntry(page.id, id);
  if (!entry) throw new HttpError(404, 'Không có dòng lịch sử này');
  const keys = restoreKeysOf(entry.action, entry.before);
  if (!keys.length) throw new HttpError(400, 'Dòng lịch sử này không khôi phục được');
  const current = mergeValues(await storedValues(page.id));
  const changes: SettingChanges = new Map();
  const toWrite: [SettingKey, unknown][] = [];
  const plan: { key: SettingKey; label: string; current: string; restore: string }[] = [];
  const skipped: string[] = [];
  for (const k of keys) {
    if (!isSettingKey(k)) {
      skipped.push(k);
      continue;
    }
    const def = SETTINGS[k];
    if (roleRank(role) < roleRank(def.minRole)) throw new HttpError(403, `Chỉ ${ROLE_LABEL[def.minRole]} trở lên khôi phục được "${def.label}"`);
    const parsed = def.schema.safeParse(entry.before![k]);
    if (!parsed.success) {
      skipped.push(def.label);
      continue;
    }
    if (JSON.stringify(parsed.data) === JSON.stringify(current[k])) continue;
    toWrite.push([k, parsed.data]);
    plan.push({ key: k, label: def.label, current: describeValue(k, current[k]), restore: describeValue(k, parsed.data) });
    const g = changes.get(def.group) ?? { before: {}, after: {} };
    g.before[k] = current[k];
    g.after[k] = parsed.data;
    changes.set(def.group, g);
  }
  if (!dry_run) await persistSettings(user.id, page.id, toWrite, changes, SETTING_RESTORE, entry.id);
  return c.json({ ok: true, dry_run, changed: toWrite.map(([k]) => k), plan, skipped, nothing_to_restore: toWrite.length === 0 });
});
