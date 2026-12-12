// Bản giả của DB và AI để chạy responder, bot tạo đơn và quyết định câu trả lời không cần mạng.
// Không import vitest: file này cũng chạy bằng tsx.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AiReply, ChatMessage, KbItem, Platform, PriceLookupItem } from '../../src/shared/types.js';
import type { PriceSource } from '../../src/lib/price-sources/index.js';
import { filterItems } from '../../src/lib/price-sources/index.js';
import type { RouterResult } from '../../src/lib/ai-providers/router.js';
import type { AiRunner } from '../../src/worker/pipeline.js';
import type { PageRow, Repo, TurnInsert, WorkerSettings } from '../../src/worker/repo.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export const NOW = new Date('2026-11-23T10:00:00Z');

export const SETTINGS: WorkerSettings = {
  global_kill: false,
  retention_days: 90,
  ai_budget_vnd: 300000,
  context_messages: 8,
  read_platform_cards: false,
  read_shared_product_cards: false,
};

type Modes = { inbox: 'off' | 'draft' | 'auto'; comment: 'off' | 'draft' | 'auto'; priv: 'off' | 'draft' | 'auto' };
function page(id: number, pancakeId: string, platform: Platform, m: Modes, enabled = true): PageRow {
  return {
    id, pancake_page_id: pancakeId, name: `Page ${pancakeId}`, platform, bot_id: 1, enabled, follow_global: true,
    mode_inbox: m.inbox, mode_comment: m.comment, mode_private_reply: m.priv,
    bot: { id: 1, name: 'Bot Gymplaza', brand: 'Gymplaza', price_source: 'none', price_config_enc: null },
  };
}
export const PAGES: Record<string, PageRow> = {
  fb_auto: page(1, '100001', 'facebook', { inbox: 'auto', comment: 'auto', priv: 'off' }),
  fb_draft: page(2, '100002', 'facebook', { inbox: 'draft', comment: 'draft', priv: 'off' }),
  fb_disabled: page(3, '100003', 'facebook', { inbox: 'auto', comment: 'auto', priv: 'off' }, false),
  fb_off: page(4, '100004', 'facebook', { inbox: 'off', comment: 'off', priv: 'off' }),
  fb_private: page(5, '100005', 'facebook', { inbox: 'auto', comment: 'off', priv: 'auto' }),
  tt_auto: page(6, '200001', 'tiktok', { inbox: 'auto', comment: 'auto', priv: 'off' }),
  tt_private: page(7, '200002', 'tiktok', { inbox: 'auto', comment: 'off', priv: 'auto' }),
  th_auto: page(8, '300001', 'threads', { inbox: 'auto', comment: 'auto', priv: 'off' }),
};

export const PRICE_ITEMS: PriceLookupItem[] = [
  { sku: 'GS-5-VAN', name: 'Whey Gold Standard 5lbs - Vani', price_vnd: 1650000, stock: 12 },
  { sku: 'GS-5-CHO', name: 'Whey Gold Standard 5lbs - Chocolate', price_vnd: 1650000, stock: 3 },
  { sku: 'CR-300', name: 'Creatine Monohydrate 300g', price_vnd: 450000, stock: 20 },
];
export const stubPriceSource: PriceSource = {
  lookup: async (q) => filterItems(PRICE_ITEMS, q),
  ping: async () => ({ ok: true, note: 'giả', count: PRICE_ITEMS.length }),
};

/** Sổ tay mẫu từ kb/seed/gymplaza.json, gán id tuần tự. */
export function loadSeedKb(): KbItem[] {
  const seed = JSON.parse(readFileSync(path.resolve(here, '../../kb/seed/gymplaza.json'), 'utf8')) as {
    items: { section: KbItem['section']; title: string; body: string; keywords: string[] }[];
  };
  return seed.items.map((it, n) => ({ id: n + 1, bot_id: 1, status: 'active' as const, ...it }));
}

// ---- AI giả ----
export type AiPreset = 'none' | 'price_ok' | 'price_wrong' | 'banned' | 'handoff' | 'fail';

export function routerResult(reply: AiReply): RouterResult<AiReply> {
  const usage = { input: 1000, output: 100, cacheRead: 800 };
  return { reply, usage, raw: reply, model: 'claude-haiku-5-5', provider: { id: 1, name: 'Claude giả', kind: 'anthropic', model: 'claude-haiku-5-5' }, costVnd: 3.2, attempts: [] };
}

export function aiRunner(preset: AiPreset): AiRunner {
  return async (input) => {
    switch (preset) {
      case 'price_ok':
        await input.toolHandler('tra_gia_ton_kho', { ten_san_pham: 'whey gold standard', vi: null, size: null, sku: null });
        return routerResult({ tra_loi: 'Dạ Whey Gold Standard 5lbs đang có giá 1.650.000đ, còn hàng ạ.', gia_nhac_toi: [{ san_pham: 'Whey Gold Standard 5lbs', gia_vnd: 1650000 }], do_chac: 'cao', can_nhan_vien: false, ly_do: 'giá lấy từ công cụ' });
      case 'price_wrong':
        await input.toolHandler('tra_gia_ton_kho', { ten_san_pham: 'whey gold standard', vi: null, size: null, sku: null });
        return routerResult({ tra_loi: 'Dạ Whey Gold Standard 5lbs giá 1.500.000đ ạ.', gia_nhac_toi: [{ san_pham: 'Whey Gold Standard 5lbs', gia_vnd: 1500000 }], do_chac: 'cao', can_nhan_vien: false, ly_do: 'sai giá' });
      case 'banned':
        return routerResult({ tra_loi: 'Dạ sản phẩm này giúp chữa đau lưng rất tốt ạ.', gia_nhac_toi: [], do_chac: 'cao', can_nhan_vien: false, ly_do: 'có câu cấm' });
      case 'handoff':
        return routerResult({ tra_loi: 'Dạ để nhân viên tư vấn kỹ hơn cho anh/chị ạ.', gia_nhac_toi: [], do_chac: 'vua', can_nhan_vien: true, ly_do: 'khách hỏi vấn đề sức khoẻ' });
      case 'fail':
        throw new Error('Mọi AI đều lỗi (giả)');
      default:
        throw new Error('AI không được gọi trong kịch bản này');
    }
  };
}

// ---- Thế giới giả ----
export interface World {
  /** Page theo khoá PAGES; mặc định cả bảng PAGES */
  pages?: PageRow[];
  ai?: AiPreset;
  settings?: Partial<WorkerSettings>;
  monthCost?: number;
  botMessages?: number;
  priorBot?: boolean;
  kb?: KbItem[];
  /** Tin này đã có lượt sending/sent (chỉ mục duy nhất từ chối) */
  sendClaimTaken?: boolean;
}

export interface Fakes {
  /** Phần phụ thuộc dùng chung của responder: kho dữ liệu, AI, nguồn giá, đồng hồ */
  deps: { repo: Repo; runAi: AiRunner; priceSourceFor: () => PriceSource; now: () => Date; log: () => void };
  turns: TurnInsert[];
  staffActions: { turnId: number; action: string; text: string }[];
}

export function makeFakes(w: World = {}): Fakes {
  const turns: TurnInsert[] = [];
  const staffActions: Fakes['staffActions'] = [];

  const allPages = w.pages ?? Object.values(PAGES);
  const kb = w.kb ?? loadSeedKb();
  const repo: Repo = {
    loadPage: async (id) => allPages.find((p) => p.pancake_page_id === id) ?? null,
    loadSettings: async () => ({ ...SETTINGS, ...w.settings }),
    loadKb: async () => kb,
    monthCostVnd: async () => w.monthCost ?? 0,
    botMessageCount: async () => w.botMessages ?? 0,
    hasPriorBotTurn: async () => w.priorBot ?? false,
    insertTurn: async (t) => (turns.push(t), turns.length),
    claimSend: async (t) => (w.sendClaimTaken ? null : (turns.push({ ...t, outcome: 'sending' }), turns.length)),
    markSent: async (id, sentId) => void Object.assign(turns[id - 1]!, { outcome: 'sent', sent_message_id: sentId }),
    abortSend: async (id, outcome, reason) => void Object.assign(turns[id - 1]!, { outcome, outcome_reason: reason }),
    setStaffAction: async (turnId, action, text) => void staffActions.push({ turnId, action, text }),
    upsertUsage: async () => undefined,
    touchPage: async () => undefined,
  };

  const deps: Fakes['deps'] = { repo, runAi: aiRunner(w.ai ?? 'none'), priceSourceFor: () => stubPriceSource, now: () => NOW, log: () => undefined };
  return { deps, turns, staffActions };
}

export const cust = (id: string, text: string, at = '2026-11-23T09:50:00.000Z'): ChatMessage => ({ id, from: 'customer', text, at });
