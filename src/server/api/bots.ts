// Bot (thương hiệu) và nguồn giá. Khoá nguồn giá được mã hoá, không bao giờ trả về.
import { Hono } from 'hono';
import { z } from 'zod';
import { one, query } from '../../db/index.js';
import { decrypt, encrypt } from '../../lib/crypto.js';
import { createPriceSource } from '../external.js';
import { normalizeSapoStore } from '../../lib/price-sources/sapo-source.js';
import { MAX_ORIGIN_ROWS, parseOriginTable } from '../../lib/product-origins.js';
import { loadProductOrigins, replaceProductOrigins } from '../../db/product-origins.js';
import { audit } from '../audit.js';
import { requireAdmin, type AppEnv } from '../auth-middleware.js';
import { log } from '../logger.js';
import { HttpError, idParam, parseBody, safeLast4 } from '../util.js';

export const botRoutes = new Hono<AppEnv>();

// Tên cửa hàng: nhận tên trần hoặc địa chỉ https://<tên cửa hàng>.mysapo.net/, lưu dạng tên trần
const SAPO_STORE_MSG = 'Tên cửa hàng Sapo không hợp lệ: nhập tên cửa hàng hoặc địa chỉ dạng https://<tên cửa hàng>.mysapo.net';
const sapoCfg = z.object({
  store: z.string().trim().min(1).max(200).transform((v, ctx) => normalizeSapoStore(v) ?? (ctx.addIssue({ code: 'custom', message: SAPO_STORE_MSG }), z.NEVER)),
  apiKey: z.string().trim().min(4).max(300), apiPassword: z.string().trim().min(4).max(300) });
const poscakeCfg = z.object({ shopId: z.string().trim().min(1).max(100), apiKey: z.string().trim().min(4).max(300) });

const botSchema = z.object({
  name: z.string().trim().min(1).max(80),
  brand: z.string().trim().min(1).max(80),
  price_source: z.enum(['none', 'sapo', 'poscake']),
  price_config: z.record(z.string(), z.unknown()).optional(),
});

interface BotRow {
  id: number;
  name: string;
  brand: string;
  price_source: 'none' | 'sapo' | 'poscake';
  price_config_enc: string | null;
  price_last_check_at: string | null;
  price_last_check_ok: boolean | null;
  price_last_check_note: string | null;
}

function publicBot(r: BotRow) {
  const enc = r.price_config_enc;
  const last4 = enc
    ? safeLast4(() => {
        const cfg = JSON.parse(decrypt(enc)) as { apiKey?: string };
        return cfg.apiKey ?? '';
      })
    : null;
  return {
    id: r.id,
    name: r.name,
    brand: r.brand,
    price_source: r.price_source,
    price_config: { configured: !!enc, last4 },
    price_last_check_at: r.price_last_check_at,
    price_last_check_ok: r.price_last_check_ok,
    price_last_check_note: r.price_last_check_note,
  };
}

/** Kiểm cấu hình theo nguồn giá rồi mã hoá. */
function encryptConfig(source: 'none' | 'sapo' | 'poscake', cfg: unknown): string | null {
  if (source === 'none') return null;
  const parsed = (source === 'sapo' ? sapoCfg : poscakeCfg).safeParse(cfg);
  if (!parsed.success) {
    const storeIssue = parsed.error.issues.find((i) => i.message === SAPO_STORE_MSG);
    throw new HttpError(400, storeIssue ? SAPO_STORE_MSG : 'Điền đủ thông tin kết nối nguồn giá');
  }
  return encrypt(JSON.stringify(parsed.data));
}

botRoutes.get('/', async (c) => {
  const rows = await query<BotRow>('SELECT id, name, brand, price_source, price_config_enc, price_last_check_at, price_last_check_ok, price_last_check_note FROM bots ORDER BY id');
  return c.json({ bots: rows.map(publicBot) });
});

botRoutes.post('/', requireAdmin, async (c) => {
  const b = await parseBody(c, botSchema);
  const enc = encryptConfig(b.price_source, b.price_config);
  const row = await one<BotRow>(
    `INSERT INTO bots (name, brand, price_source, price_config_enc) VALUES ($1,$2,$3,$4)
     RETURNING id, name, brand, price_source, price_config_enc, price_last_check_at, price_last_check_ok, price_last_check_note`,
    [b.name, b.brand, b.price_source, enc],
  );
  await audit(c.get('user').id, 'BOT_CREATE', 'bot', row!.id, undefined, { name: b.name, brand: b.brand, price_source: b.price_source });
  return c.json({ bot: publicBot(row!) });
});

botRoutes.patch('/:id', requireAdmin, async (c) => {
  const id = idParam(c);
  const b = await parseBody(c, botSchema.partial());
  const old = await one<BotRow>('SELECT * FROM bots WHERE id=$1', [id]);
  if (!old) throw new HttpError(404, 'Không thấy bot');
  const source = b.price_source ?? old.price_source;
  let enc: string | null = old.price_config_enc;
  if (b.price_config !== undefined) enc = encryptConfig(source, b.price_config);
  else if (source !== old.price_source) enc = null; // đổi nguồn mà chưa nhập khoá mới thì bỏ khoá cũ
  const row = await one<BotRow>(
    `UPDATE bots SET name=$2, brand=$3, price_source=$4, price_config_enc=$5, updated_at=now(),
       price_last_check_at = CASE WHEN $6 THEN NULL ELSE price_last_check_at END,
       price_last_check_ok = CASE WHEN $6 THEN NULL ELSE price_last_check_ok END,
       price_last_check_note = CASE WHEN $6 THEN NULL ELSE price_last_check_note END
     WHERE id=$1 RETURNING id, name, brand, price_source, price_config_enc, price_last_check_at, price_last_check_ok, price_last_check_note`,
    [id, b.name ?? old.name, b.brand ?? old.brand, source, enc, enc !== old.price_config_enc],
  );
  await audit(
    c.get('user').id,
    'BOT_UPDATE',
    'bot',
    id,
    { name: old.name, brand: old.brand, price_source: old.price_source, key_changed: false },
    { name: row!.name, brand: row!.brand, price_source: row!.price_source, key_changed: enc !== old.price_config_enc },
  );
  return c.json({ bot: publicBot(row!) });
});

botRoutes.post('/:id/price-check', requireAdmin, async (c) => {
  const id = idParam(c);
  const bot = await one<BotRow>('SELECT * FROM bots WHERE id=$1', [id]);
  if (!bot) throw new HttpError(404, 'Không thấy bot');
  if (bot.price_source === 'none' || !bot.price_config_enc) throw new HttpError(400, 'Bot chưa có nguồn giá để kiểm');
  let result: { ok: boolean; note: string; count?: number };
  try {
    const cfg = JSON.parse(decrypt(bot.price_config_enc)) as object;
    result = await createPriceSource(bot.price_source, cfg).ping();
  } catch (e) {
    log.warn({ err: (e as Error).message, botId: id }, 'Kiểm nguồn giá lỗi');
    result = { ok: false, note: 'Không kết nối được nguồn giá' };
  }
  await query('UPDATE bots SET price_last_check_at=now(), price_last_check_ok=$2, price_last_check_note=$3 WHERE id=$1', [id, result.ok, result.note.slice(0, 300)]);
  await audit(c.get('user').id, 'BOT_PRICE_CHECK', 'bot', id, undefined, { ok: result.ok });
  return c.json(result);
});

// Nguồn gốc sản phẩm (xách tay / tem phụ): trình duyệt đọc file .xlsx/.csv thành bảng chữ rồi gửi lên; máy chủ kiểm từng dòng và thay toàn bộ
botRoutes.get('/:id/origins', requireAdmin, async (c) => {
  const id = idParam(c);
  const rows = await loadProductOrigins(id);
  return c.json({ total: rows.length, xach_tay: rows.filter((r) => r.kind === 'xach_tay').length, tem_phu: rows.filter((r) => r.kind === 'tem_phu').length, sample: rows.slice(0, 50) });
});

const originTable = z.object({
  rows: z.array(z.array(z.union([z.string().max(500), z.number(), z.null()])).max(20)).min(1).max(MAX_ORIGIN_ROWS + 1),
  /** true = chỉ kiểm, chưa lưu (xem trước) */
  dry_run: z.boolean().optional(),
});

botRoutes.put('/:id/origins', requireAdmin, async (c) => {
  const id = idParam(c);
  if (!(await one('SELECT 1 FROM bots WHERE id=$1', [id]))) throw new HttpError(404, 'Không thấy bot');
  const body = await parseBody(c, originTable);
  const { items, errors } = parseOriginTable(body.rows);
  if (body.dry_run) return c.json({ saved: 0, valid: items.length, errors: errors.slice(0, 100) });
  if (!items.length) throw new HttpError(400, errors[0]?.reason ?? 'File không có dòng hợp lệ');
  const saved = await replaceProductOrigins(id, items);
  await audit(c.get('user').id, 'BOT_ORIGINS_REPLACE', 'bot', id, undefined, { saved, errors: errors.length });
  return c.json({ saved, valid: items.length, errors: errors.slice(0, 100) });
});
