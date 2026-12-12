// Mục "Quản trị" của sổ tay: bot đọc trước mọi mục khác, phần học hằng tuần không đề xuất vào mục này, chỉ Quản trị thêm được.
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn(), withTx: vi.fn() }));

import { one, withTx } from '../src/db/index.js';
import { kbRoutes } from '../src/server/api/kb.js';
import type { AppEnv, AuthUser } from '../src/server/auth-middleware.js';
import { HttpError } from '../src/server/util.js';
import { KB_SECTIONS, LEARNABLE_SECTIONS, type KbItem } from '../src/shared/types.js';
import { buildSystemPrompt } from '../src/worker/prompt.js';
import { SECTION_LABELS, SECTION_ORDER, sectionFromLabel } from '../web/src/pk/bot/notebook-md.js';

const item = (id: number, section: KbItem['section'], title: string, body: string): KbItem => ({ id, bot_id: 1, section, title, body, keywords: [], status: 'active' }) as KbItem;

describe('mục Quản trị trong lời nhắc của bot', () => {
  it('đứng ngay sau luật chung, trước Sứ mệnh và mọi mục khác; có ghi rõ là ưu tiên', () => {
    const p = buildSystemPrompt([
      item(1, 'policy', 'Phí ship', '30.000đ'),
      item(2, 'admin', 'Tuần này không nhận đặt trước', 'Hàng chưa về thì báo khách chờ, không nhận cọc.'),
      item(3, 'mission', 'Việc chính', 'Tư vấn và chốt đơn.'),
    ], 'LUẬT');
    const at = (s: string): number => p.indexOf(s);
    expect(at('LUẬT')).toBe(0);
    expect(at('# QUY ĐỊNH CỦA QUẢN TRỊ')).toBeGreaterThan(0);
    expect(at('# QUY ĐỊNH CỦA QUẢN TRỊ')).toBeLessThan(at('# SỨ MỆNH'));
    expect(at('# SỨ MỆNH')).toBeLessThan(at('# CHÍNH SÁCH'));
    expect(p).toContain('khi các mục khác của sổ tay nói khác thì làm theo mục này');
    expect(p).toContain('## Tuần này không nhận đặt trước\nHàng chưa về thì báo khách chờ, không nhận cọc.');
    // Không có dòng Quản trị nào thì không sinh tiêu đề rỗng
    expect(buildSystemPrompt([item(1, 'policy', 'Phí ship', '30.000đ')], 'LUẬT')).not.toContain('QUẢN TRỊ');
  });

  it('phần học hằng tuần không đề xuất vào mục Quản trị; giao diện có tên mục và xếp đầu khi tải về', () => {
    expect(KB_SECTIONS).toContain('admin');
    expect(LEARNABLE_SECTIONS).not.toContain('admin');
    // Mục Bình luận (cách đáp bình luận công khai) cũng không do AI đề xuất
    expect(LEARNABLE_SECTIONS).not.toContain('comment');
    expect(LEARNABLE_SECTIONS).toHaveLength(KB_SECTIONS.length - 2);
    expect(SECTION_LABELS.comment).toBe('Bình luận');
    expect(SECTION_ORDER).toContain('comment');
    expect(SECTION_ORDER[0]).toBe('admin');
    expect(SECTION_LABELS.admin).toBe('Quản trị');
    expect(sectionFromLabel('quan tri')).toBe('admin');
  });
});

describe('quyền sửa mục Quản trị', () => {
  const app = (role: AuthUser['role'], scopes: AuthUser['scopes'] = []): Hono<AppEnv> => {
    const a = new Hono<AppEnv>();
    a.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: (e as Error).message }, 500)));
    a.use('*', async (c, next) => (c.set('user', { id: 7, username: 'u', display_name: 'U', role, scopes }), next()));
    a.route('/kb', kbRoutes);
    return a;
  };
  const post = (a: Hono<AppEnv>, section: string) =>
    a.request('/kb', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bot_id: 1, section, title: 'Quy định', body: 'Nội dung' }) });

  beforeEach(() => {
    vi.mocked(one).mockReset().mockResolvedValue({ id: 1 });
    vi.mocked(withTx).mockReset().mockResolvedValue({ id: 5, section: 'admin', title: 'Quy định' });
  });

  it('Trưởng nhóm CS và Quản lý thêm vào mục Quản trị thì 403, mục khác vẫn thêm được; Quản trị thêm được', async () => {
    const lead = app('agent', [{ role: 'lead', all: true, codes: [] }]);
    const denied = await post(lead, 'admin');
    expect(denied.status).toBe(403);
    expect(((await denied.json()) as { error: string }).error).toBe('Chỉ Quản trị sửa được mục Quản trị của sổ tay');
    expect(vi.mocked(withTx)).not.toHaveBeenCalled();
    expect((await post(app('manager'), 'admin')).status).toBe(403);
    expect((await post(lead, 'policy')).status).toBe(200);
    expect((await post(app('admin'), 'admin')).status).toBe(200);
  });

  it('ngưng một dòng của mục Quản trị cũng chỉ Quản trị làm được', async () => {
    vi.mocked(one).mockResolvedValue({ section: 'admin' });
    expect((await app('manager').request('/kb/5', { method: 'DELETE' })).status).toBe(403);
  });
});
