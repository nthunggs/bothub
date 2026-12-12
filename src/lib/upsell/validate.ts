// Kiểm từng dòng của hai bảng Base trước khi dùng. Dòng sai bị loại và hiện ở Cài đặt kèm lý do; dòng đúng mới được lưu và dùng để gợi ý.
// Hàm thuần: không đụng DB, mạng hay Sapo (danh mục sản phẩm và danh sách cửa hàng do bên gọi đưa vào).
import { normalizeVi } from '../text.js';
import { cellBool, cellDate, cellList, cellNumber, cellText, type Cell } from './cells.js';
import { CHANNEL_BY_KEY, channelKey, CHANNEL_LABELS, DEFAULT_PRIORITY, KIND_BY_LABEL, NAME_MAX, OFFER_MAX, PAIR_COLS, PAIR_TABLE, PITCH_MAX, PROMO_COLS, PROMO_TABLE, type PromoChannel } from './columns.js';

/** Một dòng thô của bảng: số thứ tự dòng (từ 1, theo thứ tự Lark trả về) và ô theo tên cột */
export interface RawRow {
  row: number;
  cells: Record<string, Cell>;
}

/** Sản phẩm botHub biết (gộp danh mục Sapo của mọi cửa hàng đã nối) */
export interface KnownProducts {
  ids: ReadonlySet<string>;
  /** SKU viết thường → mã biến thể có SKU đó */
  bySku: ReadonlyMap<string, readonly string[]>;
}

export interface ValidateCtx {
  products: KnownProducts;
  /** Tên cửa hàng Sapo và tên gian đã chuẩn hoá bằng normStore */
  stores: ReadonlySet<string>;
}

export interface RowError {
  table: typeof PAIR_TABLE | typeof PROMO_TABLE;
  row: number;
  /** Nhận diện dòng cho người điền (vd tên chương trình, hoặc mã đơn → mã gợi ý) */
  label: string;
  reasons: string[];
}

export interface PairOut {
  trigger: string;
  suggest: string;
  kind: 'upsell' | 'cross_sell';
  pitch: string;
  priority: number;
  enabled: boolean;
}

export interface PromoOut {
  name: string;
  pitch: string;
  offer: string;
  variantIds: string[];
  dateFrom: string;
  dateTo: string;
  /** Trống = mọi gian của bot */
  channels: PromoChannel[];
  stores: string[];
  enabled: boolean;
}

export const normStore = (s: string): string => normalizeVi(s).replace(/[^a-z0-9]+/g, '');
const normSku = (s: string): string => s.normalize('NFC').trim().toLowerCase();

export function buildKnownProducts(variants: Iterable<{ variant_id: string; sku: string | null }>): KnownProducts {
  const ids = new Set<string>();
  const bySku = new Map<string, string[]>();
  for (const v of variants) {
    ids.add(v.variant_id);
    const k = v.sku ? normSku(v.sku) : '';
    if (k) bySku.set(k, [...(bySku.get(k) ?? []), v.variant_id]);
  }
  return { ids, bySku };
}

type Resolved = { id: string } | { error: string };

/** Mã trên Base (SKU của biến thể trên Sapo) → mã biến thể Sapo, tra bằng danh mục sản phẩm đã nạp sẵn. Không dùng mã nội bộ của biến thể. */
export function resolveProduct(raw: string, p: KnownProducts): Resolved {
  const hit = p.bySku.get(normSku(raw));
  if (hit?.length === 1) return { id: hit[0]! };
  if (hit && hit.length > 1) return { error: `mã SKU “${raw}” trùng nhiều sản phẩm trên Sapo` };
  return { error: `mã sản phẩm “${raw}” không có trong dữ liệu sản phẩm botHub biết` };
}

/** Dòng trống hẳn (Lark hay để sẵn vài dòng trống): bỏ qua, không tính là lỗi */
const isBlank = (cells: Record<string, Cell>): boolean => Object.values(cells).every((v) => v !== true && cellText(v) === '');

export function validatePairs(rows: RawRow[], ctx: ValidateCtx): { ok: PairOut[]; errors: RowError[] } {
  const ok: PairOut[] = [];
  const errors: RowError[] = [];
  const seen = new Map<string, number>();
  for (const r of rows) {
    if (isBlank(r.cells)) continue;
    const c = PAIR_COLS;
    const reasons: string[] = [];
    const trigRaw = cellText(r.cells[c.trigger]);
    const sugRaw = cellText(r.cells[c.suggest]);
    let trigger: string | null = null;
    let suggest: string | null = null;
    if (!trigRaw) reasons.push('thiếu sản phẩm trong đơn');
    else {
      const x = resolveProduct(trigRaw, ctx.products);
      if ('error' in x) reasons.push(x.error);
      else trigger = x.id;
    }
    if (!sugRaw) reasons.push('thiếu sản phẩm gợi ý');
    else {
      const x = resolveProduct(sugRaw, ctx.products);
      if ('error' in x) reasons.push(x.error);
      else suggest = x.id;
    }
    if (trigger && suggest && trigger === suggest) reasons.push('sản phẩm gợi ý trùng sản phẩm trong đơn');
    const kindRaw = cellText(r.cells[c.kind]);
    const kind = KIND_BY_LABEL[kindRaw.toLowerCase()];
    if (!kindRaw) reasons.push('thiếu loại (chọn Upsell hoặc Cross-sell)');
    else if (!kind) reasons.push(`loại “${kindRaw}” không hợp lệ (chọn Upsell hoặc Cross-sell)`);
    const pitch = cellText(r.cells[c.pitch]);
    if (!pitch) reasons.push('thiếu câu mời nói với khách');
    else if ([...pitch].length > PITCH_MAX) reasons.push(`câu mời dài quá ${PITCH_MAX} ký tự`);
    const pr = cellNumber(r.cells[c.priority]);
    if (pr === undefined || (pr !== null && (!Number.isInteger(pr) || pr < 1 || pr > 9999))) reasons.push('ưu tiên phải là số nguyên từ 1');
    if (trigger && suggest && trigger !== suggest) {
      const key = `${trigger}>${suggest}`;
      const first = seen.get(key);
      if (first !== undefined) reasons.push(`trùng cặp sản phẩm với dòng ${first}`);
      else seen.set(key, r.row);
    }
    if (reasons.length || !trigger || !suggest || !kind) {
      errors.push({ table: PAIR_TABLE, row: r.row, label: `${trigRaw || '(trống)'} → ${sugRaw || '(trống)'}`, reasons });
      continue;
    }
    ok.push({ trigger, suggest, kind, pitch, priority: pr ?? DEFAULT_PRIORITY, enabled: cellBool(r.cells[c.enabled]) });
  }
  return { ok, errors };
}

export function validatePromos(rows: RawRow[], ctx: ValidateCtx): { ok: PromoOut[]; errors: RowError[] } {
  const ok: PromoOut[] = [];
  const errors: RowError[] = [];
  for (const r of rows) {
    if (isBlank(r.cells)) continue;
    const c = PROMO_COLS;
    const reasons: string[] = [];
    const name = cellText(r.cells[c.name]);
    if (!name) reasons.push('thiếu tên chương trình');
    else if ([...name].length > NAME_MAX) reasons.push(`tên chương trình dài quá ${NAME_MAX} ký tự`);
    const pitch = cellText(r.cells[c.pitch]);
    if (!pitch) reasons.push('thiếu câu nói với khách');
    else if ([...pitch].length > PITCH_MAX) reasons.push(`câu nói dài quá ${PITCH_MAX} ký tự`);
    const offer = cellText(r.cells[c.offer]);
    if ([...offer].length > OFFER_MAX) reasons.push(`ưu đãi dài quá ${OFFER_MAX} ký tự`);

    const variantIds: string[] = [];
    for (const code of cellList(r.cells[c.products])) {
      const x = resolveProduct(code, ctx.products);
      if ('error' in x) reasons.push(x.error);
      else if (!variantIds.includes(x.id)) variantIds.push(x.id);
    }

    const from = cellDate(r.cells[c.from]);
    const to = cellDate(r.cells[c.to]);
    if (from === null) reasons.push('thiếu ngày bắt đầu');
    else if (from === undefined) reasons.push('ngày bắt đầu không đọc được');
    if (to === null) reasons.push('thiếu ngày kết thúc');
    else if (to === undefined) reasons.push('ngày kết thúc không đọc được');
    if (from && to && to < from) reasons.push('ngày kết thúc trước ngày bắt đầu');

    const channels: PromoChannel[] = [];
    for (const label of cellList(r.cells[c.channels])) {
      const hit = CHANNEL_BY_KEY[channelKey(label)];
      if (!hit) reasons.push(`kênh “${label}” không hợp lệ (chỉ ${CHANNEL_LABELS.join(', ')}; để trống là mọi gian của bot)`);
      else if (!channels.includes(hit)) channels.push(hit);
    }

    const stores: string[] = [];
    for (const label of cellList(r.cells[c.stores])) {
      const k = normStore(label);
      if (!k || !ctx.stores.has(k)) reasons.push(`cửa hàng “${label}” không có trong botHub`);
      else if (!stores.includes(k)) stores.push(k);
    }

    if (reasons.length || !from || !to) {
      errors.push({ table: PROMO_TABLE, row: r.row, label: name || '(chưa có tên)', reasons });
      continue;
    }
    ok.push({ name, pitch, offer, variantIds, dateFrom: from, dateTo: to, channels, stores, enabled: cellBool(r.cells[c.enabled]) });
  }
  return { ok, errors };
}
