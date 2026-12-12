import { describe, expect, it } from 'vitest';
import { buildForwardCard, clipForCard, escapeLarkMarkdown, forwardSummary, type ForwardCardInput } from '../src/inbox/lark-forward/card.js';

const base: ForwardCardInput = {
  pageName: 'Gian thử', customerName: 'John', waId: '84901234567', parts: { caption: 'How much is the black one?', label: '' },
  translation: { lang: 'en', vietnamese: 'Cái màu đen giá bao nhiêu?' }, translateFailed: false,
};
type Col = { background_style: string; elements: { content: string }[] };
const panels = (card: Record<string, unknown>): { bg: string; title: string; body: string }[] =>
  ((card.body as { elements: { tag: string; columns?: Col[] }[] }).elements)
    .filter((e) => e.tag === 'column_set')
    .map((e) => ({ bg: e.columns![0]!.background_style, title: e.columns![0]!.elements[0]!.content, body: e.columns![0]!.elements[1]!.content }));

describe('thẻ Lark cho tin khách WhatsApp', () => {
  it('cấu trúc: header xanh, tên khách, phụ đề số · WhatsApp · gian, nhãn ngôn ngữ, hai ô nền, dòng hướng dẫn', () => {
    const c = buildForwardCard(base) as Record<string, any>;
    expect(c.schema).toBe('2.0');
    expect(c.header.template).toBe('green');
    expect(c.header.title.content).toBe('John');
    expect(c.header.subtitle.content).toBe('+84901234567 · WhatsApp · Gian thử');
    expect(c.header.icon).toEqual({ tag: 'standard_icon', token: 'chat_outlined' });
    expect(c.header.text_tag_list[0].text.content).toBe('Tiếng Anh');
    expect(panels(c)).toEqual([
      { bg: 'grey-50', title: '**Tin gốc**', body: 'How much is the black one?' },
      { bg: 'green-50', title: '**Bản dịch**', body: 'Cái màu đen giá bao nhiêu?' },
    ]);
    const els = c.body.elements;
    expect(els[els.length - 2]).toMatchObject({ tag: 'hr' });
    expect(els[els.length - 1]).toMatchObject({ tag: 'markdown', text_size: 'notation', icon: { token: 'info_outlined', color: 'grey' } });
    expect(els[els.length - 1].content).toContain('Trả lời (reply) tin này bằng tiếng Việt, máy dịch sang tiếng Anh và gửi cho John.');
    // Không dùng corner_radius (Lark báo lỗi 200621)
    expect(JSON.stringify(c)).not.toContain('corner_radius');
  });

  it('summary đọc được ngay trên thông báo: tên và đầu bản dịch', () => {
    const c = buildForwardCard(base) as Record<string, any>;
    expect(c.config.summary.content).toBe('WhatsApp · John: Cái màu đen giá bao nhiêu?');
    const long = forwardSummary({ ...base, translation: { lang: 'en', vietnamese: 'x'.repeat(100) } });
    expect(long).toBe(`WhatsApp · John: ${'x'.repeat(60)}…`);
    expect(forwardSummary({ ...base, translation: null, parts: { caption: 'Hello\nthere', label: '' } })).toBe('WhatsApp · John: Hello there');
  });

  it('tin tiếng Việt: nhãn "Tiếng Việt", chỉ còn ô Tin gốc', () => {
    const c = buildForwardCard({ ...base, parts: { caption: 'Còn hàng không', label: '' }, translation: { lang: 'vi', vietnamese: null } }) as Record<string, any>;
    expect(c.header.text_tag_list[0].text.content).toBe('Tiếng Việt');
    expect(panels(c).map((p) => p.title)).toEqual(['**Tin gốc**']);
  });

  it('dòng cuối thẻ: khách viết tiếng Anh thì máy dịch; tiếng khác hoặc chưa biết thì gửi nguyên văn', () => {
    const last = (i: Partial<ForwardCardInput>): string => {
      const els = (buildForwardCard({ ...base, ...i }) as Record<string, any>).body.elements;
      return els[els.length - 1].content as string;
    };
    expect(last({})).toContain('máy dịch sang tiếng Anh');
    for (const t of [{ lang: 'zh', vietnamese: null }, { lang: 'vi', vietnamese: null }, null]) {
      const c = last({ translation: t });
      expect(c).toContain('gửi nguyên văn cho John (chỉ dịch khi khách viết tiếng Anh)');
      expect(c).not.toContain('máy dịch');
    }
  });

  it('dịch hỏng: ô Bản dịch thay bằng dòng báo, không có nhãn ngôn ngữ', () => {
    const c = buildForwardCard({ ...base, translation: null, translateFailed: true }) as Record<string, any>;
    expect(c.header.text_tag_list).toBeUndefined();
    const p = panels(c);
    expect(p[1]!.body).toContain('Chưa dịch được tin này, xem tin gốc ở trên.');
  });

  it('tin ảnh: nhãn [ảnh] trong ô Tin gốc, không tên thì ghi "Khách chưa có tên"', () => {
    const c = buildForwardCard({ ...base, customerName: null, waId: null, parts: { caption: '', label: '[ảnh]' }, translation: null }) as Record<string, any>;
    expect(c.header.title.content).toBe('Khách chưa có tên');
    expect(c.header.subtitle.content).toBe('WhatsApp · Gian thử');
    expect(panels(c)).toHaveLength(1);
    expect(panels(c)[0]!.body).toBe('&#91;ảnh&#93;');
    expect(c.config.summary.content).toBe('WhatsApp · Khách chưa có tên: [ảnh]');
  });

  it('thoát ký tự markdown để khách không chèn định dạng hay thẻ font', () => {
    const evil = "*đậm* _nghiêng_ ~gạch~ `mã` <font color='red'>đỏ</font> [link](http://x) a&b";
    const out = escapeLarkMarkdown(evil);
    expect(out).not.toMatch(/[*_~`<>[\]()]/);
    expect(out).toContain('&#38;');
    const c = buildForwardCard({ ...base, parts: { caption: evil, label: '' }, customerName: '<b>*X*</b>' }) as Record<string, any>;
    expect(panels(c)[0]!.body).not.toContain('<font');
    expect(c.body.elements.at(-1).content).not.toContain('<b>');
  });

  it('tin quá dài bị cắt và ghi rõ', () => {
    const out = clipForCard('a'.repeat(5000));
    expect(out.endsWith('… (xem đầy đủ trong botHub)')).toBe(true);
    expect([...out].length).toBeLessThan(1600);
    expect(clipForCard('ngắn')).toBe('ngắn');
  });
});
