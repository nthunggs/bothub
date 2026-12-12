// Tab Quảng cáo: số liệu từ hộp thư thật. Quảng cáo của hội thoại lấy từ conversations.source_ref (type ad) hoặc meta.ad_id.
// Định nghĩa:
//  - Hội thoại mới từ quảng cáo: hội thoại gắn quảng cáo có tin đầu tiên (của ai cũng được) rơi vào kỳ xem.
//  - Khách mới từ quảng cáo: khách (gian + mã khách) chưa từng nhắn tới gian trước tin đầu của hội thoại đó; mỗi khách chỉ đếm một lần trong kỳ.
//  - Có số điện thoại: hội thoại có tin của khách chứa số di động Việt Nam (cách nhận dạng như tab Trang).
//  - Phản hồi đầu: từ tin khách đầu tiên tới tin nhân viên đầu tiên sau đó, chỉ tính phần trong giờ làm việc của gian. Tin bot và tin tự động
//    (cùng quy tắc markAuto với tab Nhân viên: thẻ do sàn tự gửi, tin có cờ tự động của Meta, tin trang không gửi từ botHub đến dưới 10 giây sau tin khách) không phải người trả lời;
//    hội thoại chưa có nhân viên trả lời thì không vào trung bình.
//  - Đã chốt: hội thoại đang gắn thẻ có tên chứa "chốt" (vd. "Đã chốt đơn"); thẻ loại trừ: chưa/không/huỷ/hoàn. Tính theo thẻ hiện có, không theo lúc gắn.
//  - Chi phí quảng cáo: botHub chưa có nguồn nên không tính.
import { query } from '../../db/index.js';
import { AD_ID_SQL, IS_AD_SQL } from '../pk-conversation/list-filters.js';
import { type AutoHints, markAuto, type Msg } from './metrics.js';
import { AUTO_HINT_COLS, loadWorkHours } from './queries.js';
import { bucketKeys, businessMs, dayKey, DEFAULT_WORK_HOURS, type Range, type WorkHours } from './time.js';

export interface AdConv {
  conv: number;
  page: number;
  adId: string;
  title: string | null;
  platform: string;
  /** Mốc tin đầu tiên của hội thoại */
  firstAt: number;
  /** Khoá khách: gian + mã khách (hoặc hội thoại nếu không có mã) */
  key: string;
  /** Khách chưa từng nhắn tới gian trước hội thoại này */
  isNew: boolean;
  hasPhone: boolean;
  closed: boolean;
  custAt: number | null;
  replyAt: number | null;
}

const PHONE_RE = '(?<![0-9])(?:\\+?84|0)([35789][0-9]{8})(?![0-9])';
const at = (col: string): string => `(extract(epoch from ${col}) * 1000)::bigint`;

/** Thẻ được tính là "chốt đơn": tên chứa "chốt" và không có từ phủ định. */
export async function loadCloseLabels(): Promise<{ id: number; name: string }[]> {
  const rows = await query<{ id: number; name: string }>(
    "SELECT id, name FROM labels WHERE archived_at IS NULL AND name_key ~ '(chốt|chot)' AND name_key !~ '(chưa|chua|không|khong|huỷ|hủy|huy|hoàn|hoan)' ORDER BY name_key",
  );
  return rows.map((r) => ({ id: Number(r.id), name: r.name }));
}

export async function loadAdConvs(pageIds: number[], r: Range, closeLabelIds: number[]): Promise<AdConv[]> {
  const rows = await query<{
    conv: number; page: number; ad_id: string; title: string | null; platform: string; first_at: number; key: string;
    is_new: boolean; has_phone: boolean; closed: boolean; cust_at: number | null;
  }>(
    `WITH ad AS (
       SELECT c.id, c.page_id, c.customer_external_id, (${AD_ID_SQL}) AS ad_id,
              COALESCE(c.source_ref->>'title', c.meta->>'ad_title') AS title,
              COALESCE(NULLIF(c.source_ref->>'platform', ''), p.platform) AS platform,
              c.page_id::text || ':' || COALESCE(c.customer_external_id, 'c' || c.id::text) AS key,
              min(m.at) AS first_at
       FROM conversations c JOIN pages p ON p.id = c.page_id JOIN messages m ON m.conversation_id = c.id
       WHERE c.page_id = ANY($1::bigint[]) AND ${IS_AD_SQL} AND m.at >= $2 AND m.at < $3
       GROUP BY c.id, p.platform
       HAVING NOT EXISTS (SELECT 1 FROM messages m2 WHERE m2.conversation_id = c.id AND m2.at < $2)
     )
     SELECT ad.id AS conv, ad.page_id AS page, ad.ad_id, ad.title, ad.platform, ${at('ad.first_at')} AS first_at, ad.key,
            (ad.customer_external_id IS NULL OR NOT EXISTS (
               SELECT 1 FROM conversations c2 JOIN messages m3 ON m3.conversation_id = c2.id
               WHERE c2.page_id = ad.page_id AND c2.customer_external_id = ad.customer_external_id AND m3.sender = 'customer' AND m3.at < ad.first_at)) AS is_new,
            EXISTS (SELECT 1 FROM messages mp WHERE mp.conversation_id = ad.id AND mp.sender = 'customer' AND mp.text ~ '[0-9]{3}'
                      AND regexp_replace(mp.text, '[ .-]', '', 'g') ~ '${PHONE_RE}') AS has_phone,
            EXISTS (SELECT 1 FROM conversation_labels cl WHERE cl.conversation_id = ad.id AND cl.label_id = ANY($4::bigint[])) AS closed,
            ${at('cu.at')} AS cust_at
     FROM ad LEFT JOIN LATERAL (SELECT min(at) AS at FROM messages WHERE conversation_id = ad.id AND sender = 'customer') cu ON true
     WHERE ad.ad_id IS NOT NULL`,
    [pageIds, new Date(r.from), new Date(r.to), closeLabelIds],
  );
  const replies = await loadFirstHumanReplies(rows.map((x) => Number(x.conv)));
  return rows.map((x) => ({
    conv: Number(x.conv), page: Number(x.page), adId: x.ad_id, title: x.title, platform: x.platform, firstAt: Number(x.first_at), key: x.key,
    isNew: x.is_new, hasPhone: x.has_phone, closed: x.closed, custAt: x.cust_at === null ? null : Number(x.cust_at), replyAt: replies.get(Number(x.conv)) ?? null,
  }));
}

type ReplyMsg = Pick<Msg, 'conv' | 'sender' | 'staff' | 'at' | 'auto'> & AutoHints;

/**
 * Mốc tin đầu tiên của người (nhân viên) sau tin khách đầu tiên của mỗi hội thoại. Danh sách phải xếp theo hội thoại rồi thời gian.
 * Tin tự động không tính là trả lời, để "Phản hồi đầu" không đẹp hơn thực tế vì máy trả lời trong vài giây. Hàm thuần.
 */
export function firstHumanReplies(msgs: ReplyMsg[]): Map<number, number> {
  const custAt = new Map<number, number>();
  const out = new Map<number, number>();
  for (const m of markAuto(msgs)) {
    if (m.sender === 'customer') {
      if (!custAt.has(m.conv)) custAt.set(m.conv, m.at);
    } else if (m.sender === 'staff' && !m.auto && !out.has(m.conv)) {
      const c = custAt.get(m.conv);
      if (c !== undefined && m.at > c) out.set(m.conv, m.at);
    }
  }
  return out;
}

async function loadFirstHumanReplies(convIds: number[]): Promise<Map<number, number>> {
  if (!convIds.length) return new Map();
  const rows = await query<{ conv: number; sender: Msg['sender']; staff: number | null; at: number; type: string | null; flagged: boolean; tool: boolean }>(
    `SELECT m.conversation_id AS conv, m.sender, m.staff_user_id AS staff, ${at('m.at')} AS at, m.meta->>'message_type' AS type, ${AUTO_HINT_COLS}
     FROM messages m
     WHERE m.conversation_id = ANY($1::bigint[]) AND m.sender <> 'bot' AND (m.sender <> 'staff' OR COALESCE(m.send_status, 'sent') <> 'failed')
     ORDER BY m.conversation_id, m.at, m.id`,
    [convIds],
  );
  return firstHumanReplies(rows.map((r) => ({ ...r, conv: Number(r.conv), at: Number(r.at), staff: r.staff === null ? null : Number(r.staff) })));
}

export interface AdMetrics {
  conversations: number;
  newCust: number;
  phones: number;
  /** Tỉ lệ 0–1, null khi chưa có hội thoại */
  phoneRate: number | null;
  avgRespMs: number | null;
  responded: number;
  closed: number;
  /** Chưa có nguồn chi phí quảng cáo trong botHub */
  cost: null;
}
export type AdRow = AdMetrics & { key: string; name: string; adId?: string; platform?: string };

export interface AdsResult {
  keys: string[];
  byDay: ({ key: string } & AdMetrics)[];
  total: AdMetrics;
  byAd: AdRow[];
  byPage: AdRow[];
  closeLabels: string[];
}

export const MAX_AD_ROWS = 200;

function metrics(rows: (AdConv & { newCust: boolean; respMs: number | null })[]): AdMetrics {
  const resp = rows.filter((x) => x.respMs !== null);
  const phones = rows.filter((x) => x.hasPhone).length;
  return {
    conversations: rows.length,
    newCust: rows.filter((x) => x.newCust).length,
    phones,
    phoneRate: rows.length ? phones / rows.length : null,
    avgRespMs: resp.length ? resp.reduce((s, x) => s + (x.respMs as number), 0) / resp.length : null,
    responded: resp.length,
    closed: rows.filter((x) => x.closed).length,
    cost: null,
  };
}

/** Gom số liệu quảng cáo theo ngày, theo từng quảng cáo và theo gian. Hàm thuần. */
export function adsStats(convs: AdConv[], r: Range, workHours: Map<number, WorkHours>, pageNames: Map<number, string>, closeLabels: string[]): AdsResult {
  // Khách chỉ "mới" ở hội thoại quảng cáo đầu tiên của họ trong kỳ
  const seen = new Set<string>();
  const rows = [...convs]
    .sort((a, b) => a.firstAt - b.firstAt || a.conv - b.conv)
    .map((c) => {
      const newCust = c.isNew && !seen.has(c.key);
      seen.add(c.key);
      const respMs = c.custAt !== null && c.replyAt !== null ? businessMs(c.custAt, c.replyAt, workHours.get(c.page) ?? DEFAULT_WORK_HOURS) : null;
      return { ...c, newCust, respMs };
    });
  const group = (keyOf: (x: (typeof rows)[number]) => string): Map<string, typeof rows> => {
    const m = new Map<string, typeof rows>();
    for (const x of rows) (m.get(keyOf(x)) ?? m.set(keyOf(x), []).get(keyOf(x))!).push(x);
    return m;
  };
  const byDayMap = group((x) => dayKey(x.firstAt));
  const byDay = bucketKeys(r, 'day').map((key) => ({ key, ...metrics(byDayMap.get(key) ?? []) }));
  const byAd: AdRow[] = [...group((x) => x.adId)].map(([adId, list]) => {
    const withTitle = list.find((x) => x.title);
    const platforms = [...new Set(list.map((x) => x.platform))];
    return { key: adId, adId, name: withTitle?.title ?? `Quảng cáo ${adId}`, platform: platforms.join(', '), ...metrics(list) };
  });
  byAd.sort((a, b) => b.conversations - a.conversations || a.name.localeCompare(b.name, 'vi'));
  const byPage: AdRow[] = [...group((x) => String(x.page))].map(([page, list]) => ({ key: page, name: pageNames.get(Number(page)) ?? `Gian ${page}`, ...metrics(list) }));
  byPage.sort((a, b) => b.conversations - a.conversations || a.name.localeCompare(b.name, 'vi'));
  return { keys: byDay.map((d) => d.key), byDay, total: metrics(rows), byAd: byAd.slice(0, MAX_AD_ROWS), byPage, closeLabels };
}

export async function adsForPages(pageIds: number[], pages: { id: number; name: string }[], r: Range): Promise<AdsResult> {
  const labels = await loadCloseLabels();
  const [convs, workHours] = await Promise.all([loadAdConvs(pageIds, r, labels.map((l) => l.id)), loadWorkHours(pageIds)]);
  return adsStats(convs, r, workHours, new Map(pages.map((p) => [p.id, p.name])), labels.map((l) => l.name));
}
