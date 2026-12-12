// Thẻ Lark (Card 2.0) cho tin khách chuyển về từ WhatsApp: tiêu đề tên khách, ô "Tin gốc" nền xám, ô "Bản dịch" nền xanh, dòng hướng dẫn trả lời.
// Nội dung khách gõ chỉ là dữ liệu: ký tự đặc biệt của markdown Lark được đổi sang thực thể HTML để khách không chèn định dạng hay thẻ <font>.
// Ô nền dùng column_set + background_style (không dùng corner_radius, Lark báo lỗi 200621).
import { TRANSLATED_LANG, type InboundTranslation } from '../../lib/translate/translate.js';

/** Ký tự đặc biệt của markdown Lark → thực thể HTML (xuống dòng giữ nguyên) */
export function escapeLarkMarkdown(s: string): string {
  return s.replace(/[&*~><[\]()#:_`\\]/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

const BODY_MAX = 1500;
const TRUNCATED = '… (xem đầy đủ trong botHub)';

/** Cắt theo ký tự người đọc thấy; tin dài thì ghi rõ đã cắt */
export function clipForCard(s: string, max = BODY_MAX): string {
  const chars = [...s];
  return chars.length > max ? `${chars.slice(0, max).join('').trimEnd()}${TRUNCATED}` : s;
}

const LANG_NAMES: Record<string, string> = {
  vi: 'Tiếng Việt', en: 'Tiếng Anh', zh: 'Tiếng Trung', ja: 'Tiếng Nhật', ko: 'Tiếng Hàn', th: 'Tiếng Thái', id: 'Tiếng Indonesia', ms: 'Tiếng Mã Lai',
  fr: 'Tiếng Pháp', de: 'Tiếng Đức', es: 'Tiếng Tây Ban Nha', pt: 'Tiếng Bồ Đào Nha', it: 'Tiếng Ý', ru: 'Tiếng Nga', ar: 'Tiếng Ả Rập', hi: 'Tiếng Hindi',
  tl: 'Tiếng Philippines', km: 'Tiếng Khmer', lo: 'Tiếng Lào', my: 'Tiếng Myanmar', tr: 'Tiếng Thổ Nhĩ Kỳ', nl: 'Tiếng Hà Lan',
};

/** Tên ngôn ngữ của tin gốc cho nhãn trên đầu thẻ; null = không biết (dịch hỏng, hoặc tin chỉ có ảnh) */
export function languageLabel(translation: InboundTranslation | null): string | null {
  if (!translation) return null;
  if (translation.lang === 'und' || !translation.lang) return null;
  return LANG_NAMES[translation.lang] ?? 'Ngôn ngữ khác';
}

export interface ForwardCardInput {
  pageName: string;
  customerName: string | null;
  waId: string | null;
  /** caption: chữ của khách; label: nhãn [ảnh], [file], [tin thoại] */
  parts: { caption: string; label: string };
  translation: InboundTranslation | null;
  translateFailed: boolean;
}

/** Dòng hiện trên thông báo điện thoại: "WhatsApp · tên: <đầu bản dịch hoặc tin gốc>" (tối đa 60 ký tự của phần tin) */
export function forwardSummary(i: ForwardCardInput): string {
  const who = i.customerName?.trim() || 'Khách chưa có tên';
  const raw = (i.translation?.vietnamese || i.parts.caption || i.parts.label || 'tin mới').replace(/\s+/g, ' ').trim();
  const chars = [...raw];
  return `WhatsApp · ${who}: ${chars.slice(0, 60).join('')}${chars.length > 60 ? '…' : ''}`;
}

const panel = (bg: string, title: string, body: string, last: boolean) => ({
  tag: 'column_set', flex_mode: 'none', margin: last ? '0px' : '0px 0px 12px 0px',
  columns: [{
    tag: 'column', width: 'weighted', weight: 1, background_style: bg, padding: '12px 12px 12px 12px', vertical_spacing: '4px',
    elements: [{ tag: 'markdown', content: `**${title}**` }, { tag: 'markdown', content: body }],
  }],
});

export function buildForwardCard(i: ForwardCardInput): Record<string, unknown> {
  const who = i.customerName?.trim() || 'Khách chưa có tên';
  const subtitle = [i.waId ? `+${i.waId}` : '', 'WhatsApp', i.pageName].filter(Boolean).join(' · ');
  const lang = languageLabel(i.translation);

  const original = [i.parts.label ? escapeLarkMarkdown(i.parts.label) : '', i.parts.caption ? escapeLarkMarkdown(clipForCard(i.parts.caption)) : ''].filter(Boolean).join('\n') || '(tin trống)';
  const rawVi = i.translation?.vietnamese ?? null;
  // Bản dịch trùng tin gốc (dữ liệu AI cũ): không hiện ô bản dịch
  const vi = rawVi && i.parts.caption && rawVi.replace(/\s+/g, ' ').trim().toLowerCase() === i.parts.caption.replace(/\s+/g, ' ').trim().toLowerCase() ? null : rawVi;
  // Tin vốn tiếng Việt (hoặc chỉ có ảnh, không có chữ): không có ô bản dịch
  const translated = i.translateFailed
    ? "<font color='grey'>Chưa dịch được tin này, xem tin gốc ở trên.</font>"
    : vi ? escapeLarkMarkdown(clipForCard(vi)) : null;

  const els: unknown[] = [panel('grey-50', 'Tin gốc', original, translated === null)];
  if (translated !== null) els.push(panel('green-50', 'Bản dịch', translated, true));
  els.push({ tag: 'hr', margin: '12px 0px 0px 0px' });
  els.push({
    tag: 'markdown', text_size: 'notation', icon: { tag: 'standard_icon', token: 'info_outlined', color: 'grey' },
    content: `<font color='grey'>${i.translation?.lang === TRANSLATED_LANG
      ? `Trả lời (reply) tin này bằng tiếng Việt, máy dịch sang tiếng Anh và gửi cho ${escapeLarkMarkdown(who)}.`
      : `Trả lời (reply) tin này, câu của bạn được gửi nguyên văn cho ${escapeLarkMarkdown(who)} (chỉ dịch khi khách viết tiếng Anh).`}</font>`,
  });

  return {
    schema: '2.0',
    config: { width_mode: 'default', summary: { content: forwardSummary(i) } },
    header: {
      title: { tag: 'plain_text', content: who }, subtitle: { tag: 'plain_text', content: subtitle }, template: 'green',
      icon: { tag: 'standard_icon', token: 'chat_outlined' },
      ...(lang ? { text_tag_list: [{ tag: 'text_tag', text: { tag: 'plain_text', content: lang }, color: 'green' }] } : {}),
    },
    body: { direction: 'vertical', padding: '12px 12px 20px 12px', elements: els },
  };
}
