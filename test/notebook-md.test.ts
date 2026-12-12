// Sổ tay dạng Markdown: đọc file .md tải lên, liên kết [[tên dòng]], bộ file tải về và gói zip.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { KbItem } from '../web/src/types.js';
import { backlinks, brokenLinks, fileSlug, matchesQuery, notebookFiles, parseMdFile, resolveLink, sectionFromLabel, splitWiki, TEMPLATE_MIN_KEYWORDS, templateUse, wikiTargets } from '../web/src/pk/bot/notebook-md.js';
import { MIN_KEYWORD_HITS } from '../src/worker/template-match.js';
import { crc32, zipStore } from '../web/src/pk/bot/zip-store.js';

const item = (id: number, section: KbItem['section'], title: string, body: string, status: KbItem['status'] = 'active'): KbItem =>
  ({ id, bot_id: 1, section, title, body, keywords: [], source_note: null, status, version: 1, updated_at: '2026-12-05T10:00:00.000Z' });

describe('đọc file .md tải lên', () => {
  it('phần đầu file: mục theo tên tiếng Việt, từ khoá, tiêu đề từ dòng # đầu tiên (bỏ khỏi nội dung)', () => {
    const p = parseMdFile('doi-tra.md', '---\nmuc: Chính sách\ntu_khoa: đổi trả, hoàn tiền, đổi trả\n---\n\n# Đổi trả trong 7 ngày\n\nKhách được đổi khi còn nguyên tem.\nXem thêm [[Phí giao hàng]].\n');
    expect(p).toEqual({ title: 'Đổi trả trong 7 ngày', body: 'Khách được đổi khi còn nguyên tem.\nXem thêm [[Phí giao hàng]].', section: 'policy', keywords: ['đổi trả', 'hoàn tiền'] });
  });

  it('không có phần đầu file và không có dòng #: lấy tên file làm tiêu đề, mục để người tải chọn', () => {
    expect(parseMdFile('ISO-100_cach-dung.md', 'Pha 1 muỗng với 200 ml nước.')).toEqual({ title: 'ISO 100 cach dung', body: 'Pha 1 muỗng với 200 ml nước.', section: null, keywords: [] });
  });

  it('tieu_de trong phần đầu file thắng dòng #; dòng # khác tiêu đề thì giữ trong nội dung; nhận xuống dòng kiểu Windows và BOM', () => {
    const p = parseMdFile('a.md', '﻿---\r\ntieu_de: USP ISO 100\r\nmuc: product\r\n---\r\n# Điểm mạnh\r\n- Hấp thu nhanh\r\n');
    expect(p.title).toBe('USP ISO 100');
    expect(p.section).toBe('product');
    expect(p.body).toBe('# Điểm mạnh\n- Hấp thu nhanh');
  });

  it('tên mục không phân biệt hoa thường, dấu; tên lạ thì null', () => {
    expect(sectionFromLabel('chinh sach')).toBe('policy');
    expect(sectionFromLabel('KHI NÀO CHUYỂN NHÂN VIÊN')).toBe('handoff_rule');
    expect(sectionFromLabel('banned')).toBe('banned');
    expect(sectionFromLabel('linh tinh')).toBeNull();
    expect(sectionFromLabel('')).toBeNull();
  });
});

describe('liên kết [[tên dòng]]', () => {
  const items = [
    item(1, 'policy', 'Phí giao hàng', 'Nội thành 20k.'),
    item(2, 'policy', 'Đổi trả', 'Xem [[phi giao hang]] và [[Bảo hành|chính sách bảo hành]], [[Phí giao hàng]].'),
    item(3, 'product', 'ISO 100', 'Hàng chính ngạch, xem [[Đổi trả]].', 'disabled'),
  ];

  it('tách chữ và liên kết, nhận dạng [[tên|chữ hiện]]', () => {
    expect(splitWiki('Xem [[Đổi trả]] nhé, hoặc [[Phí giao hàng|phí ship]].')).toEqual([
      { text: 'Xem ' }, { text: 'Đổi trả', target: 'Đổi trả' }, { text: ' nhé, hoặc ' }, { text: 'phí ship', target: 'Phí giao hàng' }, { text: '.' },
    ]);
    expect(splitWiki('không có gì [[ ]] [x]')).toEqual([{ text: 'không có gì [[ ]] [x]' }]);
  });

  it('tìm dòng theo tên không phân biệt hoa thường, dấu; báo liên kết hỏng; tìm dòng nhắc tới mình', () => {
    expect(wikiTargets(items[1]!.body)).toEqual(['phi giao hang', 'Bảo hành']);
    expect(resolveLink('PHÍ GIAO HÀNG', items)?.id).toBe(1);
    expect(brokenLinks(items[1]!.body, items)).toEqual(['Bảo hành']);
    expect(backlinks(items[0]!, items).map((i) => i.id)).toEqual([2]);
    expect(backlinks(items[1]!, items).map((i) => i.id)).toEqual([3]);
  });
});

describe('tải cả sổ tay về', () => {
  const items = [
    item(1, 'policy', 'Phí giao hàng', 'Nội thành 20k.'),
    item(2, 'mission', 'Việc chính', 'Tư vấn và chốt đơn.'),
    item(3, 'policy', 'Phí giao hàng!', 'Bản trùng tên file.'),
    item(4, 'policy', 'Cũ', 'x', 'disabled'),
  ];

  it('mục lục theo thứ tự bot đọc, mỗi dòng một file trong thư mục của mục, tên file trùng thì thêm mã dòng', () => {
    const files = notebookFiles('Bot Gymplaza', items);
    expect(files.map((f) => f.path)).toEqual(['README.md', 'nhiem-vu/viec-chinh.md', 'chinh-sach/phi-giao-hang.md', 'chinh-sach/phi-giao-hang-3.md', 'chinh-sach/cu.md']);
    expect(files[0]!.content).toBe(
      '# Sổ tay Bot Gymplaza\n\nMục lục theo thứ tự bot đọc. Mỗi dòng là một file trong thư mục cùng tên mục.\n\n## Nhiệm vụ\n\n- [[Việc chính]]\n\n## Chính sách\n\n- [[Phí giao hàng]]\n- [[Phí giao hàng!]]\n- [[Cũ]] (đã ngưng)\n',
    );
    expect(files[2]!.content).toBe('---\nmuc: Chính sách\ntrang_thai: đang dùng\nban: 1\ncap_nhat: 2026-12-05\n---\n\n# Phí giao hàng\n\nNội thành 20k.\n');
    // File tải về đọc lại ra đúng dòng cũ
    expect(parseMdFile('phi-giao-hang.md', files[2]!.content)).toMatchObject({ title: 'Phí giao hàng', body: 'Nội thành 20k.', section: 'policy' });
    expect(fileSlug('  Đổi/Trả: 7 ngày?  ')).toBe('doi-tra-7-ngay');
    expect(fileSlug('???')).toBe('khong-ten');
  });

  it('gói zip mở được bằng lệnh unzip của máy, giữ đúng tên tiếng Việt và nội dung', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    const enc = new TextEncoder();
    const zip = zipStore([{ path: 'README.md', data: enc.encode('# Sổ tay\n') }, { path: 'chinh-sach/đổi trả.md', data: enc.encode('Nội dung có dấu\n') }], new Date(2026, 11, 5, 23, 30, 0));
    const dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-zip-'));
    try {
      const file = path.join(dir, 'so-tay.zip');
      writeFileSync(file, zip);
      execFileSync('unzip', ['-q', file, '-d', path.join(dir, 'out')]);
      expect(readFileSync(path.join(dir, 'out', 'README.md'), 'utf8')).toBe('# Sổ tay\n');
      expect(readFileSync(path.join(dir, 'out', 'chinh-sach', 'đổi trả.md'), 'utf8')).toBe('Nội dung có dấu\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('tìm và nhãn câu mẫu trên trang Sổ tay', () => {
  it('ô tìm không phân biệt hoa thường, dấu; mọi từ phải có trong tên, nội dung hoặc từ khoá', () => {
    const i = { ...item(1, 'policy', 'Đổi trả trong 7 ngày', 'Còn nguyên tem.'), keywords: ['hoàn tiền'] };
    expect(matchesQuery(i, 'doi TRA')).toBe(true);
    expect(matchesQuery(i, 'hoan tien tem')).toBe(true);
    expect(matchesQuery(i, 'đổi bảo hành')).toBe(false);
    expect(matchesQuery(i, '   ')).toBe(true);
  });

  it('câu mẫu tự gửi khi đủ số từ khoá máy chủ cần; ít hơn thì không bao giờ tự gửi; không từ khoá thì chỉ tham khảo', () => {
    expect(TEMPLATE_MIN_KEYWORDS).toBe(MIN_KEYWORD_HITS);
    const t = (keywords: string[]) => ({ keywords });
    expect(templateUse(t([]))).toBe('reference');
    expect(templateUse(t(['ship']))).toBe('few');
    expect(templateUse(t(['ship', 'giao hàng']))).toBe('verbatim');
  });
});
