// Bài viết: nhận ra SĐT, CSV, dựng truy vấn, liên kết bài và luật quyền của API.
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { one, query } from '../src/db/index.js';
import type { AppEnv, AuthUser } from '../src/server/auth-middleware.js';
import { pkPostsRoutes, postUrl } from '../src/server/api/pk/posts.js';
import { csvCell, fmtVn, toCsv } from '../src/server/pk-posts/csv.js';
import { extractPhones } from '../src/server/pk-posts/phone.js';
import { HttpError } from '../src/server/util.js';
import { listQuery } from '../web/src/pk/posts/posts-lib.js';

describe('nhận ra số điện thoại', () => {
  it('các dạng thường gặp', () => {
    expect(extractPhones('gọi 0912345678 nhé')).toEqual(['0912345678']);
    expect(extractPhones('+84 912 345 678')).toEqual(['0912345678']);
    expect(extractPhones('84912345678')).toEqual(['0912345678']);
    expect(extractPhones('0912.345.678 hoặc 0987-654-321')).toEqual(['0912345678', '0987654321']);
  });
  it('bỏ trùng và không bắt số dài hoặc sai đầu số', () => {
    expect(extractPhones('0912345678 0912 345 678')).toEqual(['0912345678']);
    expect(extractPhones('mã đơn 109123456789')).toEqual([]);
    expect(extractPhones('0212345678')).toEqual([]);
    expect(extractPhones('giá 1200000')).toEqual([]);
  });
});

describe('CSV', () => {
  it('thoát dấu phẩy, nháy kép, xuống dòng và chặn công thức', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('nói "hi"')).toBe('"nói ""hi"""');
    expect(csvCell('dòng 1\ndòng 2')).toBe('"dòng 1\ndòng 2"');
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell(null)).toBe('');
    expect(csvCell(5)).toBe('5');
  });
  it('có BOM, CRLF và dòng tiêu đề', () => {
    expect(toCsv(['A', 'B'], [['1', 'x,y']])).toBe('﻿A,B\r\n1,"x,y"\r\n');
  });
  it('giờ theo Việt Nam', () => {
    expect(fmtVn('2026-12-02T15:44:05Z')).toBe('02/12/2026 22:44:05');
  });
});

describe('liên kết bài và chuỗi truy vấn', () => {
  it('Facebook và video TikTok có liên kết, Instagram thì không', () => {
    expect(postUrl('facebook', '123_456', false)).toBe('https://www.facebook.com/123_456');
    expect(postUrl('tiktok', '999', true)).toBe('https://www.tiktok.com/@_/video/999');
    expect(postUrl('instagram', '1789', false)).toBeNull();
  });
  it('dựng truy vấn đủ bộ lọc', () => {
    const q = listQuery([1, 2], { q: ' áo ', type: 'video', flag: 'noignore', sort: 'most_phones', topics: ['A', 'B'], from: '2026-12-01', to: '2026-12-02' }, 50);
    const p = new URL(q, 'http://x').searchParams;
    expect(Object.fromEntries(p)).toEqual({
      page_ids: '1,2', sort: 'most_phones', type: 'video', limit: '50', offset: '50', q: 'áo', ignore: 'visible', topics: 'A|B', from: '2026-12-01', to: '2026-12-02',
    });
  });
});

function app(user: Partial<AuthUser>): Hono<AppEnv> {
  const a = new Hono<AppEnv>();
  a.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.message }, err.status) : c.json({ error: String(err) }, 500)));
  a.use('*', async (c, next) => {
    c.set('user', { id: 7, username: 'u', display_name: 'U', role: 'lead', scopes: [{ role: 'lead', all: false, codes: ['SP·GVN'] }], ...user });
    await next();
  });
  a.route('/', pkPostsRoutes);
  return a;
}
const PAGE = { id: 1, name: 'Gym VN', platform: 'facebook', code: 'SP·GVN' };
const asRole = (role: 'agent' | 'lead' | 'manager' | 'admin') => ({ role, scopes: [{ role, all: false, codes: ['SP·GVN'] }] });
const patch = (body: unknown): RequestInit => ({ method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe('API Bài viết: phạm vi và quyền', () => {
  beforeEach(() => {
    vi.mocked(one).mockReset();
    vi.mocked(query).mockReset().mockResolvedValue([]);
  });

  it('gian ngoài phạm vi thì 404 ở danh sách, bình luận, xuất file', async () => {
    vi.mocked(query).mockResolvedValue([]);
    for (const url of ['/?page_ids=9', '/comments?page_id=9&ref=a', '/export?page_id=9&ref=a&kind=comments']) {
      expect((await app({}).request(url)).status).toBe(404);
    }
    expect((await app({}).request('/', patch({ page_id: 9, ref: 'a', ignored: true }))).status).toBe(404);
  });

  it('danh sách thiếu page_ids hoặc sai tham số thì 400', async () => {
    expect((await app({}).request('/')).status).toBe(400);
    expect((await app({}).request('/?page_ids=1&sort=lung_tung')).status).toBe(400);
    expect((await app({}).request('/?page_ids=1&from=02-12-2026')).status).toBe(400);
  });

  it('Chăm sóc khách không sửa được bài (403)', async () => {
    vi.mocked(query).mockResolvedValue([PAGE]);
    const res = await app(asRole('agent')).request('/', patch({ page_id: 1, ref: 'a', ignored: true }));
    expect(res.status).toBe(403);
    expect(vi.mocked(query).mock.calls.some(([sql]) => String(sql).includes('INSERT INTO post_prefs'))).toBe(false);
  });

  it('sửa bài không có bình luận thì 404; bài có thì lưu và ghi nhật ký', async () => {
    vi.mocked(query).mockResolvedValue([PAGE]);
    vi.mocked(one).mockResolvedValueOnce(null);
    expect((await app({}).request('/', patch({ page_id: 1, ref: 'a', topic: 'Giảm giá' }))).status).toBe(404);
    vi.mocked(one)
      .mockResolvedValueOnce({ one: 1 } as never)
      .mockResolvedValueOnce({ topic: null, ignored: false, hidden_comments: 'none' } as never)
      .mockResolvedValueOnce({ topic: 'Giảm giá', ignored: false, hidden_comments: 'none' } as never);
    const res = await app({}).request('/', patch({ page_id: 1, ref: 'a', topic: 'Giảm giá' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ topic: 'Giảm giá' });
    expect(vi.mocked(query).mock.calls.some(([sql]) => String(sql).includes('INSERT INTO audit_log'))).toBe(true);
  });

  it('kiểm body: không có gì để đổi, chủ đề quá dài, kiểu ẩn lạ đều 400', async () => {
    expect((await app({}).request('/', patch({ page_id: 1, ref: 'a' }))).status).toBe(400);
    expect((await app({}).request('/', patch({ page_id: 1, ref: 'a', topic: 'x'.repeat(41) }))).status).toBe(400);
    expect((await app({}).request('/', patch({ page_id: 1, ref: 'a', hidden_comments: 'nua' }))).status).toBe(400);
  });

  it('tải số điện thoại chỉ Quản trị; tải bình luận từ Trưởng nhóm CS', async () => {
    vi.mocked(query).mockResolvedValue([PAGE]);
    const phones = '/export?page_id=1&ref=a&kind=phones';
    const comments = '/export?page_id=1&ref=a&kind=comments';
    for (const role of ['agent', 'lead', 'manager'] as const) expect((await app(asRole(role)).request(phones)).status).toBe(403);
    expect((await app(asRole('agent')).request(comments)).status).toBe(403);
    // Quản trị: qua kiểm quyền, bài không tồn tại nên 404 (không phải 403)
    vi.mocked(one).mockResolvedValue(null);
    expect((await app(asRole('admin')).request(phones)).status).toBe(404);
    expect((await app(asRole('lead')).request(comments)).status).toBe(404);
  });
});
