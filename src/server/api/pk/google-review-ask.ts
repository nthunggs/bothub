// Xin đánh giá Google, gắn ở /api/pk/google-review:
//  - GET /ask: chữ xin đánh giá (mẫu + link cửa hàng theo Kho chính của người bấm) để đổ vào ô soạn. Không gửi gì.
//  - GET /config, PUT /config/...: Quản trị chỉnh mẫu, nối kho Sapo với cửa hàng Google, link đánh giá nhập tay.
//  - GET /kpi, GET /reviews, PUT /reviews/:pageId/:reviewId/attribution: điểm riêng "Đánh giá Google" và chỉnh tay người được tính.
import { Hono } from 'hono';
import { z } from 'zod';
import { one, query, setSetting, withTx } from '../../../db/index.js';
import { staffSapoClient } from '../../sapo-order-access.js';
import { genderOf } from '../../../inbox/private-reply-comment-send.js';
import { DEFAULT_TEMPLATE, askStatus, honorificOf, TEMPLATE_KEY, TEMPLATE_MAX, NO_LINK_PLATFORMS, askTemplate, isHttpsUrl, renderAskTemplate, staffStore, storeLink, validTemplate } from '../../../inbox/google-review-ask.js';
import { BRIDGE_BRAND_KEY, BRIDGE_ORIGIN_KEY, bridgeSlug, BRIDGE_SETTING_KEY, bridgeBrand, bridgeEnabled, bridgeOrigin, bridgeUrl, cleanAccent, cleanBridgeOrigin } from '../../../inbox/google-review-bridge.js';
import { MAX_AVATAR_BYTES, readCapped, removeLocalAvatar, sniffAvatar, storeLocalAvatar } from '../../page-avatar.js';
import { loadKpi, MIN_ASKS } from '../../../inbox/google-review-kpi.js';
import { hasRole, requireRole } from '../../access.js';
import { audit } from '../../audit.js';
import { requireAdmin, type AppEnv } from '../../auth-middleware.js';
import { HttpError, idParam, parseBody } from '../../util.js';
import { guard, loadConv } from '../inbox.js';

export const pkGoogleReviewRoutes = new Hono<AppEnv>();

const ASK_WHERE = 'Quản trị nối ở Connect › Google Business, tab "Cấu hình Feedback"';

/** Chữ xin đánh giá cho hội thoại. Trả { ok:false, message } (HTTP 200) khi chưa dùng được, để nút báo đúng việc cần làm. */
pkGoogleReviewRoutes.get('/ask', async (c) => {
  const id = Number(c.req.query('conversation_id'));
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Mã hội thoại không hợp lệ');
  const user = c.get('user');
  const conv = await loadConv(id, user);
  guard(conv, user, 'reply');
  c.header('Cache-Control', 'no-store');
  const canFix = hasRole(user, 'admin');
  const no = (code: string, message: string) => c.json({ ok: false, code, message, can_fix: canFix });
  const blocked = NO_LINK_PLATFORMS[conv.platform.startsWith('tiktok') ? 'tiktok' : conv.platform];
  if (blocked) return no('platform', blocked);
  const mine = await staffStore(user.id);
  if (!mine?.locationId) return no('no_main_location', 'Chưa có kho chính, nhờ Quản trị chọn ở Cài đặt › Nhân viên');
  if (mine.pageId === null) {
    // Tên kho đang thiếu nối: hỏi Sapo (đọc nhẹ); không đọc được thì báo mã kho
    let kho = `mã ${mine.locationId}`;
    try {
      const locs = await (await staffSapoClient())?.listLocations();
      kho = locs?.find((l) => l.id === mine.locationId)?.name ?? kho;
    } catch {
      // giữ mã kho
    }
    return no('no_store', `Kho chính của bạn (${kho}) chưa nối với cửa hàng Google nào. ${canFix ? 'Bấm "Nối ngay" để nối.' : ASK_WHERE}`);
  }
  const page = await one<{ name: string }>('SELECT name FROM pages WHERE id=$1', [mine.pageId]);
  const { link } = await storeLink(mine.pageId, true);
  if (!link) return no('no_link', `Cửa hàng ${page?.name ?? ''} chưa có link đánh giá. Quản trị dán link ở Connect › Google Business, tab "Cấu hình Feedback"`);
  const cust = await one<{ customer_name: string | null; customer_gender: string | null }>('SELECT customer_name, customer_gender FROM conversations WHERE id=$1', [id]);
  // Xưng hô: nhân viên chọn (male/female/unknown) thì theo đó; không chọn thì theo giới tính đã lưu hoặc đoán theo tên. Chọn khác với đoán thì lưu lại cho lần sau.
  const guess = genderOf(cust?.customer_gender ?? null, cust?.customer_name ?? null);
  const pick = z.enum(['male', 'female', 'unknown']).safeParse(c.req.query('gender'));
  const gender = pick.success ? (pick.data === 'unknown' ? null : pick.data) : guess;
  if (pick.success && pick.data !== 'unknown' && pick.data !== guess) await query('UPDATE conversations SET customer_gender=$2 WHERE id=$1', [id, pick.data]);
  // Cờ thử nghiệm (mặc định tắt): chèn link trang trung gian thay cho link Google trực tiếp
  const askLink = (await bridgeEnabled()) ? bridgeUrl(mine.pageId, await bridgeOrigin()) : link;
  const text = renderAskTemplate(await askTemplate(), { ten_khach: cust?.customer_name ?? '', co_so: page?.name ?? '', link: askLink, xung_ho: honorificOf(gender) });
  return c.json({ ok: true, text, store: page?.name ?? '' });
});

/** Khách này đã được xin / đã đánh giá cửa hàng nào chưa (để nhân viên không xin lại). Chạy mỗi lần mở hội thoại nên chỉ đọc nhẹ. */
pkGoogleReviewRoutes.get('/ask-status', async (c) => {
  const id = Number(c.req.query('conversation_id'));
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Mã hội thoại không hợp lệ');
  await loadConv(id, c.get('user'));
  const mine = await staffStore(c.get('user').id);
  c.header('Cache-Control', 'no-store');
  return c.json({ ...(await askStatus(id)), my_page_id: mine?.pageId ?? null });
});

// ---- Cấu hình (Quản trị) ----
pkGoogleReviewRoutes.get('/config', requireAdmin, async (c) => {
  const stores = await query<{ id: number; name: string; override: string | null }>("SELECT id, name, review_url_override AS override FROM pages WHERE channel_kind='google' ORDER BY name");
  const origin = await bridgeOrigin();
  const brandNow = await bridgeBrand();
  const out = [];
  for (const s of stores) {
    const l = await storeLink(Number(s.id));
    out.push({ id: Number(s.id), name: s.name, link: l.link, source: l.source, override: s.override, bridge_url: l.link ? bridgeUrl(Number(s.id), origin) : null,
      // Ảnh xem trước riêng của cửa hàng (null = đang dùng ảnh chung)
      share_url: brandNow.share_pages[String(s.id)] ? `/r/anh/${bridgeSlug(Number(s.id))}.jpg?v=${brandNow.share_pages[String(s.id)]!.v}` : null,
    });
  }
  const maps = await query<{ sapo_location_id: string; page_id: number }>('SELECT sapo_location_id::text, page_id FROM google_store_locations');
  c.header('Cache-Control', 'no-store');
  return c.json({
    bridge_enabled: await bridgeEnabled(), bridge_origin: origin, brand: brandView(await bridgeBrand()), template: await askTemplate(), default_template: DEFAULT_TEMPLATE, template_max: TEMPLATE_MAX, stores: out,
    locations: Object.fromEntries(maps.map((m) => [m.sapo_location_id, Number(m.page_id)])),
  });
});

pkGoogleReviewRoutes.put('/config/template', requireAdmin, async (c) => {
  const b = await parseBody(c, z.object({ template: z.string().max(TEMPLATE_MAX + 200).nullable() }).strict());
  const t = b.template === null ? DEFAULT_TEMPLATE : b.template.trim();
  const bad = validTemplate(t);
  if (bad) throw new HttpError(400, bad);
  await setSetting(TEMPLATE_KEY, t);
  await audit(c.get('user').id, 'GOOGLE_REVIEW_ASK_TEMPLATE', 'setting', null);
  return c.json({ ok: true, template: t });
});

pkGoogleReviewRoutes.put('/config/bridge', requireAdmin, async (c) => {
  const b = await parseBody(c, z.object({ enabled: z.boolean() }).strict());
  await setSetting(BRIDGE_SETTING_KEY, b.enabled);
  await audit(c.get('user').id, 'GOOGLE_REVIEW_ASK_BRIDGE', 'setting', null, undefined, { enabled: b.enabled });
  return c.json({ ok: true, enabled: b.enabled });
});

// Tên miền riêng cho link gửi khách; để trống thì dùng địa chỉ của botHub. Tên miền phải trỏ về máy chủ này và chuyển /r/* vào botHub.
pkGoogleReviewRoutes.put('/config/bridge-origin', requireAdmin, async (c) => {
  const b = await parseBody(c, z.object({ origin: z.string().max(200) }).strict());
  const origin = b.origin.trim() ? cleanBridgeOrigin(b.origin) : '';
  if (origin === null) throw new HttpError(400, 'Tên miền phải dạng https://ten-mien, không kèm đường dẫn');
  await setSetting(BRIDGE_ORIGIN_KEY, origin || null);
  await audit(c.get('user').id, 'GOOGLE_REVIEW_ASK_BRIDGE', 'setting', null, undefined, { origin: origin || null });
  return c.json({ ok: true, origin: await bridgeOrigin() });
});

// Nhận diện thương hiệu trên trang khách thấy khi bấm link: tên, màu nút, logo. Logo lấy công khai ở /r/logo.
const brandView = (b: Awaited<ReturnType<typeof bridgeBrand>>): { name: string; accent: string; logo_url: string | null; share_url: string | null } => ({
  name: b.name, accent: b.accent, logo_url: b.logo ? `/r/logo?v=${b.logo_v}` : null, share_url: b.share ? `/r/share?v=${b.share_v}` : null,
});

pkGoogleReviewRoutes.put('/config/brand', requireAdmin, async (c) => {
  const b = await parseBody(c, z.object({ name: z.string().trim().max(60), accent: z.string().trim().max(7) }).strict());
  const accent = cleanAccent(b.accent);
  if (!accent) throw new HttpError(400, 'Màu phải dạng #RRGGBB');
  const cur = await bridgeBrand();
  await setSetting(BRIDGE_BRAND_KEY, { ...cur, name: b.name, accent });
  await audit(c.get('user').id, 'GOOGLE_REVIEW_ASK_BRIDGE', 'setting', null, undefined, { brand: b.name, accent });
  return c.json({ ok: true, brand: brandView(await bridgeBrand()) });
});

// Hai ảnh của thương hiệu dùng chung một cách lưu: logo trên trang, và ảnh hiện trong khung xem trước khi link được gửi qua tin nhắn.
const BRAND_IMAGES = { logo: ['logo', 'logo_v'], 'share-image': ['share', 'share_v'] } as const;
for (const [slug, [field, ver]] of Object.entries(BRAND_IMAGES) as [keyof typeof BRAND_IMAGES, readonly ['logo' | 'share', 'logo_v' | 'share_v']][]) {
  pkGoogleReviewRoutes.put(`/config/brand/${slug}`, requireAdmin, async (c) => {
    const type = (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (!type.startsWith('image/')) throw new HttpError(400, 'Gửi ảnh png, jpg hoặc webp');
    if (Number(c.req.header('content-length') ?? 0) > MAX_AVATAR_BYTES) throw new HttpError(400, 'Ảnh quá 1 MB');
    const data = await readCapped(c.req.raw.body, MAX_AVATAR_BYTES);
    if (!data) throw new HttpError(400, 'Ảnh quá 1 MB');
    const sniffed = sniffAvatar(data);
    if (!sniffed.ok) throw new HttpError(400, sniffed.error);
    const cur = await bridgeBrand();
    const stored = await storeLocalAvatar(0, data, sniffed.image);
    await setSetting(BRIDGE_BRAND_KEY, { ...cur, [field]: stored, [ver]: Date.now() });
    await removeLocalAvatar(cur[field]);
    await audit(c.get('user').id, 'GOOGLE_REVIEW_ASK_BRIDGE', 'setting', null, undefined, { [field]: 'upload', bytes: data.length });
    return c.json({ ok: true, brand: brandView(await bridgeBrand()) });
  });

  pkGoogleReviewRoutes.delete(`/config/brand/${slug}`, requireAdmin, async (c) => {
    const cur = await bridgeBrand();
    await setSetting(BRIDGE_BRAND_KEY, { ...cur, [field]: null, [ver]: Date.now() });
    await removeLocalAvatar(cur[field]);
    await audit(c.get('user').id, 'GOOGLE_REVIEW_ASK_BRIDGE', 'setting', null, undefined, { [field]: 'removed' });
    return c.json({ ok: true, brand: brandView(await bridgeBrand()) });
  });
}

// Ảnh xem trước riêng của một cửa hàng (hiện trong khung xem trước khi link của cửa hàng đó được gửi qua tin nhắn)
pkGoogleReviewRoutes.put('/config/stores/:id/share-image', requireAdmin, async (c) => {
  const id = Number(c.req.param('id'));
  const page = Number.isInteger(id) && id > 0 ? await one<{ id: string }>("SELECT id FROM pages WHERE id=$1 AND channel_kind='google'", [id]) : null;
  if (!page) throw new HttpError(404, 'Không thấy cửa hàng');
  const type = (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (!type.startsWith('image/')) throw new HttpError(400, 'Gửi ảnh png, jpg hoặc webp');
  if (Number(c.req.header('content-length') ?? 0) > MAX_AVATAR_BYTES) throw new HttpError(400, 'Ảnh quá 1 MB');
  const data = await readCapped(c.req.raw.body, MAX_AVATAR_BYTES);
  if (!data) throw new HttpError(400, 'Ảnh quá 1 MB');
  const sniffed = sniffAvatar(data);
  if (!sniffed.ok) throw new HttpError(400, sniffed.error);
  const cur = await bridgeBrand();
  const stored = await storeLocalAvatar(id, data, sniffed.image);
  await setSetting(BRIDGE_BRAND_KEY, { ...cur, share_pages: { ...cur.share_pages, [String(id)]: { file: stored, v: Date.now() } } });
  await removeLocalAvatar(cur.share_pages[String(id)]?.file ?? null);
  await audit(c.get('user').id, 'GOOGLE_REVIEW_ASK_BRIDGE', 'page', id, undefined, { share_image: 'upload', bytes: data.length });
  return c.json({ ok: true });
});

pkGoogleReviewRoutes.delete('/config/stores/:id/share-image', requireAdmin, async (c) => {
  const id = String(Number(c.req.param('id')));
  const cur = await bridgeBrand();
  const { [id]: old, ...rest } = cur.share_pages;
  await setSetting(BRIDGE_BRAND_KEY, { ...cur, share_pages: rest });
  await removeLocalAvatar(old?.file ?? null);
  await audit(c.get('user').id, 'GOOGLE_REVIEW_ASK_BRIDGE', 'page', Number(id), undefined, { share_image: 'removed' });
  return c.json({ ok: true });
});

pkGoogleReviewRoutes.put('/config/stores/:id/link', requireAdmin, async (c) => {
  const id = idParam(c);
  const b = await parseBody(c, z.object({ url: z.string().trim().max(500).nullable() }).strict());
  const url = b.url === '' ? null : b.url;
  if (url !== null && !isHttpsUrl(url)) throw new HttpError(400, 'Link đánh giá phải bắt đầu bằng https://');
  const r = await query("UPDATE pages SET review_url_override=$2 WHERE id=$1 AND channel_kind='google' RETURNING id", [id, url]);
  if (!r.length) throw new HttpError(404, 'Không thấy cửa hàng Google');
  await audit(c.get('user').id, 'GOOGLE_REVIEW_ASK_LINK', 'page', id, undefined, { set: url !== null });
  return c.json({ ok: true, link: (await storeLink(id)).link });
});

pkGoogleReviewRoutes.put('/config/locations/:locationId', requireAdmin, async (c) => {
  const loc = c.req.param('locationId');
  if (!/^\d{1,18}$/.test(loc)) throw new HttpError(400, 'Mã kho không hợp lệ');
  const b = await parseBody(c, z.object({ page_id: z.number().int().positive().nullable() }).strict());
  if (b.page_id === null) await query('DELETE FROM google_store_locations WHERE sapo_location_id=$1', [loc]);
  else {
    if (!(await one("SELECT 1 FROM pages WHERE id=$1 AND channel_kind='google'", [b.page_id]))) throw new HttpError(404, 'Không thấy cửa hàng Google');
    await query(
      `INSERT INTO google_store_locations (sapo_location_id, page_id, updated_by) VALUES ($1,$2,$3)
       ON CONFLICT (sapo_location_id) DO UPDATE SET page_id=EXCLUDED.page_id, updated_by=EXCLUDED.updated_by, updated_at=now()`,
      [loc, b.page_id, c.get('user').id],
    );
  }
  await audit(c.get('user').id, 'GOOGLE_REVIEW_ASK_STORE_MAP', 'setting', null, undefined, { location_id: loc, page_id: b.page_id });
  return c.json({ ok: true });
});

// ---- Điểm riêng và chỉnh tay ----
const periodQuery = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày không hợp lệ'),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày không hợp lệ'),
}).refine((p) => !Number.isNaN(Date.parse(`${p.from}T00:00:00Z`)) && !Number.isNaN(Date.parse(`${p.to}T00:00:00Z`)) && p.from <= p.to && (Date.parse(p.to) - Date.parse(p.from)) / 86_400_000 < 366, 'Kỳ không hợp lệ');

const readPeriod = (c: { req: { query: () => Record<string, string> } }): { from: string; to: string } => {
  const q = periodQuery.safeParse(c.req.query());
  if (!q.success) throw new HttpError(400, q.error.issues[0]?.message ?? 'Tham số không hợp lệ');
  return q.data;
};

/** Trưởng nhóm CS trở lên xem cả đội và từng cửa hàng; Chăm sóc khách chỉ thấy dòng của mình. */
pkGoogleReviewRoutes.get('/kpi', requireRole('agent'), async (c) => {
  const { from, to } = readPeriod(c);
  const user = c.get('user');
  const all = hasRole(user, 'lead');
  const k = await loadKpi(from, to);
  c.header('Cache-Control', 'no-store');
  return c.json({
    from, to, team: all, can_edit: hasRole(user, 'manager'), min_asks: MIN_ASKS,
    staff: all ? k.staff : k.staff.filter((s) => s.user_id === user.id),
    stores: all ? k.stores : [],
  });
});

const REVIEWS_LIMIT = 200;
pkGoogleReviewRoutes.get('/reviews', requireRole('lead'), async (c) => {
  const { from, to } = readPeriod(c);
  const rows = await query<Record<string, unknown>>(
    `SELECT g.page_id, g.review_id, p.name AS store, g.stars, g.review_created_at AS at, cv.customer_name AS reviewer,
            (SELECT left(m.text, 300) FROM messages m WHERE m.conversation_id = g.conversation_id AND m.sender='customer' ORDER BY m.at DESC LIMIT 1) AS text,
            a.staff_user_id, a.method
     FROM google_reviews g
     JOIN pages p ON p.id = g.page_id
     JOIN conversations cv ON cv.id = g.conversation_id
     LEFT JOIN google_review_attributions a ON a.page_id = g.page_id AND a.review_id = g.review_id
     WHERE g.review_created_at >= ($1::date)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh' AND g.review_created_at < (($2::date) + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'
     ORDER BY g.review_created_at DESC LIMIT ${REVIEWS_LIMIT}`,
    [from, to],
  );
  return c.json({ reviews: rows.map((r) => ({ ...r, page_id: Number(r.page_id), staff_user_id: r.staff_user_id === null ? null : Number(r.staff_user_id) })) });
});

/** Quản lý trở lên chỉnh người được tính cho một đánh giá (staff_user_id null = không thuộc ai). Lần chỉnh tay được giữ, đồng bộ không ghi đè. */
pkGoogleReviewRoutes.put('/reviews/:pageId/:reviewId/attribution', requireRole('manager'), async (c) => {
  const pageId = idParam(c, 'pageId');
  const reviewId = c.req.param('reviewId');
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(reviewId)) throw new HttpError(400, 'Mã đánh giá không hợp lệ');
  const b = await parseBody(c, z.object({ staff_user_id: z.number().int().positive().nullable() }).strict());
  if (b.staff_user_id !== null && !(await one('SELECT 1 FROM users WHERE id=$1 AND active', [b.staff_user_id]))) throw new HttpError(404, 'Không thấy nhân viên');
  const uid = c.get('user').id;
  const done = await withTx(async (cx) => {
    const ex = await cx.query<{ request_id: number | null }>('SELECT request_id FROM google_review_attributions WHERE page_id=$1 AND review_id=$2 FOR UPDATE', [pageId, reviewId]);
    if (!(await cx.query('SELECT 1 FROM google_reviews WHERE page_id=$1 AND review_id=$2', [pageId, reviewId])).rows.length) return false;
    // Đổi người thì lượt xin cũ được nhả để ghép lại
    const oldReq = ex.rows[0]?.request_id ?? null;
    if (oldReq !== null) await cx.query('UPDATE google_review_requests SET matched_review_id=NULL WHERE id=$1', [oldReq]);
    await cx.query(
      `INSERT INTO google_review_attributions (page_id, review_id, staff_user_id, request_id, method, set_by) VALUES ($1,$2,$3,NULL,'manual',$4)
       ON CONFLICT (page_id, review_id) DO UPDATE SET staff_user_id=EXCLUDED.staff_user_id, request_id=NULL, method='manual', set_by=EXCLUDED.set_by, updated_at=now()`,
      [pageId, reviewId, b.staff_user_id, uid],
    );
    return true;
  });
  if (!done) throw new HttpError(404, 'Không thấy đánh giá');
  await audit(uid, 'GOOGLE_REVIEW_ATTRIBUTION', 'page', pageId, undefined, { review_id: reviewId, staff_user_id: b.staff_user_id });
  return c.json({ ok: true });
});
