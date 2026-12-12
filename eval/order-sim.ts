// Chạy thử hàng loạt bot tư vấn và tạo đơn, đúng đường của màn "Thử bot" (runOrderDry): đọc Sapo thật, không ghi DB, không ghi Sapo.
// Mỗi kịch bản là chuỗi câu khách nối tiếp; in từng lượt gọn để người chấm đọc, ghi đủ chi tiết ra eval/out/.
// Dùng: npx tsx eval/order-sim.ts [--bot "Bot Gymplaza"] [--file eval/order-scenarios.jsonl] [--only id1,id2] [--tag gia] [--out ten] [--with-pending]
//   --with-pending: nạp đề xuất sổ tay chưa duyệt vào sổ tay của lần thử (không ghi gì)
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeDb, one, query } from '../src/db/index.js';
import type { KbItem, KbSection } from '../src/shared/types.js';
import { pricedWithoutAsk } from '../src/inbox/order-bot/gates.js';
import { runOrderDry, type OrderDryResult } from '../src/server/try-order.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export interface Scenario {
  id: string;
  tags?: string[];
  /** Loại tin: tin nhắn (mặc định) hay bình luận */
  source?: 'inbox' | 'comment';
  /** Câu khách, lần lượt */
  turns: string[];
  /** Ghi chú cho người chấm: bot nên làm gì */
  expect?: string;
}

export interface TurnLog {
  turn: number;
  customer: string;
  reply: string;
  route: OrderDryResult['route'];
  actions: string[];
  check_notes: string[];
  steps: string[];
  latency_ms: number;
  cost_vnd: number;
  cart: OrderDryResult['summary']['cart'];
  draft: boolean;
  /** Bot nêu giá trong khi khách không hỏi giá ở 3 tin gần nhất và lượt này không đụng giỏ, đơn */
  price_unasked: boolean;
  error?: string;
}

const arg = (k: string): string | undefined => {
  const i = process.argv.indexOf(k);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

/** Một kịch bản: giữ lịch sử và trạng thái giữa các lượt như trình duyệt của màn Thử bot. */
/** Đề xuất sổ tay đang chờ duyệt của bot, dạng thay vào sổ tay khi thử (--with-pending) */
async function pendingKbOverride(botId: number): Promise<(kb: KbItem[]) => KbItem[]> {
  const rows = await query<{ id: string; section: KbSection; item_id: string | null; title: string; body: string }>(
    "SELECT id, section, item_id, title, body FROM kb_suggestions WHERE bot_id=$1 AND status='pending' ORDER BY id", [botId],
  );
  return (kb) => {
    const out = kb.map((k) => {
      const r = rows.find((x) => x.item_id !== null && Number(x.item_id) === k.id);
      return r ? { ...k, title: r.title, body: r.body } : k;
    });
    for (const r of rows.filter((x) => x.item_id === null)) {
      out.push({ id: 900_000 + Number(r.id), bot_id: botId, section: r.section, title: r.title, body: r.body, keywords: [], status: 'active' });
    }
    return out;
  };
}

export async function runScenario(s: Scenario, botId: number, run: typeof runOrderDry = runOrderDry): Promise<TurnLog[]> {
  const history: { from: 'customer' | 'bot'; text: string }[] = [];
  let state: string | null = null;
  const out: TurnLog[] = [];
  for (const [i, text] of s.turns.entries()) {
    const t0 = Date.now();
    try {
      const r = await run({ userId: 0, botId, text, history, state, source: s.source });
      state = r.state;
      const customerTexts = [...history.filter((h) => h.from === 'customer').map((h) => h.text), text];
      const touched = r.tools.some((t) => /gio|don_nhap/.test((t as { name: string }).name));
      out.push({
        turn: i + 1, customer: text, reply: r.draft, route: r.route, actions: r.actions, check_notes: r.check_notes, steps: r.steps,
        latency_ms: r.latencyMs, cost_vnd: r.costVnd, cart: r.summary.cart, draft: r.summary.draft !== null,
        price_unasked: pricedWithoutAsk(r.draft, customerTexts, touched),
      });
      history.push({ from: 'customer', text });
      // Bot chuyển nhân viên thì không có câu trả lời: giữ lịch sử như màn thử (chỉ câu khách)
      if (r.draft) history.push({ from: 'bot', text: r.draft });
    } catch (e) {
      out.push({ turn: i + 1, customer: text, reply: '', route: 'handoff', actions: [], check_notes: [], steps: [], latency_ms: Date.now() - t0, cost_vnd: 0, cart: [], draft: false, price_unasked: false, error: (e as Error).message.slice(0, 200) });
      history.push({ from: 'customer', text });
    }
  }
  return out;
}

async function main(): Promise<void> {
  const botName = arg('--bot') ?? 'Bot Gymplaza';
  const bot = await one<{ id: string }>('SELECT id FROM bots WHERE name=$1', [botName]);
  if (!bot) throw new Error(`Không có bot "${botName}"`);
  const file = path.resolve(arg('--file') ?? path.join(root, 'eval/order-scenarios.jsonl'));
  const only = arg('--only')?.split(',');
  const tag = arg('--tag');
  const all = (await readFile(file, 'utf8')).split('\n').filter((l) => l.trim() && !l.trim().startsWith('//')).map((l) => JSON.parse(l) as Scenario);
  const list = all.filter((s) => (!only || only.includes(s.id)) && (!tag || s.tags?.includes(tag)));

  const deps = process.argv.includes('--with-pending') ? { kbOverride: await pendingKbOverride(Number(bot.id)) } : {};
  const run: typeof runOrderDry = (input) => runOrderDry(input, deps);
  const results: { id: string; expect?: string; turns: TurnLog[] }[] = [];
  let turns = 0;
  let cost = 0;
  let unasked = 0;
  for (const s of list) {
    const logs = await runScenario(s, Number(bot.id), run);
    results.push({ id: s.id, expect: s.expect, turns: logs });
    console.log(`\n### ${s.id}${s.source === 'comment' ? ' [bình luận]' : ''}${s.expect ? `  (mong: ${s.expect})` : ''}`);
    for (const l of logs) {
      turns++;
      cost += l.cost_vnd;
      if (l.price_unasked) unasked++;
      console.log(`K${l.turn}: ${l.customer}`);
      console.log(`B${l.turn} [${l.route}${l.error ? ' LỖI ' + l.error : ''}] ${l.reply.replace(/\s+/g, ' ') || '(không trả lời)'}`);
      const extra = [...(l.price_unasked ? ['NÊU GIÁ KHI KHÁCH KHÔNG HỎI'] : []), ...l.actions, ...l.check_notes.map((c) => `KIỂM: ${c}`), ...l.steps.filter((x) => x.startsWith('Chuyển') || x.startsWith('Bị chặn'))];
      if (extra.length) console.log(`   · ${extra.join(' · ')}`);
    }
  }
  const outDir = path.join(root, 'eval/out');
  await mkdir(outDir, { recursive: true });
  const name = arg('--out') ?? `order-sim-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}`;
  await writeFile(path.join(outDir, `${name}.json`), JSON.stringify(results, null, 1));
  console.log(`\n== ${list.length} kịch bản, ${turns} lượt, ${Math.round(cost)} đ (ước tính), ${unasked} lượt nêu giá khi khách không hỏi, ghi eval/out/${name}.json`);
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
