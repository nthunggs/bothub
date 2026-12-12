// Thử bot: chạy đúng pipeline của worker ở chế độ không gửi cho ai.
import { Hono } from 'hono';
import { z } from 'zod';
import { one } from '../../db/index.js';
import { runDry } from '../external.js';
import { runOrderDry, TRY_HISTORY_MAX, type OrderDryDeps } from '../try-order.js';
import { TRY_IMAGE_MAX_B64, TRY_IMAGE_TYPES } from '../try-extras.js';
import { getPriceSource } from '../../lib/price-sources/index.js';
import { getProducts } from '../bridge-products.js';
import { cardLookupFor } from '../card-lookup.js';
import { bridgeSourceOf } from '../../inbox/send.js';
import { requireRole } from '../access.js';
import type { AppEnv } from '../auth-middleware.js';
import { log } from '../logger.js';
import { RateLimiter } from '../rate-limit.js';
import { repo } from '../../worker/repo.js';
import { HttpError, parseBody } from '../util.js';

/** 30 lần thử mỗi giờ cho mỗi người dùng, vì mỗi lần có thể tốn tiền AI. */
export const tryLimiter = new RateLimiter(30, 3_600_000);

/** Phụ thuộc của chế độ thử bot tạo đơn (test thay fetch Sapo, AI giả) */
export const orderDryDeps: OrderDryDeps = {};

const trySchema = z.object({
  bot_id: z.coerce.number().int().positive(),
  page_id: z.coerce.number().int().positive().optional(),
  source: z.enum(['inbox', 'comment']),
  text: z.string().trim().max(2000).default(''),
  /** Khách gửi thẻ sản phẩm của sàn (mã sản phẩm chọn ở danh sách của gian) */
  card: z.object({ product_id: z.string().regex(/^[0-9]{1,30}$/) }).optional(),
  /** Khách Messenger/Instagram gửi thẻ sản phẩm của danh mục Trang (chọn hoặc nhập một sản phẩm của gian), không kèm chữ */
  shared_card: z.object({
    title: z.string().trim().min(1).max(200),
    price: z.string().trim().max(40).optional(),
    retailer_id: z.string().trim().regex(/^[\w.:\-/]{1,100}$/).optional(),
  }).optional(),
  /** Khách gửi kèm một ảnh (trình duyệt đã thu nhỏ) */
  image: z.object({ media_type: z.enum(TRY_IMAGE_TYPES), data: z.string().max(TRY_IMAGE_MAX_B64) }).optional(),
  /** classic = bot cũ (mặc định, như trước); order = bot tư vấn và tạo đơn chạy thử, không ghi gì */
  mode: z.enum(['classic', 'order']).default('classic'),
  /** Các câu trước của cuộc thử, để bot thấy hội thoại nhiều lượt */
  history: z.array(z.object({ from: z.enum(['customer', 'bot']), text: z.string().max(2000) })).max(TRY_HISTORY_MAX).default([]),
  /** Trạng thái thử của câu trước (chuỗi có chữ ký do máy chủ trả) */
  state: z.string().max(120_000).nullish(),
  /** Thử như thể công tắc "Bot trả lời theo ngôn ngữ của khách" đã bật hoặc tắt (không đổi cài đặt thật); bỏ trống = theo Cài đặt › Translator */
  reply_in_customer_language: z.boolean().optional(),
}).refine((b) => b.text !== '' || b.card !== undefined || b.shared_card !== undefined || b.image !== undefined, { message: 'Nhập câu khách hỏi, hoặc gửi thẻ sản phẩm hoặc ảnh' })
  .refine((b) => [b.card, b.shared_card, b.image].filter((x) => x !== undefined).length <= 1, { message: 'Mỗi lần thử gửi thẻ sản phẩm hoặc ảnh, không gửi cả hai' })
  .refine((b) => !b.shared_card || b.text === '', { message: 'Thử khách chỉ gửi thẻ sản phẩm thì không nhập chữ kèm' });

export const tryRoutes = new Hono<AppEnv>();
tryRoutes.use('*', requireRole('lead', 'Chỉ Trưởng nhóm CS trở lên thử bot'));

tryRoutes.post('/', async (c) => {
  if (!tryLimiter.take(String(c.get('user').id))) throw new HttpError(429, 'Thử quá nhiều lần trong một giờ, đợi một lúc rồi thử lại');
  const b = await parseBody(c, trySchema);
  if (!(await one('SELECT 1 FROM bots WHERE id=$1', [b.bot_id]))) throw new HttpError(400, 'Bot không tồn tại');
  if (b.page_id && !(await one('SELECT 1 FROM pages WHERE id=$1', [b.page_id]))) throw new HttpError(400, 'Page không tồn tại');
  const extra = { ...(b.card ? { card: b.card } : {}), ...(b.shared_card ? { sharedCard: b.shared_card } : {}), ...(b.image ? { image: b.image } : {}) };
  try {
    // Bot tư vấn và tạo đơn thử được cả tin nhắn và bình luận (bình luận chỉ tra cứu), như hộp thư
    const out = b.mode === 'order'
      ? await runOrderDry({ userId: c.get('user').id, botId: b.bot_id, pageId: b.page_id, source: b.source, text: b.text, history: b.history, state: b.state ?? null, extra, ...(b.reply_in_customer_language !== undefined ? { replyInCustomerLanguage: b.reply_in_customer_language } : {}) }, orderDryDeps)
      : await runDry({ botId: b.bot_id, pageId: b.page_id, source: b.source, text: b.text, history: b.history, extra }, orderDryDeps);
    // Lần thử có gọi AI cũng tính vào số liệu dùng và hạn mức tháng
    if (out.provider && out.usage) {
      try {
        await repo.upsertUsage(out.provider.id, out.usage, out.costVnd);
      } catch (e) {
        log.warn({ err: (e as Error).message }, 'Không ghi được lượt dùng AI của lần thử');
      }
    }
    const { provider: _p, usage: _u, ...pub } = out;
    return c.json(pub);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    log.error({ err: (e as Error).message }, 'Thử bot lỗi');
    throw new HttpError(502, 'Bot chưa trả lời được, thử lại sau');
  }
});

/** Danh sách sản phẩm của gian sàn đã chọn, để chọn món gửi thẻ khi thử (cùng nguồn với hộp "Chọn sản phẩm gửi cho khách") */
const productsQuery = z.object({
  page_id: z.coerce.number().int().positive(),
  q: z.string().max(80).optional().transform((v) => (v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()),
  cursor: z.string().regex(/^[\x21-\x7e]{1,200}$/).optional(),
});

export const tryProductDeps: { fetchFn?: typeof fetch } = {};

tryRoutes.get('/products', async (c) => {
  const q = productsQuery.safeParse(c.req.query());
  if (!q.success) throw new HttpError(400, 'Tham số không hợp lệ');
  const page = await one<{ channel_kind: string; platform: string; external_id: string | null }>('SELECT channel_kind, platform, external_id FROM pages WHERE id=$1', [q.data.page_id]);
  if (!page) throw new HttpError(400, 'Page không tồn tại');
  const source = bridgeSourceOf(page.channel_kind, page.platform);
  if (!source || !cardLookupFor(page.channel_kind, page.platform, page.external_id) || !page.external_id) throw new HttpError(400, 'Gian này không có thẻ sản phẩm (chỉ Shopee, TikTok Shop)');
  const r = await getProducts({ source, account: page.external_id, q: q.data.q, cursor: q.data.cursor ?? null }, tryProductDeps);
  if (!r.ok) throw new HttpError(502, 'Chưa lấy được danh sách sản phẩm từ app sàn, thử lại sau');
  c.header('Cache-Control', 'private, no-store');
  if (!r.supported) return c.json({ supported: false, products: [], next_cursor: null });
  return c.json({
    supported: true,
    products: r.page.products.map((p) => ({ id: p.id, title: p.title, price_min: p.price_min, price_max: p.price_max, stock: p.stock })),
    next_cursor: r.page.next_cursor,
  });
});

/** Sản phẩm của bot (nguồn giá: Sapo, POSCake) để chọn món gửi như thẻ sản phẩm Messenger/Instagram khi thử; tìm theo tên hoặc mã, tối thiểu 2 ký tự */
const sharedProductsQuery = z.object({
  bot_id: z.coerce.number().int().positive(),
  q: z.string().max(80).transform((v) => v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()),
});
export const MAX_SHARED_PRODUCTS = 20;

tryRoutes.get('/shared-products', async (c) => {
  const q = sharedProductsQuery.safeParse(c.req.query());
  if (!q.success) throw new HttpError(400, 'Tham số không hợp lệ');
  const bot = await one<{ id: number; price_source: 'none' | 'sapo' | 'poscake'; price_config_enc: string | null }>('SELECT id, price_source, price_config_enc FROM bots WHERE id=$1', [q.data.bot_id]);
  if (!bot) throw new HttpError(400, 'Bot không tồn tại');
  c.header('Cache-Control', 'private, no-store');
  const source = getPriceSource({ id: Number(bot.id), price_source: bot.price_source, price_config_enc: bot.price_config_enc });
  if (!source) return c.json({ supported: false, products: [] });
  if (q.data.q.length < 2) return c.json({ supported: true, products: [] });
  try {
    const items = await source.lookup({ name: q.data.q });
    return c.json({ supported: true, products: items.slice(0, MAX_SHARED_PRODUCTS).map((i) => ({ sku: i.sku, name: i.name, price_vnd: i.price_vnd, stock: i.stock })) });
  } catch (e) {
    log.warn({ err: (e as Error).message }, 'Thử bot: không tìm được sản phẩm của bot');
    throw new HttpError(502, 'Chưa lấy được sản phẩm từ nguồn giá, thử lại sau');
  }
});
