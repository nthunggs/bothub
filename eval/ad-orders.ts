// Đơn chat Sapo theo quảng cáo nhắn tin (duyệt 04/12/2026): hội thoại có ad_id trong botHub → mã khách theo Page
// (PSID) → đơn Sapo mang thẻ page_id_<page> và channel_user_id_<PSID>. Tính hai cách: quảng cáo khách bấm ĐẦU TIÊN và GẦN NHẤT.
// Chỉ đọc DB botHub và API Sapo; chỉ in số tổng theo ad_id, không in tên, số điện thoại, mã khách.
// Dùng (trong container bot-cs-server): npx tsx eval/ad-orders.ts --from 2026-12-03 --to 2026-12-16 [--page 8] [--bot "Bot Gymplaza"]
//   --from/--to: ngày giờ Việt Nam, tính trọn ngày; đơn và hội thoại đều lọc trong khoảng này.
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { closeDb, one, query } from '../src/db/index.js';
import { decrypt } from '../src/lib/crypto.js';
import { normalizeSapoStore } from '../src/lib/price-sources/sapo-source.js';
import { psidOfTags } from '../src/lib/sapo/order-tags.js';

const arg = (k: string): string | undefined => {
  const i = process.argv.indexOf(k);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

/** Ngày Việt Nam (YYYY-MM-DD) → mốc UTC đầu ngày */
export const vnDayStartUtc = (d: string): Date => new Date(Date.parse(`${d}T00:00:00+07:00`));

export interface OrderLite { id: string; created_on: string; cancelled_on: string | null; total_price: number; tags: string }
export interface Touch { psid: string; ad_id: string; at: string }

export { psidOfTags };

export interface AdRow { ad_id: string; conversations: number; orders: number; value: number; cancelled: number }

/** Gom đơn theo ad_id: mỗi khách gắn với một quảng cáo (pick chọn đầu tiên hoặc gần nhất); hội thoại đếm theo khách bấm quảng cáo đó. */
export function attribute(touches: Touch[], orders: OrderLite[], pick: 'first' | 'last'): { rows: AdRow[]; matched: number } {
  const byPsid = new Map<string, Touch[]>();
  for (const t of touches) byPsid.set(t.psid, [...(byPsid.get(t.psid) ?? []), t]);
  const adOf = new Map<string, string>();
  for (const [p, ts] of byPsid) {
    const sorted = [...ts].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    adOf.set(p, (pick === 'first' ? sorted[0] : sorted[sorted.length - 1])!.ad_id);
  }
  const rows = new Map<string, AdRow>();
  const row = (id: string): AdRow => rows.get(id) ?? rows.set(id, { ad_id: id, conversations: 0, orders: 0, value: 0, cancelled: 0 }).get(id)!;
  for (const ad of adOf.values()) row(ad).conversations++;
  let matched = 0;
  for (const o of orders) {
    const p = psidOfTags(o.tags);
    const ad = p ? adOf.get(p) : undefined;
    if (!ad) continue;
    matched++;
    const r = row(ad);
    if (o.cancelled_on) r.cancelled++;
    else { r.orders++; r.value += o.total_price; }
  }
  return { rows: [...rows.values()].sort((a, b) => b.orders - a.orders || b.value - a.value || b.conversations - a.conversations), matched };
}

async function main(): Promise<void> {
  const from = arg('--from');
  const to = arg('--to');
  if (!from || !to) throw new Error('Cần --from YYYY-MM-DD --to YYYY-MM-DD (ngày Việt Nam)');
  const start = vnDayStartUtc(from);
  const end = new Date(vnDayStartUtc(to).getTime() + 86_400_000);
  const pageId = Number(arg('--page') ?? 8);
  const page = await one<{ external_id: string; name: string }>('SELECT external_id, name FROM pages WHERE id=$1', [pageId]);
  if (!page) throw new Error('Không có gian này');

  // Mọi lần bấm quảng cáo trong khoảng (bảng conversation_ad_touches, có từ migration 032; trước đó điền ngược từ tin đầu và nguồn gần nhất)
  const touches = await query<Touch>(
    `SELECT c.customer_external_id psid, t.ad_id, t.at::text at FROM conversation_ad_touches t JOIN conversations c ON c.id=t.conversation_id
     WHERE c.page_id=$1 AND c.customer_external_id IS NOT NULL AND t.kind='ad' AND t.at >= $2 AND t.at < $3`,
    [pageId, start, end],
  );

  const bot = await one<{ price_config_enc: string }>("SELECT price_config_enc FROM bots WHERE name=$1", [arg('--bot') ?? 'Bot Gymplaza']);
  if (!bot?.price_config_enc) throw new Error('Bot chưa có cấu hình Sapo');
  const cfg = JSON.parse(decrypt(bot.price_config_enc)) as Record<string, string>;
  const store = normalizeSapoStore(cfg.store);
  const auth = 'Basic ' + Buffer.from(`${cfg.apiKey}:${cfg.apiPassword}`).toString('base64');
  const seen = new Set<string>();
  const orders: OrderLite[] = [];
  for (const status of ['open', 'closed', 'cancelled']) {
    for (let p = 1; p <= 40; p++) {
      const u = new URL(`https://${store}.mysapo.net/admin/orders.json`);
      const params = { status, limit: '250', page: String(p), created_on_min: start.toISOString(), created_on_max: end.toISOString() };
      for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
      const res = await fetch(u, { headers: { Authorization: auth } });
      if (!res.ok) throw new Error(`Sapo trả HTTP ${res.status}`);
      const list = ((await res.json()) as { orders?: Record<string, unknown>[] }).orders ?? [];
      for (const o of list) {
        const id = String(o.id);
        const t = Date.parse(String(o.created_on));
        const tags = String(o.tags ?? '');
        // Sapo có lúc bỏ qua bộ lọc ngày ở trang sau: lọc lại, bỏ trùng, chỉ giữ đơn chat của đúng page
        if (seen.has(id) || !(t >= start.getTime() && t < end.getTime()) || !tags.includes(`page_id_${page.external_id}`)) continue;
        seen.add(id);
        orders.push({ id, created_on: String(o.created_on), cancelled_on: (o.cancelled_on as string | null) ?? null, total_price: Number(o.total_price ?? 0), tags });
      }
      if (list.length < 250) break;
    }
  }

  const first = attribute(touches, orders, 'first');
  const last = attribute(touches, orders, 'last');
  const lastBy = new Map(last.rows.map((r) => [r.ad_id, r]));
  const fmt = (n: number) => n.toLocaleString('vi-VN');
  console.log(`## ${page.name}: ${from} → ${to} (giờ VN)`);
  console.log(`- Đơn chat Sapo của page: ${orders.length} (huỷ ${orders.filter((o) => o.cancelled_on).length})`);
  console.log(`- Khách bấm quảng cáo trong khoảng: ${new Set(touches.map((t) => t.psid)).size}, ${new Set(touches.map((t) => t.ad_id)).size} ad_id, ${touches.length} lần bấm`);
  console.log(`- Đơn khớp với khách bấm quảng cáo: ${first.matched}; còn ${orders.length - first.matched} đơn chat không khớp\n`);
  console.log('| ad_id | Khách (đầu tiên) | Đơn chưa huỷ (đầu tiên) | Giá trị (đầu tiên) | Đơn huỷ (đầu tiên) | Khách (gần nhất) | Đơn chưa huỷ (gần nhất) | Giá trị (gần nhất) |');
  console.log('|---|---|---|---|---|---|---|---|');
  const ids = [...new Set([...first.rows.map((r) => r.ad_id), ...last.rows.map((r) => r.ad_id)])];
  for (const id of ids) {
    const f = first.rows.find((r) => r.ad_id === id) ?? { conversations: 0, orders: 0, value: 0, cancelled: 0 };
    const l = lastBy.get(id) ?? { conversations: 0, orders: 0, value: 0 };
    console.log(`| ${id} | ${f.conversations} | ${f.orders} | ${fmt(f.value)} | ${f.cancelled} | ${l.conversations} | ${l.orders} | ${fmt(l.value)} |`);
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  main()
    .catch((e) => {
      console.error((e as Error).message);
      process.exitCode = 1;
    })
    .finally(() => void closeDb());
}
