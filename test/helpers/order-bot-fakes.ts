// Bản giả cho bot tư vấn và tạo đơn: kho trong bộ nhớ (thay Postgres), danh mục giả. Không import vitest.
import type { Catalog, CatalogItem } from '../../src/inbox/order-bot/catalog.js';
import { lineTotal, type CartLine, type CatalogSource, type DraftCustomer, type OrderBotStore, type SaveDraftResult, type SeenItem } from '../../src/inbox/order-bot/store.js';

export class MemStore implements OrderBotStore {
  seen = new Map<string, SeenItem>();
  carts = new Map<number, CartLine[]>();
  drafts: { id: number; convId: number; customer: DraftCustomer; lines: CartLine[] }[] = [];
  /** Mã đơn Sapo của các đơn bot lập trong hội thoại, đã duyệt (mới nhất trước) */
  ownOrders: string[] = [];
  lookupFailures = 0;
  approving = false;
  staffEdited = false;
  async rememberSeen(convId: number, items: SeenItem[]) {
    for (const i of items) this.seen.set(`${convId}|${i.source}|${i.item_id}`, i);
  }
  async getSeen(convId: number, source: CatalogSource, id: string) {
    return this.seen.get(`${convId}|${source}|${id}`) ?? null;
  }
  async cart(convId: number) {
    return [...(this.carts.get(convId) ?? [])];
  }
  async setCartLine(convId: number, l: CartLine) {
    const c = (this.carts.get(convId) ?? []).filter((x) => x.variant_id !== l.variant_id);
    const old = (this.carts.get(convId) ?? []).findIndex((x) => x.variant_id === l.variant_id);
    if (old >= 0) c.splice(old, 0, l);
    else c.push(l);
    this.carts.set(convId, c);
  }
  async removeCartLine(convId: number, id: string) {
    const c = this.carts.get(convId) ?? [];
    this.carts.set(convId, c.filter((x) => x.variant_id !== id));
    return c.some((x) => x.variant_id === id);
  }
  async approvedSapoOrderIds(_convId: number, limit: number) {
    return this.ownOrders.slice(0, limit);
  }
  async lookupFailuresLastHour() {
    return this.lookupFailures;
  }
  async recordLookupFailure() {
    this.lookupFailures++;
  }
  async saveDraftFromCart(convId: number, _pageId: number, customer: DraftCustomer): Promise<SaveDraftResult> {
    const lines = await this.cart(convId);
    if (!lines.length) return { ok: false, reason: 'empty_cart' };
    const open = this.drafts.find((d) => d.convId === convId);
    if (this.approving) return { ok: false, reason: 'approving', id: open?.id };
    if (open && this.staffEdited) return { ok: false, reason: 'staff_edited', id: open.id };
    if (open) Object.assign(open, { customer, lines });
    else this.drafts.push({ id: this.drafts.length + 1, convId, customer, lines });
    return { ok: true, id: open?.id ?? this.drafts.length, created: !open, total_vnd: lineTotal(lines), lines };
  }
}

export const ITEMS: CatalogItem[] = [
  { id: '9001', product_id: '501', title: 'Whey Gold Standard 5lbs - Vani', sku: 'GS-5-VAN', price_vnd: 1650000, price_max_vnd: null, stock: 12 },
  { id: '9002', product_id: '501', title: 'Whey Gold Standard 5lbs - Chocolate', sku: 'GS-5-CHO', price_vnd: 1650000, price_max_vnd: null, stock: 3 },
  { id: '9003', product_id: '502', title: 'Creatine Monohydrate 300g', sku: 'CR-300', price_vnd: 450000, price_max_vnd: null, stock: 20 },
];
export const fakeCatalog = (over: Partial<Catalog> = {}): Catalog => ({
  source: 'sapo', canOrder: true, canSendCard: false,
  search: async (q) => ITEMS.filter((i) => q.split(/\s+/).every((t) => i.title.toLowerCase().includes(t.toLowerCase()))),
  detail: async (id) => ITEMS.find((i) => i.id === id) ?? null,
  ...over,
});
