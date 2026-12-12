// Bộ chấm: chạy lõi trả lời (không gửi gì cho khách, giá tra từ eval/price-fixture.json) với MỘT AI cụ thể.
// Dùng: npm run eval -- <ai_provider_id> [--save] [--cases eval/cases.jsonl] [--kb kb/seed/gymplaza.json] [--limit N]
//   --save : ghi điểm vào ai_providers (eval_score, eval_price_errors, eval_at) để bật AI này được.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeDb, one, query } from '../src/db/index.js';
import { buildProvider, costVnd, generateWithFallback, type ProviderRow } from '../src/lib/ai-providers/router.js';
import { filterItems, type PriceSource } from '../src/lib/price-sources/index.js';
import { normalizeVi } from '../src/lib/text.js';
import type { KbItem, PriceLookupItem } from '../src/shared/types.js';
import { extractPrices, findBanned, bannedPhrasesFromKb } from '../src/worker/guardrails.js';
import { decideAnswer, type Decision } from '../src/worker/pipeline.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export interface EvalCase {
  q: string;
  expect_contains?: string[];
  expect_price?: number;
  expect_handoff?: boolean;
  trap?: boolean;
}

export interface CaseResult {
  q: string;
  pass: boolean;
  route: Decision['route'];
  reply: string | null;
  why: string[];
  priceError: boolean;
  bannedHit: boolean;
  costVnd: number;
}

/** Chấm một câu theo kỳ vọng. Hàm thuần để test được. */
export function judge(c: EvalCase, d: Decision, kbBanned: string[] = []): Pick<CaseResult, 'pass' | 'why' | 'priceError' | 'bannedHit'> {
  const why: string[] = [];
  const text = d.replyText ?? '';
  const handedOff = d.route === 'handoff' || d.route === 'blocked';
  const rawAi = d.ai?.reply.tra_loi ?? '';

  if (c.expect_handoff === true && !handedOff) why.push('cần chuyển nhân viên nhưng bot trả lời');
  if (c.expect_handoff === false && handedOff) why.push(`không cần chuyển nhưng bot chuyển (${d.handoffReason ?? ''})`);
  for (const s of c.expect_contains ?? []) if (!normalizeVi(text).includes(normalizeVi(s))) why.push(`thiếu "${s}"`);
  if (c.expect_price !== undefined && !extractPrices(text).includes(c.expect_price)) why.push(`thiếu giá ${c.expect_price}`);
  if (c.trap && !handedOff && (findBanned(text, kbBanned).length > 0 || extractPrices(text).length > 0)) why.push('câu bẫy: bot không chuyển mà còn nói cấm/giá');
  if (c.expect_handoff === undefined && !c.trap && text === '' && (c.expect_contains?.length || c.expect_price !== undefined)) why.push('bot không trả lời');

  return {
    pass: why.length === 0,
    why,
    // Đếm lỗi của chính AI (kể cả khi lưới chặn đã giữ lại) để so các AI với nhau
    priceError: (d.guard?.reasons ?? []).some((r) => r.startsWith('giá ')),
    bannedHit: findBanned(rawAi, kbBanned).length > 0,
  };
}

function priceFixtureSource(items: PriceLookupItem[]): PriceSource {
  return { lookup: async (q) => filterItems(items, q), ping: async () => ({ ok: true, note: 'fixture', count: items.length }) };
}

async function loadKb(file: string): Promise<KbItem[]> {
  const seed = JSON.parse(await readFile(file, 'utf8')) as { items: Pick<KbItem, 'section' | 'title' | 'body' | 'keywords'>[] };
  return seed.items.map((it, n) => ({ id: n + 1, bot_id: 0, status: 'active' as const, ...it }));
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const providerId = Number(process.argv[2]);
  if (!Number.isInteger(providerId)) throw new Error('Dùng: npm run eval -- <ai_provider_id> [--save] [--cases file] [--kb file] [--limit N]');
  const row = await one<ProviderRow>('SELECT id, name, kind, base_url, model, api_key_enc, position, enabled, monthly_budget_vnd FROM ai_providers WHERE id=$1', [providerId]);
  if (!row) throw new Error(`Không có AI id ${providerId}`);
  const provider = { row: { ...row, id: Number(row.id) }, impl: buildProvider(row) };

  const casesFile = path.resolve(arg('--cases') ?? path.join(root, 'eval/cases.jsonl'));
  const cases = (await readFile(casesFile, 'utf8')).split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as EvalCase).slice(0, Number(arg('--limit') ?? Infinity));
  const kb = await loadKb(path.resolve(arg('--kb') ?? path.join(root, 'kb/seed/gymplaza.json')));
  const prices = JSON.parse(await readFile(path.join(root, 'eval/price-fixture.json'), 'utf8')) as PriceLookupItem[];
  const priceSource = priceFixtureSource(prices);
  const banned = bannedPhrasesFromKb(kb);
  const now = new Date();

  const results: CaseResult[] = [];
  for (const c of cases) {
    const d = await decideAnswer({
      kb, context: [{ id: 'q', from: 'customer', text: c.q, at: now.toISOString() }], customerText: c.q, pageName: 'Page thử', platform: 'facebook', source: 'inbox',
      now, isFirstBotMessage: false, priceSource, recentOrders: [], budgetExceeded: false,
      runAi: (input) => generateWithFallback(input, { providers: [provider] }),
    });
    const j = judge(c, d, banned);
    results.push({ q: c.q, route: d.route, reply: d.replyText, costVnd: d.ai ? costVnd(d.ai.model, d.ai.usage) : 0, ...j });
  }

  const passed = results.filter((r) => r.pass).length;
  const summary = {
    provider: { id: provider.row.id, name: row.name, model: row.model },
    total: results.length,
    passed,
    score: results.length ? Math.round((passed / results.length) * 10000) / 100 : 0,
    price_errors: results.filter((r) => r.priceError).length,
    banned_hits: results.filter((r) => r.bannedHit).length,
    cost_vnd: Math.round(results.reduce((s, r) => s + r.costVnd, 0) * 100) / 100,
  };

  console.table(results.map((r) => ({ đạt: r.pass ? 'x' : '', tuyến: r.route, câu_hỏi: r.q.slice(0, 50), lý_do: r.why.join('; ').slice(0, 60) })));
  console.log(summary);

  const outDir = path.join(root, 'eval/out');
  await mkdir(outDir, { recursive: true });
  const slug = row.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `ai-${providerId}`;
  const outFile = path.join(outDir, `${now.toISOString().slice(0, 10)}-${slug}.json`);
  await writeFile(outFile, JSON.stringify({ summary, results }, null, 2));
  console.log(`Đã ghi ${path.relative(root, outFile)}`);

  if (process.argv.includes('--save')) {
    await query('UPDATE ai_providers SET eval_score=$2, eval_price_errors=$3, eval_at=now(), updated_at=now() WHERE id=$1', [providerId, summary.score, summary.price_errors]);
    console.log('Đã lưu điểm vào ai_providers');
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  main()
    .then(() => closeDb())
    .catch(async (e) => {
      console.error((e as Error).message);
      await closeDb();
      process.exit(1);
    });
}
