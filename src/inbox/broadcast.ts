// Gửi tin hàng loạt trong khung nền tảng cho phép: luật khung theo nền tảng, chọn nhóm khách, chia đủ điều kiện / bỏ qua kèm lý do, tạo đợt.
// Không dùng thẻ tin nhắn (message tag) của Meta: chỉ gửi cho khách còn trong khung chăm sóc tính từ tin cuối của khách.
import { createHash, randomUUID } from 'node:crypto';
import { one, query, withTx } from '../db/index.js';
import type { OutgoingFile } from './attachments.js';
import { attachmentsRefusal, bridgeSourceOf } from './send.js';

/**
 * Khung gửi (giờ tính từ tin cuối của khách) cho tin hàng loạt:
 * - Messenger, Instagram: 24 giờ, không dùng thẻ tin nhắn.
 * - WhatsApp: 24 giờ chăm sóc khách (ngoài khung chỉ gửi được tin mẫu, chưa hỗ trợ).
 * - Zalo OA: 48 giờ tin tư vấn miễn phí, đúng hạn zalo-agent đang chặn (ZALO_OA_REPLY_WINDOW_HOURS mặc định 48).
 * - Shopee, TikTok Shop qua cầu nối: chỉ khi khách nhắn trong 24 giờ.
 * Nền tảng không có trong bảng thì không gửi hàng loạt (Zalo cá nhân: bot không bao giờ gửi; bình luận TikTok; Pancake).
 */
export const BROADCAST_WINDOW_HOURS: Readonly<Record<string, number>> = {
  facebook: 24,
  instagram: 24,
  whatsapp: 24,
  zalo_oa: 48,
  shopee: 24,
  tiktok_shop: 24,
};

export const MAX_RECIPIENTS = 5000;
export const MAX_BROADCAST_TEXT = 2000;
/** Giãn giữa hai tin của cùng một gian (giây). */
export const BROADCAST_GAP_SECONDS = 2;

const PLATFORM_NAME: Record<string, string> = {
  facebook: 'Messenger', instagram: 'Instagram', whatsapp: 'WhatsApp', zalo_oa: 'Zalo OA', shopee: 'Shopee', tiktok_shop: 'TikTok Seller',
};

/** Giới hạn ký tự mỗi tin theo nền tảng (kể cả chữ ký gian): Instagram 1000. Nền tảng khác để kênh tự báo. */
export const BROADCAST_TEXT_LIMIT: Readonly<Record<string, number>> = { instagram: 1000 };

export interface Candidate {
  conversation_id: number;
  page_id: number;
  page_name: string;
  platform: string;
  channel_kind: string;
  /** Gian bật bot: gian tắt thì tin của gian chờ tới khi bật lại */
  page_enabled?: boolean;
  external_id: string;
  source: string;
  customer_key: string;
  customer_name: string | null;
  last_customer_at: string | Date | null;
}

export type Eligibility = { ok: true } | { ok: false; reason: string };

/** Khách này nhận được tin hàng loạt lúc `now` không (kiểm khi xem trước, khi tạo đợt và ngay lúc gửi). */
export interface EligibilityOpts {
  withImage?: boolean;
  /** Số ký tự của tin sau khi thêm chữ ký của gian */
  textLength?: number;
}

export function broadcastEligibility(
  c: Pick<Candidate, 'platform' | 'channel_kind' | 'external_id' | 'source' | 'last_customer_at'>,
  now: Date,
  opts: EligibilityOpts = {},
): Eligibility {
  const { withImage = false, textLength } = opts;
  const no = (reason: string): Eligibility => ({ ok: false, reason });
  if (c.source !== 'inbox') return no('hội thoại bình luận, không nhắn hàng loạt');
  if (c.platform === 'zalo_personal') return no('Zalo cá nhân: bot không gửi tin');
  if (c.channel_kind !== 'meta' && !bridgeSourceOf(c.channel_kind, c.platform)) return no('kênh này chưa gửi được từ botHub');
  const hours = BROADCAST_WINDOW_HOURS[c.platform];
  if (hours === undefined) return no('nền tảng này không gửi hàng loạt');
  if (!c.last_customer_at) return no('khách chưa nhắn tin nào');
  const age = now.getTime() - new Date(c.last_customer_at).getTime();
  if (!Number.isFinite(age) || age > hours * 3_600_000) return no(`quá ${hours} giờ từ tin cuối của khách (${PLATFORM_NAME[c.platform] ?? c.platform})`);
  if (withImage && attachmentsRefusal(c.channel_kind, c.platform, c.external_id)) return no('kênh này chưa nhận ảnh');
  const limit = BROADCAST_TEXT_LIMIT[c.platform];
  if (limit !== undefined && textLength !== undefined && textLength > limit) {
    return no(`tin (kể cả chữ ký) dài ${textLength} ký tự, ${PLATFORM_NAME[c.platform] ?? c.platform} nhận tối đa ${limit.toLocaleString('vi-VN')}`);
  }
  return { ok: true };
}

export interface Segment {
  page_ids: number[];
  label_ids: number[];
  /** Khách nhắn trong N giờ; null = không lọc thêm */
  within_hours: number | null;
}

/**
 * Khách trong nhóm: hội thoại tin nhắn (không lấy bình luận) của các gian, lọc thẻ (có ít nhất một thẻ) và giờ nhắn.
 * Một khách một dòng mỗi gian (hội thoại có tin khách mới nhất). Lấy tối đa MAX_RECIPIENTS + 1 để biết nhóm có quá lớn không.
 */
export async function loadCandidates(s: Segment): Promise<Candidate[]> {
  const rows = await query<Candidate>(
    `SELECT * FROM (
       SELECT DISTINCT ON (c.page_id, COALESCE(c.customer_external_id, c.external_id))
              c.id AS conversation_id, c.page_id, p.name AS page_name, p.platform, p.channel_kind, c.external_id, c.source,
              COALESCE(c.customer_external_id, c.external_id) AS customer_key, c.customer_name, c.last_customer_at,
              p.enabled AS page_enabled
       FROM conversations c JOIN pages p ON p.id = c.page_id
       WHERE c.page_id = ANY($1::bigint[]) AND c.source = 'inbox'
         AND (cardinality($2::bigint[]) = 0 OR EXISTS (SELECT 1 FROM conversation_labels cl WHERE cl.conversation_id = c.id AND cl.label_id = ANY($2::bigint[])))
         AND ($3::int IS NULL OR c.last_customer_at > now() - make_interval(hours => $3::int))
       ORDER BY c.page_id, COALESCE(c.customer_external_id, c.external_id), c.last_customer_at DESC NULLS LAST, c.id DESC
     ) x ORDER BY x.last_customer_at DESC NULLS LAST, x.conversation_id LIMIT ${MAX_RECIPIENTS + 1}`,
    [s.page_ids, s.label_ids, s.within_hours],
  );
  return rows.map((r) => ({ ...r, conversation_id: Number(r.conversation_id), page_id: Number(r.page_id) }));
}

export interface Split {
  eligible: Candidate[];
  skipped: (Candidate & { reason: string })[];
}

/** Số ký tự của tin theo từng gian (đã thêm chữ ký của gian). */
export type TextLengths = ReadonlyMap<number, number>;

/** Chia nhóm thành đủ điều kiện và bỏ qua; trùng khách (cùng gian, cùng mã khách) chỉ giữ một. */
export function splitCandidates(list: Candidate[], now: Date, withImage: boolean, lengths?: TextLengths): Split {
  const seen = new Set<string>();
  const out: Split = { eligible: [], skipped: [] };
  for (const c of list) {
    const key = `${c.page_id}|${c.customer_key}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const e = broadcastEligibility(c, now, { withImage, textLength: lengths?.get(c.page_id) });
    if (e.ok) out.eligible.push(c);
    else out.skipped.push({ ...c, reason: e.reason });
  }
  return out;
}

/** Dấu của danh sách khách sẽ nhận (mã hội thoại đã sắp xếp): lúc tạo đợt phải khớp đúng danh sách người dùng đã xem trước. */
export function recipientSetHash(split: Pick<Split, 'eligible'>): string {
  const ids = split.eligible.map((c) => c.conversation_id).sort((a, b) => a - b);
  return createHash('sha256').update(ids.join(',')).digest('hex');
}

/** Tóm tắt cho màn xem trước: số theo lý do, theo gian, cảnh báo, dấu danh sách, và tối đa 200 khách bị bỏ qua. */
export function summarize(split: Split) {
  const byReason = new Map<string, number>();
  for (const s of split.skipped) byReason.set(s.reason, (byReason.get(s.reason) ?? 0) + 1);
  const byPage = new Map<number, { page_id: number; page_name: string; platform: string; eligible: number; skipped: number }>();
  const bump = (c: Candidate, k: 'eligible' | 'skipped') => {
    const p = byPage.get(c.page_id) ?? { page_id: c.page_id, page_name: c.page_name, platform: c.platform, eligible: 0, skipped: 0 };
    p[k]++;
    byPage.set(c.page_id, p);
  };
  split.eligible.forEach((c) => bump(c, 'eligible'));
  split.skipped.forEach((c) => bump(c, 'skipped'));
  const warnings: string[] = [];
  if (split.skipped.some((c) => c.reason.startsWith('tin (kể cả chữ ký)'))) warnings.push('Tin (kể cả chữ ký của gian) dài quá 1.000 ký tự: khách Instagram sẽ bị bỏ qua. Rút ngắn tin để gửi cho cả Instagram.');
  const held = [...new Set(split.eligible.filter((c) => c.page_enabled === false).map((c) => c.page_name))];
  if (held.length) warnings.push(`Gian đang tắt bot: ${held.join(', ')}. Tin cho khách của gian này chờ tới khi bật lại gian.`);
  return {
    set_hash: recipientSetHash(split),
    warnings,
    total: split.eligible.length + split.skipped.length,
    eligible: split.eligible.length,
    skipped_count: split.skipped.length,
    by_reason: [...byReason].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
    by_page: [...byPage.values()],
    skipped: split.skipped.slice(0, 200).map((s) => ({ conversation_id: s.conversation_id, customer_name: s.customer_name, page_name: s.page_name, platform: s.platform, reason: s.reason })),
  };
}

export interface UploadRow {
  id: string;
  kind: 'image';
  file_name: string;
  mime: string;
  size_bytes: number;
  sha256: string;
  storage_path: string;
}

/** Ảnh của đợt thành tệp gửi kèm cho một khách: mỗi tin một mã tệp riêng (bảng outgoing_attachments), cùng tệp trên đĩa. */
export function recipientFile(u: UploadRow): OutgoingFile {
  return { id: randomUUID(), kind: u.kind, name: u.file_name, mime: u.mime, size: Number(u.size_bytes), sha256: u.sha256, path: u.storage_path };
}

export async function findUpload(id: string, userId: number): Promise<UploadRow | null> {
  return one<UploadRow>('SELECT id, kind, file_name, mime, size_bytes, sha256, storage_path FROM broadcast_uploads WHERE id=$1 AND created_by=$2', [id, userId]);
}

/**
 * Tạo đợt: khách đủ điều kiện 'queued', còn lại 'skipped' kèm lý do. Không ai đủ điều kiện thì đợt xong ngay.
 * Chống bấm đúp, hai tab, proxy gửi lại: khoá theo người tạo trong giao dịch (pg_advisory_xact_lock), rồi mới kiểm đợt cùng nội dung
 * trong 1 phút. Trả null nếu vừa có đợt trùng.
 */
export async function createBroadcast(input: Segment & { text: string; image_id: string | null; created_by: number }, split: Split): Promise<number | null> {
  return withTx(async (cx) => {
    await cx.query("SELECT pg_advisory_xact_lock(hashtext('broadcast-create'), $1::int)", [input.created_by]);
    const dup = await cx.query("SELECT 1 FROM broadcasts WHERE created_by=$1 AND text=$2 AND created_at > now() - interval '1 minute'", [input.created_by, input.text]);
    if (dup.rowCount) return null;
    const b = await cx.query<{ id: number }>(
      `INSERT INTO broadcasts (text, image_id, page_ids, label_ids, within_hours, status, total, eligible, created_by, finished_at)
       VALUES ($1,$2,$3,$4,$5, CASE WHEN $7::int = 0 THEN 'done' ELSE 'running' END, $6, $7, $8, CASE WHEN $7::int = 0 THEN now() END) RETURNING id`,
      [input.text, input.image_id, input.page_ids, input.label_ids, input.within_hours, split.eligible.length + split.skipped.length, split.eligible.length, input.created_by],
    );
    const id = Number(b.rows[0]!.id);
    const all = [...split.eligible.map((c) => ({ c, status: 'queued', reason: null as string | null })), ...split.skipped.map((c) => ({ c, status: 'skipped', reason: c.reason }))];
    for (let i = 0; i < all.length; i += 1000) {
      const part = all.slice(i, i + 1000);
      await cx.query(
        `INSERT INTO broadcast_recipients (broadcast_id, page_id, conversation_id, customer_key, customer_name, status, reason, finished_at)
         SELECT $1, t.page_id, t.conv, t.ckey, t.cname, t.status, t.reason, CASE WHEN t.status = 'skipped' THEN now() END
         FROM unnest($2::bigint[], $3::bigint[], $4::text[], $5::text[], $6::text[], $7::text[]) AS t(page_id, conv, ckey, cname, status, reason)
         ON CONFLICT DO NOTHING`,
        [id, part.map((x) => x.c.page_id), part.map((x) => x.c.conversation_id), part.map((x) => x.c.customer_key), part.map((x) => x.c.customer_name), part.map((x) => x.status), part.map((x) => x.reason)],
      );
    }
    return id;
  });
}

/** Dừng đợt: khách còn chờ thành 'cancelled'; tin đang gửi dở thì gửi nốt. Trả false nếu đợt không còn chạy. */
export async function stopBroadcast(id: number, userId: number): Promise<boolean> {
  return withTx(async (cx) => {
    const r = await cx.query("UPDATE broadcasts SET status='stopped', stopped_by=$2, stopped_at=now(), finished_at=now() WHERE id=$1 AND status='running' RETURNING id", [id, userId]);
    if (!r.rowCount) return false;
    await cx.query("UPDATE broadcast_recipients SET status='cancelled', reason='đã bấm dừng', finished_at=now() WHERE broadcast_id=$1 AND status='queued'", [id]);
    return true;
  });
}

/** Đợt hết khách chờ thì đánh dấu xong. */
export async function finishIfDone(id: number): Promise<void> {
  await query(
    `UPDATE broadcasts SET status='done', finished_at=now() WHERE id=$1 AND status='running'
       AND NOT EXISTS (SELECT 1 FROM broadcast_recipients WHERE broadcast_id=$1 AND status IN ('queued','sending'))`,
    [id],
  );
}
