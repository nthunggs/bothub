// So khớp câu mẫu: chuẩn hoá tiếng Việt, đếm từ khoá trúng + độ phủ của câu khách.
import type { KbItem } from '../shared/types.js';
import { normalizeVi, tokenize } from '../lib/text.js';

export const MIN_SCORE = 0.6;
export const MIN_KEYWORD_HITS = 2;

// Từ đệm không mang nghĩa hỏi, bỏ khỏi mẫu số độ phủ
const FILLER = new Set(['da', 'a', 'ah', 'vay', 'nhe', 'nha', 'oi', 'shop', 'ban', 'cho', 'minh', 'em', 'anh', 'chi', 'toi', 'hoi', 'voi', 'thi', 'la', 'co', 'khong', 'ko', 'k', 'va', 'cua', 'duoc', 'xin', 'ad', 'admin', 'the', 'nao', 'gi']);

export interface TemplateMatch {
  item: KbItem;
  score: number;
  keywordHits: number;
}

const squashAlnum = (s: string) => s.replace(/[^a-z0-9]+/g, ' ').trim();

function phraseIn(normText: string, phrase: string): boolean {
  const p = squashAlnum(normalizeVi(phrase));
  return p !== '' && ` ${squashAlnum(normText)} `.includes(` ${p} `);
}

/**
 * Trả câu mẫu khớp nhất, hoặc null. Chỉ khớp khi chắc:
 * điểm = (số từ câu khách nằm trong từ khoá+tiêu đề mẫu) / (số từ có nghĩa của câu khách) >= 0.6 và >= 2 từ khoá trúng.
 */
export function matchTemplate(text: string, templates: KbItem[]): TemplateMatch | null {
  const norm = normalizeVi(text);
  const query = [...new Set(tokenize(text).filter((t) => !FILLER.has(t)))];
  if (query.length < 2) return null;

  let best: TemplateMatch | null = null;
  for (const item of templates) {
    if (item.section !== 'template' || item.status !== 'active') continue;
    const hits = item.keywords.filter((k) => phraseIn(norm, k)).length;
    if (hits < MIN_KEYWORD_HITS) continue;
    const vocab = new Set([...item.keywords.flatMap(tokenize), ...tokenize(item.title)]);
    const covered = query.filter((t) => vocab.has(t)).length;
    const score = covered / query.length;
    if (score >= MIN_SCORE && (!best || score > best.score || (score === best.score && hits > best.keywordHits))) {
      best = { item, score, keywordHits: hits };
    }
  }
  return best;
}
