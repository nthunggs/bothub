// Luật thuần của màn Cài đặt: tuỳ chọn và mặc định, giờ làm việc, màu thẻ, IP, cấu hình xoay vòng, bảng quyền, dòng lịch sử.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { validIp } from '../src/server/api/pk/settings.js';
import { changesOf, restoreKeysOf } from '../src/server/pk-settings/history.js';
import { toneOfColor } from '../src/server/pk-settings/label-color.js';
import { PERMISSION_COLUMNS, PERMISSION_ROWS } from '../src/server/pk-settings/permissions.js';
import { DEFAULT_WORK_HOURS, describeValue, isSettingKey, mergeValues, SETTINGS, SETTING_KEYS, workHoursSchema } from '../src/server/pk-settings/registry.js';
import { configProblem, configSchema, defaultRule, requiredRole, savePayload } from '../src/server/pk-settings/rotation.js';
import { clearLinkPreviewCache } from '../src/inbox/link-preview.js';
import { refreshPreviewLimiter, refreshPreviewUrl } from '../src/server/pk-settings/tools.js';
import { HttpError } from '../src/server/util.js';
import { renderPrint } from '../web/src/pk/settings/section-tools.js';
import { reorder } from '../web/src/pk/settings/reorder.js';

describe('tuỳ chọn theo gian', () => {
  it('mặc định: giờ làm việc 08:00–22:00 cả 7 ngày, tác vụ trong hội thoại bật sẵn', () => {
    const v = mergeValues({});
    expect(v.work_hours).toEqual(DEFAULT_WORK_HOURS);
    expect(DEFAULT_WORK_HOURS).toHaveLength(7);
    expect(DEFAULT_WORK_HOURS.every((d) => d?.start === 480 && d.end === 1320)).toBe(true);
    expect(v.conversation_tasks).toBe(true);
    expect(v.timezone).toBe('Asia/Ho_Chi_Minh');
  });

  it('giá trị đã lưu đè mặc định; giá trị hỏng thì về mặc định', () => {
    const v = mergeValues({ notify_sound: 'bell', push_unread_top: true, skip_sticker: 'khong-phai-bool', signature: { enabled: true, newline: false, text: 'SP' } });
    expect(v.notify_sound).toBe('bell');
    expect(v.push_unread_top).toBe(true);
    expect(v.skip_sticker).toBe(true);
    expect(v.signature).toEqual({ enabled: true, newline: false, text: 'SP' });
  });

  it('kiểm giá trị: chữ ký tối đa 150 ký tự, múi giờ phải có thật, màu phải dạng #rrggbb', () => {
    expect(SETTINGS.signature.schema.safeParse({ enabled: true, newline: true, text: 'x'.repeat(151) }).success).toBe(false);
    expect(SETTINGS.timezone.schema.safeParse('Asia/Khong-Co').success).toBe(false);
    expect(SETTINGS.timezone.schema.safeParse('Asia/Bangkok').success).toBe(true);
    expect(SETTINGS.page_color.schema.safeParse('xanh').success).toBe(false);
    expect(SETTINGS.page_color.schema.safeParse('#0b9c69').success).toBe(true);
    expect(isSettingKey('notify_sound')).toBe(true);
    expect(isSettingKey('__proto__')).toBe(false);
    expect(isSettingKey('ip_allowlist')).toBe(false);
  });

  it('mục chưa có tác dụng được đánh dấu, mục dùng được thì không; chéo kênh cần Quản trị', () => {
    for (const k of ['notify_browser', 'push_unread_top', 'skip_sticker', 'work_hours', 'multi_label', 'send_on_pick', 'signature', 'conversation_tasks', 'auto_hide_comments', 'auto_unhide_after', 'auto_like_comment', 'auto_save_birthday', 'hide_spam_comments', 'skip_tag_friend_comment']) expect(SETTINGS[k as keyof typeof SETTINGS].supported).toBe(true);
    for (const k of ['meta_event_lead', 'cross_zalo_page']) expect(SETTINGS[k as keyof typeof SETTINGS].supported).toBe(false);
    for (const k of ['cross_zalo_page', 'cross_email_box']) expect(SETTINGS[k as keyof typeof SETTINGS].minRole).toBe('admin');
    // Xử lý đánh giá Google: dùng được, chỉ Quản trị sửa (có công tắc tự gửi lên Google)
    expect(SETTINGS.google_review.supported).toBe(true);
    expect(SETTINGS.google_review.minRole).toBe('admin');
    expect(SETTINGS.google_auto_post.supported).toBe(false);
    expect(SETTINGS.google_auto_post.minRole).toBe('admin');
    expect(SETTING_KEYS.length).toBe(44);
  });

  it('các khoá đồng bộ hệ sinh thái đã gỡ: không còn là tuỳ chọn, dòng lịch sử cũ vẫn hiện tên khoá thô', () => {
    for (const k of ['eco_main_platform', 'eco_country', 'eco_auto_pos_order', 'eco_auto_crm_lead', 'botcake_notify', 'botcake_tag_sync', 'skip_spam_done_folder']) expect(isSettingKey(k)).toBe(false);
    expect(changesOf({ eco_country: 'Việt Nam' }, { eco_country: 'Thái Lan' })).toEqual([{ label: 'eco_country', before: 'Việt Nam', after: 'Thái Lan' }]);
    expect(changesOf(null, { botcake_notify: true })).toEqual([{ label: 'botcake_notify', before: null, after: 'Bật' }]);
  });

  it('lịch làm việc phải đủ 7 ngày, giờ kết thúc sau giờ bắt đầu', () => {
    expect(workHoursSchema.safeParse(DEFAULT_WORK_HOURS).success).toBe(true);
    expect(workHoursSchema.safeParse([...DEFAULT_WORK_HOURS.slice(0, 6), null]).success).toBe(true);
    expect(workHoursSchema.safeParse(DEFAULT_WORK_HOURS.slice(0, 6)).success).toBe(false);
    expect(workHoursSchema.safeParse([{ start: 600, end: 600 }, ...DEFAULT_WORK_HOURS.slice(1)]).success).toBe(false);
    expect(workHoursSchema.safeParse([{ start: 0, end: 1441 }, ...DEFAULT_WORK_HOURS.slice(1)]).success).toBe(false);
  });

  it('mô tả giá trị cho lịch sử', () => {
    expect(describeValue('push_unread_top', true)).toBe('Bật');
    expect(describeValue('push_unread_top', false)).toBe('Tắt');
    expect(describeValue('work_hours', DEFAULT_WORK_HOURS)).toContain('T2 08:00-22:00');
    expect(describeValue('page_color', null)).toBe('Trống');
  });
});

describe('màu thẻ và IP', () => {
  it('màu hex về tông gần nhất của giao diện cũ', () => {
    expect(toneOfColor('#52c41a')).toBe(0);
    expect(toneOfColor('#faad14')).toBe(1);
    expect(toneOfColor('#1677ff')).toBe(2);
    expect(toneOfColor('#f5222d')).toBe(3);
    expect(toneOfColor('#722ed1')).toBe(4);
    expect(toneOfColor('#8c8c8c')).toBe(5);
    expect(toneOfColor('khong-phai-mau')).toBe(5);
  });

  it('địa chỉ IP và dải CIDR hợp lệ', () => {
    for (const ok of ['1.2.3.4', '10.0.0.0/24', '::1', '2001:db8::/32']) expect(validIp(ok), ok).toBe(true);
    for (const bad of ['', '1.2.3', '1.2.3.4/33', '999.1.1.1', 'abc', '1.2.3.4/', '1.2.3.4/x']) expect(validIp(bad), bad).toBe(false);
  });
});

describe('cấu hình xoay vòng', () => {
  it('mặc định theo gian: nick Zalo cá nhân tắt phân công và chỉ xem phần được chia; gian khác tự phân công', () => {
    const z = defaultRule('zalo_personal');
    expect(z.mode).toBe('off');
    expect(z.config.view_own_only).toBe(true);
    for (const p of ['shopee', 'tiktok', 'facebook', 'zalo_oa']) {
      const r = defaultRule(p);
      expect(r.mode).toBe('self');
      expect(r.config.view_own_only).toBe(false);
      expect(r.config.auto_assign_first_replier).toBe(true);
    }
  });

  it('vai tối thiểu: sửa danh sách Trưởng nhóm CS, đổi chế độ Quản lý, đổi quyền xem Quản trị', () => {
    const cur = defaultRule('shopee');
    expect(requiredRole(cur, { ...cur })).toBe('lead');
    expect(requiredRole(cur, { mode: 'custom', config: cur.config })).toBe('manager');
    expect(requiredRole(cur, { mode: cur.mode, config: { ...cur.config, view_include_unassigned: true } })).toBe('admin');
    expect(requiredRole(cur, { mode: 'custom', config: { ...cur.config, view_outside_all: false } })).toBe('admin');
  });

  it('kiểm chéo: không vừa xem phần chưa chia vừa giới hạn chờ đọc; không thêm người hai lần', () => {
    const base = savePayload.parse({ mode: 'custom', config: {} });
    expect(configProblem(base)).toBeNull();
    const both = savePayload.parse({ mode: 'custom', config: { view_include_unassigned: true, max_waiting: { enabled: true, limit: 5 } } });
    expect(configProblem(both)).toMatch(/giới hạn hội thoại chờ đọc/);
    const dup = savePayload.parse({ mode: 'custom', config: {}, staff: [{ user_id: 1 }, { user_id: 1 }] });
    expect(configProblem(dup)).toMatch(/hai lần/);
    const fixed = savePayload.parse({ mode: 'group', config: { fixed_group_index: 2 }, groups: [{ name: 'A', user_ids: [] }] });
    expect(configProblem(fixed)).toMatch(/nhóm/);
  });

  it('giới hạn giá trị', () => {
    expect(configSchema.safeParse({ primary_count: 9 }).success).toBe(false);
    expect(configSchema.safeParse({ max_waiting: { enabled: true, limit: 0 } }).success).toBe(false);
    expect(savePayload.safeParse({ mode: 'custom', config: {}, shifts: [{ name: 'Ca', weekdays: [0], start_min: 600, end_min: 600, members: [] }] }).success).toBe(false);
    expect(savePayload.safeParse({ mode: 'khac', config: {} }).success).toBe(false);
  });
});

describe('bảng quyền 12 ô', () => {
  it('đủ 12 cột chia 5 nhóm, mỗi hàng đủ 12 ô', () => {
    expect(PERMISSION_COLUMNS).toHaveLength(12);
    expect([...new Set(PERMISSION_COLUMNS.map((c) => c.group))]).toEqual(['Bài viết', 'Sao lưu', 'Cài đặt', 'Thống kê', 'Media & File']);
    for (const r of PERMISSION_ROWS) expect(Object.keys(r.grants)).toHaveLength(12);
  });

  it('theo bảng đã duyệt: Quản trị đủ, Chăm sóc khách không có ô Cài đặt, Mất quyền không có ô nào', () => {
    const row = (role: string) => PERMISSION_ROWS.find((r) => r.role === role)!;
    expect(Object.entries(row('admin').grants).filter(([, g]) => g === 'yes' || g === 'soon')).toHaveLength(12);
    expect(row('admin').grants.post_phone).toBe('yes');
    expect(row('lead').grants.post_phone).toBe('no');
    expect(row('lead').grants.set_rotation).toBe('part');
    expect(row('agent').grants.set_tag).toBe('no');
    // Thống kê: chỉ Quản lý trở lên
    expect(['admin', 'manager', 'lead', 'agent'].map((r) => row(r).grants.stat_view)).toEqual(['yes', 'yes', 'no', 'no']);
    // Cài đặt hệ thống chỉ Quản trị: vai khác chỉ một phần (tuỳ chọn cá nhân) hoặc không
    expect(row('manager').grants.set_tag).toBe('part');
    expect(row('manager').grants.media).toBe('no');
    expect(row('manager').grants.backup_messages).toBe('no');
    expect(Object.values(row('none').grants).every((g) => g === 'no')).toBe(true);
    expect(PERMISSION_ROWS.map((r) => r.role)).toEqual(['admin', 'manager', 'lead', 'agent', 'none']);
  });
});

describe('dòng lịch sử', () => {
  it('giá trị trước → sau của tuỳ chọn, dùng nhãn của Pancake', () => {
    expect(changesOf({ push_unread_top: false }, { push_unread_top: true })).toEqual([{ label: 'Đẩy những hội thoại chưa đọc lên đầu danh sách hội thoại', before: 'Tắt', after: 'Bật' }]);
  });
  it('sự kiện (thẻ, mẫu, hàng loạt) có câu riêng; khoá xoay vòng dùng nhãn xoay vòng', () => {
    expect(changesOf(null, { event: 'label_create', name: 'Khiếu nại', detail: 'Khiếu nại (#cf1322)' })).toEqual([{ label: 'Đã thêm thẻ', before: null, after: 'Khiếu nại (#cf1322)' }]);
    expect(changesOf({ mode: 'self' }, { mode: 'custom' })[0]).toMatchObject({ label: 'Chế độ phân công', before: 'self', after: 'custom' });
  });
});

describe('khôi phục từ lịch sử', () => {
  it('chỉ dòng đổi giá trị tuỳ chọn mới có khoá để khôi phục; sự kiện thẻ, mẫu và khoá phụ thì không', () => {
    expect(restoreKeysOf('PK_SETTING_UPDATE', { push_unread_top: false })).toEqual(['push_unread_top']);
    expect(restoreKeysOf('PK_SETTING_RESTORE', { push_unread_top: true })).toEqual(['push_unread_top']);
    expect(restoreKeysOf('PK_SETTING_UPDATE', { event: 'label_create' })).toEqual([]);
    expect(restoreKeysOf('PK_SETTING_UPDATE', null)).toEqual([]);
    expect(restoreKeysOf('USER_UPDATE', { push_unread_top: false })).toEqual([]);
  });
  it('khoá restored_from không hiện như một thay đổi', () => {
    expect(changesOf({ push_unread_top: false }, { push_unread_top: true, restored_from: 7 })).toHaveLength(1);
  });
});

describe('giao diện', () => {
  it('13 mục đúng thứ tự và đường dẫn (không còn mục Up AOV: nay là nút ở từng bot; Gửi tin hàng loạt sau Công cụ; không còn mục Đồng bộ và mục Bình luận → nhắn riêng)', () => {
    const src = readFileSync('web/src/pk/settings/settings-page.tsx', 'utf8');
    const block = src.slice(src.indexOf('export const SECTIONS'), src.indexOf('function Body'));
    const keys = [...block.matchAll(/key: '([^']+)', label: '([^']+)'/g)].map((m) => [m[1], m[2]]);
    expect(keys).toEqual([
      ['general', 'Cài đặt chung'], ['tag', 'Thẻ hội thoại'], ['ai', 'Agent AI'], ['translator', 'Translator'], ['reply', 'Hỗ trợ trả lời'], ['display', 'Giao diện'], ['call', 'Cuộc gọi'],
      ['round-robin', 'Chế độ xoay vòng'], ['tools', 'Công cụ'], ['broadcast', 'Gửi tin hàng loạt'],
      ['staff', 'Nhân viên'], ['setting_permissions', 'Phân quyền'], ['update_histories', 'Lịch sử'],
    ]);
    expect(block).toMatch(/key: 'translator'[^\n]*ownRole: true/);
    // Mục Agent AI là phần cài đặt AI thật (không còn nhãn Beta), tự báo quyền vì chỉ Quản trị xem được
    expect(block).toMatch(/key: 'ai'[^\n]*ownRole: true/);
    expect(block).not.toMatch(/key: 'ai'[^\n]*beta: true/);
    // Đường dẫn cũ của mục Up AOV chuyển về Bot › Cài đặt bot
    expect(src).toMatch(/key === 'up-aov'\) return <Navigate to="\/bot\/cai-dat"/);
  });

  it('kéo thả đổi chỗ và xem trước mẫu in', () => {
    expect(reorder([1, 2, 3, 4], 0, 2)).toEqual([2, 3, 1, 4]);
    expect(reorder([1, 2, 3], 2, 0)).toEqual([3, 1, 2]);
    expect(reorder([1, 2, 3], 1, 1)).toEqual([1, 2, 3]);
    expect(reorder([1, 2, 3], 5, 0)).toEqual([1, 2, 3]);
    expect(renderPrint('[PAGE_NAME] - [MESSAGE]')).toBe('Tên trang - Nội dung tin nhắn mẫu');
  });
});

describe('làm mới xem trước link', () => {
  const pageHtml = (title: string) => new Response(`<html><head><meta property="og:title" content="${title}"><meta property="og:image" content="https://shop.example.com/a.jpg"></head></html>`, { headers: { 'content-type': 'text/html' } });
  const pub = async () => ['142.250.1.1'];
  const fb = { platform: 'facebook', account: '111' };
  const cred = async () => ({ token: 'tok', facebookPageId: '111' });
  const status = async (p: Promise<unknown>): Promise<number | undefined> => p.then(() => undefined, (e: unknown) => (e instanceof HttpError ? e.status : -1));
  const mkFetch = (graph: () => Response) => {
    const calls: { url: string; body?: string }[] = [];
    let title = 'Tên cũ';
    const f = (async (input: URL | string, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, body: init?.body ? String(init.body) : undefined });
      return url.startsWith('https://graph.facebook.com') ? graph() : pageHtml(title);
    }) as unknown as typeof fetch;
    return { f, calls, setTitle: (t: string) => { title = t; } };
  };

  it('xoá bản nhớ rồi đọc lại: đổi tiêu đề thì lần sau thấy tiêu đề mới; Facebook được nhờ quét lại bằng token của trang', async () => {
    clearLinkPreviewCache();
    refreshPreviewLimiter.reset();
    const m = mkFetch(() => Response.json({ success: true }));
    const deps = { fetchFn: m.f, resolve: pub, credential: cred };
    expect((await refreshPreviewUrl(1, fb, 'https://shop.example.com/sp', deps)).preview.title).toBe('Tên cũ');
    m.setTitle('Tên mới');
    const r = await refreshPreviewUrl(1, fb, 'https://shop.example.com/sp', deps);
    expect(r).toMatchObject({ facebook: 'ok', preview: { title: 'Tên mới', image: 'https://shop.example.com/a.jpg' } });
    const scrape = m.calls.filter((c) => c.url.startsWith('https://graph.facebook.com'));
    expect(scrape).toHaveLength(2);
    const form = new URLSearchParams(scrape[1]!.body);
    expect([form.get('id'), form.get('scrape'), form.get('access_token')]).toEqual(['https://shop.example.com/sp', 'true', 'tok']);
  });

  it('gian không phải Facebook, hoặc chưa nối Meta: chỉ làm mới botHub, không gọi Facebook', async () => {
    clearLinkPreviewCache();
    refreshPreviewLimiter.reset();
    const m = mkFetch(() => Response.json({}));
    expect((await refreshPreviewUrl(1, { platform: 'zalo', account: 'z' }, 'https://shop.example.com/sp', { fetchFn: m.f, resolve: pub, credential: cred })).facebook).toBe('skipped');
    expect((await refreshPreviewUrl(1, fb, 'https://shop.example.com/sp', { fetchFn: m.f, resolve: pub, credential: async () => null })).facebook).toBe('skipped');
    expect(m.calls.some((c) => c.url.startsWith('https://graph.facebook.com'))).toBe(false);
  });

  it('Meta báo lỗi quyền thì vẫn làm mới botHub và báo "denied"; lỗi khác báo "failed"', async () => {
    clearLinkPreviewCache();
    refreshPreviewLimiter.reset();
    const denied = mkFetch(() => Response.json({ error: { code: 200, message: 'Permissions error' } }, { status: 403 }));
    expect(await refreshPreviewUrl(1, fb, 'https://shop.example.com/sp', { fetchFn: denied.f, resolve: pub, credential: cred })).toMatchObject({ facebook: 'denied', preview: { title: 'Tên cũ' } });
    const failed = mkFetch(() => Response.json({ error: { code: 1 } }, { status: 500 }));
    expect((await refreshPreviewUrl(1, fb, 'https://shop.example.com/sp', { fetchFn: failed.f, resolve: pub, credential: cred })).facebook).toBe('failed');
    const down = { fetchFn: (async (input: URL | string) => { if (String(input).startsWith('https://graph')) throw new Error('mạng'); return pageHtml('X'); }) as unknown as typeof fetch, resolve: pub, credential: cred };
    expect((await refreshPreviewUrl(1, fb, 'https://shop.example.com/sp', down)).facebook).toBe('failed');
  });

  it('chặn link nội bộ, IP, cổng lạ, giao thức khác và tên miền phân giải ra địa chỉ riêng: 400, không gọi đi đâu', async () => {
    clearLinkPreviewCache();
    refreshPreviewLimiter.reset();
    const m = mkFetch(() => Response.json({ success: true }));
    const deps = { fetchFn: m.f, resolve: pub, credential: cred };
    for (const bad of ['http://127.0.0.1/x', 'https://127.0.0.1/x', 'https://169.254.169.254/latest', 'https://localhost/', 'https://bot-cs-db/', 'https://shop.example.com:8443/', 'http://shop.example.com/', 'file:///etc/passwd', 'ftp://a.example.com/', 'khong-phai-link']) {
      expect(await status(refreshPreviewUrl(1, fb, bad, deps))).toBe(400);
    }
    expect(await status(refreshPreviewUrl(1, fb, 'https://rebind.example.com/', { ...deps, resolve: async () => ['10.0.0.8'] }))).toBe(400);
    expect(m.calls).toEqual([]);
  });

  it('quá 10 lần mỗi phút thì 429; người khác không bị ảnh hưởng', async () => {
    clearLinkPreviewCache();
    refreshPreviewLimiter.reset();
    const m = mkFetch(() => Response.json({ success: true }));
    const deps = { fetchFn: m.f, resolve: pub, credential: cred };
    for (let i = 0; i < 10; i++) await refreshPreviewUrl(7, fb, 'https://shop.example.com/sp', deps);
    expect(await status(refreshPreviewUrl(7, fb, 'https://shop.example.com/sp', deps))).toBe(429);
    expect(await status(refreshPreviewUrl(8, fb, 'https://shop.example.com/sp', deps))).toBeUndefined();
  });

  it('trang không đọc được thì 400, không nhờ Facebook quét', async () => {
    clearLinkPreviewCache();
    refreshPreviewLimiter.reset();
    const calls: string[] = [];
    const f = (async (input: URL | string) => { calls.push(String(input)); return new Response('no', { status: 404 }); }) as unknown as typeof fetch;
    expect(await status(refreshPreviewUrl(1, fb, 'https://shop.example.com/gone', { fetchFn: f, resolve: pub, credential: cred }))).toBe(400);
    expect(calls.some((u) => u.startsWith('https://graph'))).toBe(false);
  });
});

describe('cài đặt cá nhân và hệ thống', () => {
  it('chỉ tuỳ chọn thông báo, hiển thị, cách gõ trả lời nhanh là cá nhân (Trưởng nhóm CS sửa); còn lại chỉ Quản trị', () => {
    const personal = SETTING_KEYS.filter((k) => SETTINGS[k].scope === 'personal').sort();
    expect(personal).toEqual(['enter_twice_next_unread', 'full_label_name', 'label_filter_mode', 'notify_browser', 'notify_sound', 'push_unread_top', 'send_on_pick', 'show_assignee', 'show_page_code', 'show_page_name', 'show_viewer', 'suggest_on_slash'].sort());
    for (const k of SETTING_KEYS) expect(SETTINGS[k].minRole, k).toBe(SETTINGS[k].scope === 'personal' ? 'lead' : 'admin');
    for (const k of ['work_hours', 'timezone', 'signature', 'private_reply_comment', 'google_review', 'text_fix', 'page_color', 'multi_label'] as const) expect(SETTINGS[k].scope, k).toBe('system');
  });
});
