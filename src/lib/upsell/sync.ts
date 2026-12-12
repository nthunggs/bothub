// Đồng bộ nguồn Up AOV của từng bot (Lark Base hoặc Google Sheets) → hai bảng upsell_pairs, upsell_promos (mỗi dòng gắn bot_id).
// Chạy 30 phút một lần ở worker cho từng bot đã có nguồn (lỗi của bot này không chặn bot khác) và khi Quản trị bấm "Đồng bộ ngay" ở hộp Up AOV của bot.
// - Chỉ dòng hợp lệ được lưu. Nguồn lỗi, chưa chia sẻ, thiếu bảng hay cột thì giữ nguyên dữ liệu lần trước và ghi lỗi vào trạng thái.
// - Nội dung nguồn không đổi từ lần trước thì không kiểm lại với Sapo (tối đa 6 giờ mới kiểm lại) và không ghi DB.
// - Link và trạng thái (giờ đồng bộ, số dòng, danh sách dòng lỗi) nằm trong bot_upsell_sources, không có bảng lịch sử.
import { createHash } from 'node:crypto';
import { one, query, withTx } from '../../db/index.js';
import { integ } from '../integration-config.js';
import { listSapoConnections, sapoClientOfConnection } from '../sapo/connections.js';
import { logger } from '../../worker/log.js';
import { readUpsellSheet } from './google-sheet.js';
import { readUpsellBase, UpsellSyncError, type BaseData, type SyncFailure } from './lark-base.js';
import type { SourceKind, SourceLink } from './source-link.js';
import { buildKnownProducts, normStore, validatePairs, validatePromos, type KnownProducts, type PairOut, type PromoOut, type RowError } from './validate.js';

export const SYNC_EVERY_MS = 30 * 60_000;
/** Kiểm lại mã sản phẩm với Sapo ít nhất chừng này dù nguồn không đổi (sản phẩm mới thêm hoặc bị xoá bên Sapo) */
export const CATALOG_RECHECK_MS = 6 * 3_600_000;
export const MAX_ERRORS_KEPT = 200;

export interface TableCount {
  /** Dòng có nội dung (không tính dòng trống) */
  rows: number;
  valid: number;
  /** Trong số hợp lệ, số dòng đang bật */
  enabled: number;
}

export interface SyncState {
  /** Lần đồng bộ gần nhất (kể cả lần lỗi), ISO */
  at: string | null;
  /** Lần gần nhất đồng bộ thành công, ISO */
  okAt: string | null;
  ok: boolean;
  error: string | null;
  /** Loại lỗi gần nhất (để giao diện hiện đúng cách xử lý); null khi không lỗi */
  errorKind: SyncFailure | 'unexpected' | null;
  rawHash: string | null;
  dataHash: string | null;
  catalogAt: number | null;
  pairs: TableCount;
  promos: TableCount;
  errors: RowError[];
  errorsTruncated: boolean;
}

const EMPTY_COUNT: TableCount = { rows: 0, valid: 0, enabled: 0 };
export const EMPTY_STATE: SyncState = { at: null, okAt: null, ok: false, error: null, errorKind: null, rawHash: null, dataHash: null, catalogAt: null, pairs: EMPTY_COUNT, promos: EMPTY_COUNT, errors: [], errorsTruncated: false };

export interface SyncDeps {
  fetchFn?: typeof fetch;
  now?: () => number;
  /** Đọc hai bảng của nguồn (test thay bằng dữ liệu giả lập) */
  read?: (source: BotSource) => Promise<BaseData>;
  /** Sản phẩm và cửa hàng botHub biết (test thay bằng dữ liệu giả lập) */
  known?: () => Promise<{ products: KnownProducts; stores: Set<string> }>;
}

export interface BotSource {
  botId: number;
  kind: SourceKind;
  url: string;
  sourceId: string;
}

interface SourceDb {
  bot_id: string;
  kind: SourceKind;
  url: string;
  source_id: string;
  state: Partial<SyncState> | null;
}
const toSource = (r: SourceDb): BotSource => ({ botId: Number(r.bot_id), kind: r.kind, url: r.url, sourceId: r.source_id });

/** Nguồn Up AOV của một bot; null khi bot chưa có nguồn */
export async function loadSource(botId: number): Promise<BotSource | null> {
  const r = await one<SourceDb>('SELECT bot_id::text, kind, url, source_id, state FROM bot_upsell_sources WHERE bot_id=$1', [botId]);
  return r ? toSource(r) : null;
}

/** Mọi bot đã có nguồn (worker đồng bộ lần lượt) */
export async function listSources(): Promise<BotSource[]> {
  return (await query<SourceDb>('SELECT bot_id::text, kind, url, source_id, state FROM bot_upsell_sources ORDER BY bot_id')).map(toSource);
}

export async function loadState(botId: number): Promise<SyncState> {
  const r = await one<{ state: Partial<SyncState> | null }>('SELECT state FROM bot_upsell_sources WHERE bot_id=$1', [botId]);
  return r?.state ? { ...EMPTY_STATE, ...r.state } : EMPTY_STATE;
}

async function saveState(botId: number, s: SyncState): Promise<SyncState> {
  await query('UPDATE bot_upsell_sources SET state=$2::jsonb, updated_at=now() WHERE bot_id=$1', [botId, JSON.stringify(s)]);
  return s;
}

/** Đặt nguồn của bot. Nguồn khác nguồn cũ thì dữ liệu và trạng thái cũ bị xoá (nguồn mới đồng bộ lại từ đầu); trả true khi có đổi nguồn. */
export async function saveSource(botId: number, link: SourceLink): Promise<boolean> {
  const before = await loadSource(botId);
  const changed = !before || before.kind !== link.kind || before.sourceId !== link.sourceId;
  await query(
    `INSERT INTO bot_upsell_sources (bot_id, kind, url, source_id) VALUES ($1,$2,$3,$4)
     ON CONFLICT (bot_id) DO UPDATE SET kind=EXCLUDED.kind, url=EXCLUDED.url, source_id=EXCLUDED.source_id, updated_at=now()`,
    [botId, link.kind, link.url, link.sourceId],
  );
  if (changed) await clearBotData(botId, true);
  return changed;
}

/** Gỡ nguồn của bot: xoá dữ liệu đã đồng bộ và trạng thái, nhân viên và bot không còn thấy gợi ý hay CTKM của bot này */
export async function removeSource(botId: number): Promise<void> {
  await clearBotData(botId, false);
  await query('DELETE FROM bot_upsell_sources WHERE bot_id=$1', [botId]);
}

async function clearBotData(botId: number, resetState: boolean): Promise<void> {
  await withTx(async (tx) => {
    await tx.query('DELETE FROM upsell_pairs WHERE bot_id=$1', [botId]);
    await tx.query('DELETE FROM upsell_promos WHERE bot_id=$1', [botId]);
    if (resetState) await tx.query("UPDATE bot_upsell_sources SET state='{}'::jsonb WHERE bot_id=$1", [botId]);
  });
}

/** Sản phẩm của mọi cửa hàng Sapo đã nối (danh mục đệm của client Sapo) và tên cửa hàng, tên gian */
export async function loadKnown(fetchFn: typeof fetch = fetch): Promise<{ products: KnownProducts; stores: Set<string> }> {
  const conns = await listSapoConnections();
  if (!conns.length) throw new UpsellSyncError('no_sapo', 'Chưa nối Sapo nên chưa kiểm được mã sản phẩm. Nối Sapo ở trang Kết nối');
  const variants: { variant_id: string; sku: string | null }[] = [];
  const stores = new Set<string>();
  for (const c of conns) {
    stores.add(normStore(c.store));
    try {
      variants.push(...(await sapoClientOfConnection(c, fetchFn).listCatalog()));
    } catch {
      throw new UpsellSyncError('sapo', 'Chưa đọc được danh sách sản phẩm từ Sapo, botHub giữ dữ liệu cũ và thử lại sau');
    }
  }
  for (const p of await query<{ name: string }>('SELECT name FROM pages')) stores.add(normStore(p.name));
  stores.delete('');
  return { products: buildKnownProducts(variants), stores };
}

const sha = (v: unknown): string => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 32);
const count = (rows: number, valid: { enabled: boolean }[]): TableCount => ({ rows, valid: valid.length, enabled: valid.filter((x) => x.enabled).length });

async function replaceData(botId: number, pairs: PairOut[], promos: PromoOut[]): Promise<void> {
  await withTx(async (tx) => {
    await tx.query('DELETE FROM upsell_pairs WHERE bot_id=$1', [botId]);
    await tx.query('DELETE FROM upsell_promos WHERE bot_id=$1', [botId]);
    if (pairs.length) {
      await tx.query(
        `INSERT INTO upsell_pairs (bot_id, trigger_variant_id, suggest_variant_id, kind, pitch, priority, enabled)
         SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::int[], $7::bool[])`,
        [botId, pairs.map((p) => p.trigger), pairs.map((p) => p.suggest), pairs.map((p) => p.kind), pairs.map((p) => p.pitch), pairs.map((p) => p.priority), pairs.map((p) => p.enabled)],
      );
    }
    for (const p of promos) {
      await tx.query(
        'INSERT INTO upsell_promos (bot_id, name, pitch, offer, variant_ids, date_from, date_to, channels, stores, enabled) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
        [botId, p.name, p.pitch, p.offer, p.variantIds, p.dateFrom, p.dateTo, p.channels, p.stores, p.enabled],
      );
    }
  });
}

const running = new Map<number, Promise<SyncState>>();

/**
 * Một lượt đồng bộ của một bot. force = Quản trị bấm nút: luôn kiểm lại mã sản phẩm với Sapo. Không ném lỗi: lỗi nằm trong state.error.
 * Hai lượt chồng nhau của cùng một bot (worker và nút bấm cùng lúc, trong cùng tiến trình) dùng chung một lượt.
 */
export function syncUpsell(botId: number, opts: { force?: boolean } = {}, deps: SyncDeps = {}): Promise<SyncState> {
  const cur = running.get(botId);
  if (cur) return cur;
  const p = run(botId, opts.force === true, deps).finally(() => {
    running.delete(botId);
  });
  running.set(botId, p);
  return p;
}

async function run(botId: number, force: boolean, deps: SyncDeps): Promise<SyncState> {
  const now = deps.now ?? Date.now;
  const prev = await loadState(botId);
  const stamp = new Date(now()).toISOString();
  const source = await loadSource(botId);
  if (!source) return prev;
  const save = (s: SyncState): Promise<SyncState> => saveState(botId, s);
  try {
    const raw = await (deps.read ?? defaultRead(deps.fetchFn))(source);
    const rawHash = sha(raw);
    const fresh = prev.ok && prev.rawHash === rawHash && prev.catalogAt !== null && now() - prev.catalogAt < CATALOG_RECHECK_MS;
    if (fresh && !force) return await save({ ...prev, at: stamp });
    const known = await (deps.known ?? (() => loadKnown(deps.fetchFn)))();
    const ctx = { products: known.products, stores: known.stores };
    const pairs = validatePairs(raw.pairs, ctx);
    const promos = validatePromos(raw.promos, ctx);
    const dataHash = sha({ p: pairs.ok, c: promos.ok });
    if (dataHash !== prev.dataHash) await replaceData(botId, pairs.ok, promos.ok);
    const all = [...pairs.errors, ...promos.errors];
    const next: SyncState = {
      at: stamp, okAt: stamp, ok: true, error: null, errorKind: null, rawHash, dataHash, catalogAt: now(),
      pairs: count(pairs.ok.length + pairs.errors.length, pairs.ok), promos: count(promos.ok.length + promos.errors.length, promos.ok),
      errors: all.slice(0, MAX_ERRORS_KEPT), errorsTruncated: all.length > MAX_ERRORS_KEPT,
    };
    logger.info({ botId, kind: source.kind, pairs: next.pairs, promos: next.promos, errors: all.length }, 'đồng bộ gợi ý bán thêm của bot');
    return await save(next);
  } catch (err) {
    const known = err instanceof UpsellSyncError;
    logger.warn({ botId, kind: known ? err.kind : 'unexpected', err: known ? undefined : (err as Error).name }, 'đồng bộ gợi ý bán thêm lỗi');
    return save({ ...prev, at: stamp, ok: false, error: known ? err.message : 'Đồng bộ lỗi không rõ nguyên nhân, thử lại sau', errorKind: known ? err.kind : 'unexpected' });
  }
}

function defaultRead(fetchFn?: typeof fetch): (s: BotSource) => Promise<BaseData> {
  return (s) => {
    if (s.kind === 'google_sheets') return readUpsellSheet(s.sourceId, fetchFn);
    const e = integ();
    return readUpsellBase(s.sourceId, { appId: e.LARK_APP_ID, appSecret: e.LARK_APP_SECRET }, fetchFn);
  };
}
