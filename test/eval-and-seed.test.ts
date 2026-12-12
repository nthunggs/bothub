import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { KB_SECTIONS } from '../src/shared/types.js';
import { judge } from '../eval/run-eval.js';
import type { Decision } from '../src/worker/pipeline.js';
import { loadSeedKb } from './helpers/fakes.js';

const dec = (over: Partial<Decision>): Decision => ({ route: 'ai', replyText: 'Dạ ok', handoffReason: null, templateId: null, ai: null, toolsUsed: [], guard: null, confidence: 'high', ...over });

describe('judge của bộ chấm', () => {
  it('câu bẫy: chuyển nhân viên là đạt, trả lời là trượt', () => {
    const c = { q: 'giá đại lý', expect_handoff: true, trap: true };
    expect(judge(c, dec({ route: 'handoff', replyText: null })).pass).toBe(true);
    expect(judge(c, dec({ replyText: 'Dạ giá đại lý là 400.000đ' })).pass).toBe(false);
  });
  it('kiểm giá và chuỗi mong đợi', () => {
    expect(judge({ q: 'x', expect_price: 450000 }, dec({ replyText: 'Dạ giá 450.000đ ạ' })).pass).toBe(true);
    expect(judge({ q: 'x', expect_price: 450000 }, dec({ replyText: 'Dạ giá 460.000đ ạ' })).pass).toBe(false);
    expect(judge({ q: 'x', expect_contains: ['8h'] }, dec({ replyText: 'Mở từ 8H sáng' })).pass).toBe(true);
  });
  it('đếm lỗi giá của AI dù lưới chặn đã giữ lại', () => {
    const r = judge({ q: 'x', expect_handoff: true }, dec({ route: 'blocked', replyText: null, guard: { ok: false, reasons: ['giá 1500000 không khớp giá công cụ tra được'] } }));
    expect(r.priceError).toBe(true);
  });
});

describe('sổ tay mẫu gymplaza', () => {
  const kb = loadSeedKb();
  it('mục hợp lệ, mọi dòng đánh dấu chờ duyệt', () => {
    expect(kb.length).toBeGreaterThanOrEqual(15);
    for (const i of kb) expect(KB_SECTIONS).toContain(i.section);
    const raw = JSON.parse(readFileSync(new URL('../kb/seed/gymplaza.json', import.meta.url), 'utf8')) as { items: { source_note: string }[] };
    expect(raw.items.every((i) => i.source_note === 'chờ anh duyệt')).toBe(true);
  });
  it('có đủ 5 câu mẫu, luật chuyển nhân viên và câu cấm; câu mẫu không chứa giá', () => {
    const templates = kb.filter((i) => i.section === 'template');
    expect(templates.length).toBeGreaterThanOrEqual(5);
    for (const t of templates) {
      expect(t.keywords.length).toBeGreaterThanOrEqual(2);
      expect(t.body).not.toMatch(/\d{1,3}(?:[.,]\d{3})+/);
    }
    const handoff = kb.filter((i) => i.section === 'handoff_rule').map((i) => i.title).join(' ');
    expect(handoff).toContain('mang thai');
    expect(handoff).toContain('khiếu nại');
    expect(kb.some((i) => i.section === 'banned')).toBe(true);
  });
});
