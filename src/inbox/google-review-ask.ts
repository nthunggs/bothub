// Xin đánh giá Google: link đánh giá của cơ sở, mẫu tin, ghi lượt xin khi tin chứa link được gửi đi, và ghép đánh giá mới về với lượt xin / nhân viên.
// Cơ sở của nhân viên = Kho chính của họ (Cài đặt › Nhân viên) nối với một cửa hàng (gian Google) ở bảng google_store_locations.
// Không gửi gì cho khách: chỉ đưa chữ vào ô soạn, nhân viên tự bấm Gửi.
import { getSetting, one, query } from '../db/index.js';
import { GbpError, getGbpLocation } from '../channels/google/business.js';
import { locationInfo, locationLogin, updateLocationInfo } from '../channels/google/logins.js';
import { log } from '../server/logger.js';
import { bridgeSlug } from './google-review-bridge.js';
import { genderOf } from './private-reply-comment-send.js';

export const TEMPLATE_KEY = 'google_review_ask_template';
export const TEMPLATE_MAX = 1000;
/** Mẫu mặc định: không hứa quà hay giảm giá, không xin số sao cụ thể (chính sách Google). */
export const DEFAULT_TEMPLATE =
  'Chào {xung_ho}, cảm ơn {xung_ho} đã ghé {co_so}. Nếu {xung_ho} thấy buổi tư vấn hôm nay hữu ích, {xung_ho} có thể dành ít phút chia sẻ cảm nhận thật của mình trên Google qua đường dẫn này giúp mình nhé: {link}\nĐánh giá của {xung_ho} giúp cửa hàng làm tốt hơn. Cảm ơn {xung_ho} nhiều!';
/** Nền tảng cấm gửi link ngoài sàn: không xin đánh giá ở đây */
export const NO_LINK_PLATFORMS: Record<string, string> = {
  shopee: 'Shopee không cho gửi đường dẫn ra ngoài sàn',
  tiktok: 'TikTok không cho gửi đường dẫn ra ngoài sàn',
  google: 'Đây là hội thoại đánh giá Google, không xin đánh giá ở đây',
};
/** Lượt xin chỉ ghép với đánh giá về trong chừng này ngày sau khi gửi */
export const MATCH_WINDOW_DAYS = 14;

// ---- Chữ ----
/** Bỏ dấu, chữ thường, chỉ chữ số và chữ cái, cách nhau một dấu cách. */
export function normText(s: string): string {
  return s.normalize('NFD').replace(/\p{M}+/gu, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
const nameTokens = (s: string): string[] => normText(s).split(' ').filter((t) => t.length >= 2);

/**
 * Tên người đánh giá khớp tên khách? Thận trọng: cả hai có từ 2 tiếng trở lên, trùng ít nhất 2 tiếng và trùng từ 75% số tiếng của tên ngắn hơn
 * (không phân biệt dấu, thứ tự). Tên một tiếng ("Hùng") không đủ căn cứ nên không khớp.
 */
export function nameMatches(reviewer: string, customer: string): boolean {
  const a = new Set(nameTokens(reviewer));
  const b = new Set(nameTokens(customer));
  if (a.size < 2 || b.size < 2) return false;
  let common = 0;
  for (const t of a) if (b.has(t)) common++;
  return common >= 2 && common / Math.min(a.size, b.size) >= 0.75;
}

const CUES = '(?:ban|anh|chi|em|be|nv|nhan vien)';
export interface StaffName {
  id: number;
  name: string;
}
/**
 * Lời đánh giá nhắc tên nhân viên nào của cơ sở? Tên đầy đủ (từ 2 tiếng) xuất hiện nguyên cụm là đủ; tên gọi (tiếng cuối) phải đi sau "bạn / anh / chị / em / nhân viên".
 * Hai người cùng tên gọi, hoặc nhắc tới nhiều người khác nhau thì không đoán (null).
 */
export function mentionedStaff(comment: string, staff: StaffName[]): number | null {
  const text = ` ${normText(comment)} `;
  if (text.trim() === '') return null;
  const found = new Set<number>();
  const givenCount = new Map<string, number>();
  for (const s of staff) {
    const g = nameTokens(s.name).at(-1);
    if (g) givenCount.set(g, (givenCount.get(g) ?? 0) + 1);
  }
  for (const s of staff) {
    const toks = normText(s.name).split(' ').filter(Boolean);
    if (toks.length >= 2 && text.includes(` ${toks.join(' ')} `)) {
      found.add(s.id);
      continue;
    }
    const given = nameTokens(s.name).at(-1);
    if (given && givenCount.get(given) === 1 && new RegExp(` ${CUES} ${given} `).test(text)) found.add(s.id);
  }
  return found.size === 1 ? [...found][0]! : null;
}

// ---- Mẫu tin ----
export const validTemplate = (t: string): string | null => {
  if (!t.trim()) return 'Mẫu không được để trống';
  if (t.length > TEMPLATE_MAX) return `Mẫu tối đa ${TEMPLATE_MAX} ký tự`;
  if (!t.includes('{link}')) return 'Mẫu phải có {link} để chèn đường dẫn đánh giá';
  return null;
};

export type Honorific = 'anh' | 'chị' | 'bạn';
/** Nam "anh", nữ "chị", chưa rõ "bạn". */
export const honorificOf = (g: 'male' | 'female' | null): Honorific => (g === 'male' ? 'anh' : g === 'female' ? 'chị' : 'bạn');

/** Điền biến. {xung_ho} đứng đầu câu (đầu tin, sau . ! ? hoặc xuống dòng) thì viết hoa chữ cái đầu. */
export function renderAskTemplate(tpl: string, v: { ten_khach: string; co_so: string; link: string; xung_ho?: Honorific }): string {
  const name = v.ten_khach.trim() || 'bạn';
  const xh = v.xung_ho ?? 'bạn';
  const out = tpl.replace(/(^|[.!?\n]\s*)\{xung_ho\}/g, (_m, lead: string) => `${lead}${xh[0]!.toUpperCase()}${xh.slice(1)}`).replaceAll('{xung_ho}', xh);
  return out.replaceAll('{ten_khach}', name).replaceAll('{co_so}', v.co_so).replaceAll('{link}', v.link).trim();
}

export async function askTemplate(): Promise<string> {
  const t = await getSetting<unknown>(TEMPLATE_KEY, null);
  return typeof t === 'string' && validTemplate(t) === null ? t : DEFAULT_TEMPLATE;
}

// ---- Cơ sở và link ----
/**
 * Mỗi người: Kho chính (kho chính đã chọn nếu còn trong kho được phân, hoặc kho duy nhất) và cửa hàng Google nối với kho đó.
 * Cột: user_id, display_name, active, location_id, page_id.
 */
export const STAFF_STORE_SQL = `
  SELECT u.id AS user_id, u.display_name, u.active, m.loc::text AS location_id, g.page_id
  FROM users u
  LEFT JOIN LATERAL (
    SELECT CASE
      WHEN u.sapo_default_location_id IS NOT NULL AND EXISTS (SELECT 1 FROM user_sapo_locations l WHERE l.user_id = u.id AND l.location_id = u.sapo_default_location_id) THEN u.sapo_default_location_id
      WHEN (SELECT count(*) FROM user_sapo_locations l WHERE l.user_id = u.id) = 1 THEN (SELECT l.location_id FROM user_sapo_locations l WHERE l.user_id = u.id)
    END AS loc
  ) m ON true
  LEFT JOIN google_store_locations g ON g.sapo_location_id = m.loc`;

export interface StaffStore {
  userId: number;
  name: string;
  locationId: string | null;
  pageId: number | null;
}
export async function staffStore(userId: number): Promise<StaffStore | null> {
  const r = await one<{ user_id: number; display_name: string; location_id: string | null; page_id: number | null }>(`SELECT * FROM (${STAFF_STORE_SQL}) s WHERE s.user_id = $1`, [userId]);
  return r ? { userId: Number(r.user_id), name: r.display_name, locationId: r.location_id, pageId: r.page_id === null ? null : Number(r.page_id) } : null;
}

export interface StoreLink {
  link: string | null;
  source: 'override' | 'google' | null;
}
const httpsUrl = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
};
export const isHttpsUrl = (v: string): boolean => httpsUrl(v) !== null;

/** Link viết đánh giá của cửa hàng: link nhập tay trước, rồi link Google trả (newReviewUri, lưu khi nối); chưa có thì hỏi Google một lần (khi `fetchMissing`). */
export async function storeLink(pageId: number, fetchMissing = false): Promise<StoreLink> {
  const page = await one<{ external_id: string | null; review_url_override: string | null }>("SELECT external_id, review_url_override FROM pages WHERE id=$1 AND channel_kind='google'", [pageId]);
  if (!page) return { link: null, source: null };
  const manual = httpsUrl(page.review_url_override);
  if (manual) return { link: manual, source: 'override' };
  if (!page.external_id) return { link: null, source: null };
  let info = (await locationInfo(page.external_id)) ?? {};
  if (typeof info.new_review_uri !== 'string' && fetchMissing) {
    const login = await locationLogin(page.external_id);
    if (login) {
      try {
        const loc = await getGbpLocation(login.refreshToken, page.external_id);
        await updateLocationInfo(page.external_id, { new_review_uri: loc.newReviewUri, maps_uri: loc.mapsUri, title: loc.title, address: loc.address });
        info = { ...info, new_review_uri: loc.newReviewUri };
      } catch (e) {
        log.warn({ err: e instanceof GbpError ? e.code : (e as Error).name, page: pageId }, 'Đọc link đánh giá Google lỗi');
      }
    }
  }
  const g = httpsUrl(info.new_review_uri);
  return g ? { link: g, source: 'google' } : { link: null, source: null };
}

// ---- Ghi lượt xin ----
/**
 * Tin nhân viên vừa gửi thành công có chứa link đánh giá của một cửa hàng thì ghi một lượt xin (tên khách, nhân viên, cửa hàng, giờ).
 * Một hội thoại xin lại cùng cửa hàng trong 24 giờ chỉ tính một lượt. Lỗi ở đây không được làm hỏng việc gửi tin.
 */
export async function recordAskIfLink(conv: { id: number; customerName: string | null }, userId: number, sentText: string): Promise<number | null> {
  try {
    if (!sentText.includes('http')) return null;
    const stores = await query<{ id: number; review_url_override: string | null; link: string | null }>(
      `SELECT p.id, p.review_url_override, cc.info->>'new_review_uri' AS link
       FROM pages p LEFT JOIN channel_credentials cc ON cc.kind='google' AND cc.account_id = p.external_id AND cc.meta_app_id IS NULL
       WHERE p.channel_kind='google'`,
    );
    // Link trang trung gian (/r/<mã>) cũng tính là đã xin đánh giá cửa hàng đó
    const hit = stores.find((s) => [s.review_url_override, s.link].some((u) => u && sentText.includes(u)) || sentText.includes(`/r/${bridgeSlug(Number(s.id))}`));
    if (!hit) return null;
    const row = await one<{ id: number }>(
      `INSERT INTO google_review_requests (page_id, staff_user_id, conversation_id, customer_name)
       SELECT $1, $2, $3, $4
       WHERE NOT EXISTS (SELECT 1 FROM google_review_requests WHERE conversation_id=$3 AND page_id=$1 AND sent_at > now() - interval '24 hours')
       RETURNING id`,
      [hit.id, userId, conv.id, (conv.customerName ?? '').slice(0, 200)],
    );
    return row ? Number(row.id) : null;
  } catch (e) {
    log.warn({ err: (e as Error).name }, 'Ghi lượt xin đánh giá Google lỗi');
    return null;
  }
}

// ---- Ghép đánh giá mới ----
export interface NewReview {
  reviewId: string;
  reviewer: string;
  anonymous: boolean;
  comment: string;
  createdAt: string;
}
export type AttrMethod = 'customer_name' | 'staff_mention' | 'manual';

interface Req {
  id: number;
  staff_user_id: number;
  customer_name: string;
  sent_at: string;
}
/**
 * Chọn lượt xin hợp nhất cho đánh giá: trong ${MATCH_WINDOW_DAYS} ngày trước giờ đánh giá, chưa ghép, tên khớp; lượt gần nhất thắng.
 * Các lượt khớp thuộc từ hai nhân viên trở lên thì không chọn (không đoán).
 */
export function pickRequest(rv: Pick<NewReview, 'reviewer' | 'anonymous' | 'createdAt'>, reqs: Req[]): Req | null {
  if (rv.anonymous) return null;
  const at = Date.parse(rv.createdAt);
  const ok = reqs
    .filter((r) => Date.parse(r.sent_at) <= at + 5 * 60_000 && Date.parse(r.sent_at) >= at - MATCH_WINDOW_DAYS * 86_400_000 && nameMatches(rv.reviewer, r.customer_name))
    .sort((a, b) => Date.parse(b.sent_at) - Date.parse(a.sent_at));
  if (!ok.length) return null;
  return new Set(ok.map((r) => r.staff_user_id)).size > 1 ? null : ok[0]!;
}

/** Đánh giá mới của cửa hàng: ghép với lượt xin (tên khách) và/hoặc nhân viên được nhắc tên. Đã có dòng ghép (kể cả Quản trị chỉnh tay) thì giữ. */
export async function attributeNewReview(pageId: number, rv: NewReview): Promise<{ staffId: number; method: AttrMethod } | null> {
  if (await one('SELECT 1 FROM google_review_attributions WHERE page_id=$1 AND review_id=$2', [pageId, rv.reviewId])) return null;
  const reqs = (await query<Req>(
    `SELECT id, staff_user_id, customer_name, sent_at FROM google_review_requests
     WHERE page_id=$1 AND matched_review_id IS NULL AND staff_user_id IS NOT NULL AND sent_at > $2::timestamptz - make_interval(days => $3)`,
    [pageId, rv.createdAt, MATCH_WINDOW_DAYS],
  )).map((r) => ({ ...r, id: Number(r.id), staff_user_id: Number(r.staff_user_id) }));
  const byName = pickRequest(rv, reqs);
  const staff = (await query<{ user_id: number; display_name: string }>(`SELECT user_id, display_name FROM (${STAFF_STORE_SQL}) s WHERE s.active AND s.page_id = $1`, [pageId])).map((s) => ({ id: Number(s.user_id), name: s.display_name }));
  const mention = mentionedStaff(rv.comment, staff);
  let staffId: number | null;
  let method: AttrMethod;
  let request: Req | null = null;
  if (mention !== null) {
    staffId = mention;
    method = 'staff_mention';
    if (byName?.staff_user_id === mention) {
      request = byName;
      method = 'customer_name';
    }
  } else if (byName) {
    staffId = byName.staff_user_id;
    method = 'customer_name';
    request = byName;
  } else return null;
  await query(
    `INSERT INTO google_review_attributions (page_id, review_id, staff_user_id, request_id, method) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (page_id, review_id) DO NOTHING`,
    [pageId, rv.reviewId, staffId, request?.id ?? null, method],
  );
  if (request) await query('UPDATE google_review_requests SET matched_review_id=$2 WHERE id=$1 AND matched_review_id IS NULL', [request.id, rv.reviewId]);
  return { staffId, method };
}

// ---- Trạng thái xin đánh giá của một khách (để nhân viên không xin lại) ----
export interface AskStatus {
  /** Giới tính dùng để xưng hô (đã lưu hoặc đoán theo tên); null = chưa rõ */
  gender: 'male' | 'female' | null;
  /** Đã đánh giá chắc chắn: lượt xin của khách này (cả hội thoại khác cùng số điện thoại) đã ghép được đánh giá */
  reviewed: { page_id: number; store: string; stars: number; at: string }[];
  /** Tên khách trùng tên người đánh giá: có thể đã đánh giá, chưa chắc */
  maybe: { page_id: number; store: string; stars: number; at: string }[];
  /** Đã xin mà chưa thấy đánh giá, trong ASKED_DAYS ngày gần đây */
  asked: { page_id: number; store: string; at: string; staff: string | null }[];
}
export const ASKED_DAYS = 30;
/** Đọc đánh giá để so tên: tối đa chừng này dòng gần nhất (giữ truy vấn nhẹ) */
const MAYBE_SCAN = 3000;

export async function askStatus(conversationId: number): Promise<AskStatus> {
  const conv = await one<{ customer_name: string | null; customer_phone: string | null; customer_gender: string | null }>('SELECT customer_name, customer_phone, customer_gender FROM conversations WHERE id=$1', [conversationId]);
  if (!conv) return { gender: null, reviewed: [], maybe: [], asked: [] };
  // Cùng một khách: hội thoại này và các hội thoại khác có cùng số điện thoại
  const convIds = [conversationId];
  if (conv.customer_phone) {
    const more = await query<{ id: number }>('SELECT id FROM conversations WHERE customer_phone=$1 AND id <> $2 LIMIT 50', [conv.customer_phone, conversationId]);
    convIds.push(...more.map((m) => Number(m.id)));
  }
  const reqs = await query<{ page_id: number; store: string; sent_at: string; staff: string | null; matched_review_id: string | null; stars: number | null; at: string | null }>(
    `SELECT q.page_id, p.name AS store, q.sent_at, u.display_name AS staff, q.matched_review_id, g.stars, g.review_created_at AS at
     FROM google_review_requests q JOIN pages p ON p.id = q.page_id
     LEFT JOIN users u ON u.id = q.staff_user_id
     LEFT JOIN google_reviews g ON g.page_id = q.page_id AND g.review_id = q.matched_review_id
     WHERE q.conversation_id = ANY($1::bigint[]) ORDER BY q.sent_at DESC`,
    [convIds],
  );
  const reviewed: AskStatus['reviewed'] = [];
  const asked: AskStatus['asked'] = [];
  const seenReview = new Set<string>();
  const doneStores = new Set<number>();
  for (const r of reqs) {
    const pid = Number(r.page_id);
    if (r.matched_review_id && r.at) {
      if (!doneStores.has(pid)) reviewed.push({ page_id: pid, store: r.store, stars: Number(r.stars ?? 0), at: r.at });
      doneStores.add(pid);
      seenReview.add(`${pid}:${r.matched_review_id}`);
    }
  }
  // Mỗi cửa hàng chỉ giữ lượt xin gần nhất; đã đánh giá cửa hàng đó thì không còn là "chờ"
  const askedStores = new Set<number>();
  for (const r of reqs) {
    const pid = Number(r.page_id);
    if (r.matched_review_id || doneStores.has(pid) || askedStores.has(pid)) continue;
    if (Date.parse(r.sent_at) < Date.now() - ASKED_DAYS * 86_400_000) continue;
    askedStores.add(pid);
    asked.push({ page_id: pid, store: r.store, at: r.sent_at, staff: r.staff });
  }
  const maybe: AskStatus['maybe'] = [];
  if (conv.customer_name && nameTokens(conv.customer_name).length >= 2) {
    const revs = await query<{ page_id: number; review_id: string; store: string; stars: number; at: string; reviewer: string | null }>(
      `SELECT g.page_id, g.review_id, p.name AS store, g.stars, g.review_created_at AS at, cv.customer_name AS reviewer
       FROM google_reviews g JOIN pages p ON p.id = g.page_id JOIN conversations cv ON cv.id = g.conversation_id
       ORDER BY g.review_created_at DESC NULLS LAST LIMIT ${MAYBE_SCAN}`,
    );
    for (const r of revs) {
      const pid = Number(r.page_id);
      if (!r.reviewer || seenReview.has(`${pid}:${r.review_id}`) || doneStores.has(pid) || maybe.some((m) => m.page_id === pid)) continue;
      if (nameMatches(r.reviewer, conv.customer_name)) maybe.push({ page_id: pid, store: r.store, stars: Number(r.stars), at: r.at });
    }
  }
  return { gender: genderOf(conv.customer_gender, conv.customer_name), reviewed, maybe, asked };
}
