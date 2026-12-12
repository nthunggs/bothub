// Sổ tay dạng Markdown: đọc file .md tải lên, liên kết [[tên dòng]] giữa các dòng, và dựng bộ file .md để tải về.
// Hàm thuần, không đụng DOM, để kiểm được.
import type { KbItem, KbSection } from '../../types';

export const SECTION_LABELS: Record<KbSection, string> = {
  admin: 'Quản trị',
  mission: 'Nhiệm vụ',
  template: 'Câu mẫu',
  policy: 'Chính sách',
  product: 'Sản phẩm',
  banned: 'Câu cấm',
  handoff_rule: 'Khi nào chuyển nhân viên',
  tone: 'Giọng văn',
  comment: 'Bình luận',
};
/** Thứ tự bot đọc sổ tay (khớp buildSystemPrompt ở máy chủ), dùng cho mục lục khi tải về. */
export const SECTION_ORDER: KbSection[] = ['admin', 'mission', 'tone', 'comment', 'policy', 'product', 'banned', 'handoff_rule', 'template'];
/** Giới hạn của máy chủ cho một dòng sổ tay */
export const MAX_TITLE = 300;
export const MAX_BODY = 8000;

/** So tên không phân biệt hoa thường, dấu tiếng Việt, khoảng trắng thừa. */
export const normTitle = (s: string): string =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/\s+/g, ' ').trim();

/** Mục sổ tay từ mã (policy) hoặc tên tiếng Việt (Chính sách, chinh sach); không nhận ra thì null. */
export function sectionFromLabel(v: string): KbSection | null {
  const n = normTitle(v);
  if (!n) return null;
  for (const k of SECTION_ORDER) if (k === n || normTitle(SECTION_LABELS[k]) === n) return k;
  return null;
}

export interface ParsedMd {
  title: string;
  body: string;
  /** Mục ghi trong phần đầu file (muc: ...); không có thì null, người tải chọn mục chung */
  section: KbSection | null;
  keywords: string[];
}

/**
 * Đọc một file .md thành một dòng sổ tay. Phần đầu file tuỳ chọn giữa hai dòng "---": muc, tieu_de, tu_khoa (cách nhau dấu phẩy).
 * Tiêu đề lấy theo thứ tự: tieu_de, dòng "# ..." đầu tiên (bỏ khỏi nội dung), tên file.
 */
export function parseMdFile(fileName: string, text: string): ParsedMd {
  let rest = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const front: Record<string, string> = {};
  const fm = /^---\n([\s\S]*?)\n---\n?/.exec(rest);
  if (fm) {
    rest = rest.slice(fm[0].length);
    for (const line of fm[1]!.split('\n')) {
      const m = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line.trim());
      if (m) front[m[1]!.toLowerCase()] = m[2]!.trim().replace(/^["']|["']$/g, '');
    }
  }
  let title = front.tieu_de ?? front.title ?? '';
  const heading = /^\s*#\s+(.+?)\s*#*\s*(?:\n|$)/.exec(rest);
  if (heading) {
    if (!title) title = heading[1]!.trim();
    // Chỉ bỏ dòng tiêu đề khỏi nội dung khi nó chính là tiêu đề của dòng sổ tay
    if (normTitle(heading[1]!) === normTitle(title)) rest = rest.slice(heading[0].length);
  }
  if (!title) title = fileName.replace(/\.(md|markdown|txt)$/i, '').replace(/[-_]+/g, ' ').trim();
  const kw = (front.tu_khoa ?? front.keywords ?? '').replace(/^\[|\]$/g, '').split(',').map((k) => k.trim()).filter(Boolean);
  return { title: title.slice(0, MAX_TITLE), body: rest.trim(), section: sectionFromLabel(front.muc ?? front.section ?? ''), keywords: [...new Set(kw)].slice(0, 30) };
}

const WIKI_RE = /\[\[([^[\]\n|]{1,300})(?:\|([^[\]\n]{1,300}))?\]\]/g;

export interface WikiSegment {
  text: string;
  /** Tên dòng được nối tới; không có = chữ thường */
  target?: string;
}

/** Tách nội dung thành đoạn chữ và liên kết [[tên dòng]] hoặc [[tên dòng|chữ hiện]]. Liên kết rỗng ([[ ]]) coi là chữ thường. */
export function splitWiki(body: string): WikiSegment[] {
  const out: WikiSegment[] = [];
  let last = 0;
  for (const m of body.matchAll(WIKI_RE)) {
    const target = m[1]!.trim();
    if (!target) continue;
    if (m.index > last) out.push({ text: body.slice(last, m.index) });
    out.push({ text: (m[2] ?? target).trim() || target, target });
    last = m.index + m[0].length;
  }
  if (last < body.length) out.push({ text: body.slice(last) });
  return out;
}

/** Các tên dòng được nối tới trong nội dung (bỏ trùng, giữ thứ tự). */
export function wikiTargets(body: string): string[] {
  const seen = new Map<string, string>();
  for (const s of splitWiki(body)) if (s.target && !seen.has(normTitle(s.target))) seen.set(normTitle(s.target), s.target);
  return [...seen.values()];
}

type Linkable = Pick<KbItem, 'id' | 'title' | 'status'>;

/** Dòng sổ tay mà một liên kết trỏ tới (so tên không phân biệt hoa thường, dấu); ưu tiên dòng đang dùng. */
export function resolveLink<T extends Linkable>(target: string, items: T[]): T | null {
  const n = normTitle(target);
  const hits = items.filter((i) => normTitle(i.title) === n);
  return hits.find((i) => i.status === 'active') ?? hits[0] ?? null;
}

/** Liên kết trong nội dung không trỏ tới dòng nào. */
export const brokenLinks = (body: string, items: Linkable[]): string[] => wikiTargets(body).filter((t) => !resolveLink(t, items));

/** Các dòng khác có nhắc tới dòng này. */
export function backlinks<T extends Linkable & Pick<KbItem, 'body'>>(item: Pick<KbItem, 'id' | 'title'>, items: T[]): T[] {
  const n = normTitle(item.title);
  return items.filter((i) => i.id !== item.id && wikiTargets(i.body).some((t) => normTitle(t) === n));
}

/** Câu mẫu cần trúng ít nhất ngần này từ khoá mới tự gửi (khớp MIN_KEYWORD_HITS ở máy chủ, template-match.ts). */
export const TEMPLATE_MIN_KEYWORDS = 2;

/**
 * Bot dùng một câu mẫu thế nào: 'verbatim' = đủ từ khoá, tin khách trúng thì gửi nguyên văn không qua AI;
 * 'few' = có từ khoá nhưng ít hơn mức tối thiểu nên không bao giờ tự gửi; 'reference' = không từ khoá, AI chỉ tham khảo.
 */
export function templateUse(i: Pick<KbItem, 'keywords'>): 'verbatim' | 'few' | 'reference' {
  if (!i.keywords.length) return 'reference';
  return i.keywords.length >= TEMPLATE_MIN_KEYWORDS ? 'verbatim' : 'few';
}

/** Dòng khớp ô tìm: mọi từ trong ô tìm đều có trong tên, nội dung hoặc từ khoá (không phân biệt hoa thường, dấu). */
export function matchesQuery(i: Pick<KbItem, 'title' | 'body' | 'keywords'>, q: string): boolean {
  const words = normTitle(q).split(' ').filter(Boolean);
  if (!words.length) return true;
  const hay = normTitle(`${i.title}\n${i.body}\n${i.keywords.join('\n')}`);
  return words.every((w) => hay.includes(w));
}

/** Tên file an toàn từ tiêu đề: bỏ dấu, chỉ chữ số gạch ngang, tối đa 80 ký tự. */
export function fileSlug(title: string): string {
  const s = normTitle(title).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  return s || 'khong-ten';
}

/** Nội dung file .md của một dòng: phần đầu file (mục, từ khoá, trạng thái, bản, ngày sửa) rồi tiêu đề và nội dung. */
export function toMdFile(i: KbItem): string {
  const front = [
    '---',
    `muc: ${SECTION_LABELS[i.section] ?? i.section}`,
    ...(i.keywords.length ? [`tu_khoa: ${i.keywords.join(', ')}`] : []),
    `trang_thai: ${i.status === 'active' ? 'đang dùng' : 'đã ngưng'}`,
    `ban: ${i.version}`,
    `cap_nhat: ${String(i.updated_at).slice(0, 10)}`,
    '---',
  ];
  return `${front.join('\n')}\n\n# ${i.title}\n\n${i.body.trim()}\n`;
}

export interface NotebookFile {
  path: string;
  content: string;
}

/**
 * Bộ file .md của cả sổ tay: mỗi dòng một file trong thư mục của mục, kèm README.md là mục lục theo đúng thứ tự bot đọc,
 * mỗi dòng một liên kết [[tên dòng]] để người và AI tra nhanh. Hai dòng trùng tên file trong một mục thì thêm mã dòng.
 */
export function notebookFiles(botName: string, items: KbItem[]): NotebookFile[] {
  const files: NotebookFile[] = [];
  const index: string[] = [`# Sổ tay ${botName}`, '', 'Mục lục theo thứ tự bot đọc. Mỗi dòng là một file trong thư mục cùng tên mục.', ''];
  for (const section of SECTION_ORDER) {
    const rows = items
      .filter((i) => i.section === section)
      .sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active') || a.title.localeCompare(b.title, 'vi') || a.id - b.id);
    if (!rows.length) continue;
    const dir = fileSlug(SECTION_LABELS[section]);
    index.push(`## ${SECTION_LABELS[section]}`, '');
    const used = new Set<string>();
    for (const i of rows) {
      let name = fileSlug(i.title);
      if (used.has(name)) name = `${name}-${i.id}`;
      used.add(name);
      files.push({ path: `${dir}/${name}.md`, content: toMdFile(i) });
      index.push(`- [[${i.title}]]${i.status === 'active' ? '' : ' (đã ngưng)'}`);
    }
    index.push('');
  }
  return [{ path: 'README.md', content: `${index.join('\n').trimEnd()}\n` }, ...files];
}
