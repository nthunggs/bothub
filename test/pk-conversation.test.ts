// Màn hội thoại kiểu Pancake: nhận SĐT/email, bộ lọc đổi thành tham số và câu SQL, biến của mẫu trả lời. Không cần DB.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EMPTY_FILTERS, activeCount, toQuery } from '../web/src/pk/conversation/filters';
import { fillPancakeVars, systemTags } from '../web/src/pk/conversation/utils';
import { findContacts, findEmails, findPhones, latestContact } from '../src/server/pk-conversation/contact-detect';
import { buildFilters, listQuery } from '../src/server/pk-conversation/list-filters';

describe('nhận số điện thoại Việt Nam', () => {
  const phones = (t: string): string[] => findPhones(t).map((f) => f.value);

  it('nhận số di động ở các cách viết thường gặp', () => {
    expect(phones('sdt 0912345678 nhé')).toEqual(['0912345678']);
    expect(phones('0912 345 678')).toEqual(['0912345678']);
    expect(phones('0912.345.678')).toEqual(['0912345678']);
    expect(phones('091-234-5678')).toEqual(['0912345678']);
    expect(phones('+84912345678')).toEqual(['0912345678']);
    expect(phones('+84 912 345 678')).toEqual(['0912345678']);
    expect(phones('84912345678')).toEqual(['0912345678']);
    expect(phones('gọi 0386123456.')).toEqual(['0386123456']);
  });

  it('nhận số bàn 02x và trả đúng vị trí để tô nổi', () => {
    const t = 'cửa hàng 02838123456 ạ';
    const [f] = findPhones(t);
    expect(f!.value).toBe('02838123456');
    expect(t.slice(f!.start, f!.end)).toBe('02838123456');
  });

  it('không nhận dãy số không phải SĐT', () => {
    expect(phones('đơn 2311ABC0912345678')).toEqual([]); // dính chữ phía trước
    expect(phones('mã 09123456789')).toEqual([]); // 11 chữ số
    expect(phones('1234567890123')).toEqual([]);
    expect(phones('0123456789')).toEqual([]); // đầu 01 không phải di động
    expect(phones('giá 150000 và 2 hộp')).toEqual([]);
    expect(phones('091234567')).toEqual([]); // thiếu số
  });

  it('số đứng cạnh số khác vẫn nhận đúng, nhiều số trong một tin', () => {
    expect(phones('0912345678 1 hộp')).toEqual(['0912345678']);
    expect(phones('0912345678 hoặc 0987654321')).toEqual(['0912345678', '0987654321']);
  });
});

describe('nhận email và tổng hợp liên hệ', () => {
  it('nhận email, bỏ dấu chấm cuối câu, về chữ thường', () => {
    expect(findEmails('mail Lan.Nguyen@Gmail.com.').map((f) => f.value)).toEqual(['lan.nguyen@gmail.com']);
    expect(findEmails('không có email ở đây @ abc')).toEqual([]);
  });

  it('lấy số và email mới nhất theo thứ tự tin', () => {
    expect(latestContact(['0912345678', 'ok', 'đổi sang 0987654321, a@b.vn'])).toEqual({ phone: '0987654321', email: 'a@b.vn' });
    expect(latestContact(['chào'])).toEqual({ phone: null, email: null });
  });

  it('findContacts xếp theo vị trí', () => {
    expect(findContacts('a@b.vn rồi 0912345678').map((f) => f.kind)).toEqual(['email', 'phone']);
  });

  it('bản của giao diện giống bản của máy chủ (chỉ khác dòng chú thích đầu)', () => {
    const body = (p: string): string => readFileSync(p, 'utf8').split('\n').slice(1).join('\n');
    expect(body('web/src/pk/conversation/contact-detect.ts')).toBe(body('src/server/pk-conversation/contact-detect.ts'));
  });
});

describe('bộ lọc của giao diện đổi thành tham số', () => {
  const qs = (patch: Partial<typeof EMPTY_FILTERS>, ids = [3]): string => toQuery({ ...EMPTY_FILTERS, ...patch }, ids, { unreadFirst: true }).toString();

  it('mặc định chỉ gửi gian', () => {
    expect(qs({})).toBe('page_ids=3');
    expect(activeCount(EMPTY_FILTERS)).toBe(0);
  });

  it('kết hợp nhiều nút cùng lúc', () => {
    const sp = new URLSearchParams(qs({ unread: true, phone: 'has', kind: 'message', unanswered: 'longest', staffMe: true }, [1, 2]));
    expect(sp.get('page_ids')).toBe('1,2');
    expect(sp.get('unread')).toBe('1');
    expect(sp.get('phone')).toBe('has');
    expect(sp.get('kind')).toBe('message');
    expect(sp.get('unanswered')).toBe('longest');
    expect(sp.get('staff_me')).toBe('1');
  });

  it('đang tìm kiếm thì bỏ bộ lọc khác và tìm cả hội thoại đã xong', () => {
    const sp = new URLSearchParams(qs({ q: ' 0912 ', unread: true, phone: 'none' }));
    expect(sp.get('q')).toBe('0912');
    expect(sp.get('done')).toBe('all');
    expect(sp.has('unread')).toBe(false);
    expect(sp.has('phone')).toBe(false);
  });

  it('lọc thẻ có chứa, loại trừ và thẻ hệ thống', () => {
    const sp = new URLSearchParams(qs({ tagIn: [1, 2], tagOut: [5], sysIn: ['draft'], sysOut: ['check'], tagMode: 'and', noTag: true }));
    expect(sp.get('tag_in')).toBe('1,2');
    expect(sp.get('tag_out')).toBe('5');
    expect(sp.get('sys_in')).toBe('draft');
    expect(sp.get('sys_out')).toBe('check');
    expect(sp.get('tag_mode')).toBe('and');
    expect(sp.get('no_tag')).toBe('1');
  });

  it('tham số đã dựng qua được kiểm của máy chủ', () => {
    const sp = qs({ unread: true, comment: 'livestream', kind: 'comment', from: '2026-12-01T00:00:00.000Z', tagIn: [1], staff: [4, 5], staffMode: 'and', source: 'post', sourceIds: ['p1'] });
    expect(listQuery.safeParse(Object.fromEntries(new URLSearchParams(sp))).success).toBe(true);
  });
});

describe('câu lọc của máy chủ', () => {
  const base = { params: [7, ['SP·GVN']] as unknown[], me: 1, scopeSql: 'p.code = ANY($2::text[])', unreadExpr: 'UN', starredExpr: 'STAR' };
  const build = (q: Record<string, string>) => buildFilters(listQuery.parse(q), base);

  it('luôn có phạm vi gian và mặc định bỏ hội thoại đã xong', () => {
    const b = build({});
    expect(b.where).toContain('p.code = ANY($2::text[])');
    expect(b.where).toContain("c.status <> 'closed'");
    expect(b.order.startsWith('c.needs_check DESC')).toBe(true);
  });

  it('chưa đọc đẩy lên đầu, tắt được theo cài đặt', () => {
    expect(build({}).order).toContain('(UN > 0) DESC');
    expect(build({ unread_first: '0' }).order).not.toContain('(UN > 0) DESC');
  });

  it('có và không có số điện thoại', () => {
    expect(build({ phone: 'has' }).where).toContain('c.has_phone');
    expect(build({ phone: 'none' }).where).toContain('NOT c.has_phone');
  });

  it('tìm kiếm bằng số điện thoại chuẩn hoá về 0xxxxxxxxx', () => {
    const b = build({ q: '+84 912 345 678' });
    expect(b.params).toContain('%0912345678%');
  });

  it('ký tự đặc biệt của LIKE trong ô tìm được thoát', () => {
    expect(build({ q: '100%_x' }).params).toContain('%100\\%\\_x%');
  });

  it('chưa trả lời: 3 kiểu sắp xếp và sắp quá hạn', () => {
    expect(build({ unanswered: 'longest' }).order).toContain('c.last_customer_at ASC');
    expect(build({ unanswered: 'newest' }).order).toContain('c.last_customer_at DESC');
    // "Đã đọc nhưng chưa trả lời": đã có người trong đội mở xem sau tin khách cuối (không dựa vào số chưa đọc)
    expect(build({ unanswered: 'read' }).where).toContain('sr.last_read_at >= c.last_customer_at');
    expect(build({ unanswered: 'read' }).where).not.toContain('UN = 0');
    expect(build({ unanswered: 'near_due' }).where).toContain('make_interval');
  });

  it('nhân viên: "và" với hai người không khớp hội thoại nào vì chỉ có một người phụ trách chính', () => {
    expect(build({ staff: '1,2', staff_mode: 'and' }).where).toContain('FALSE');
    expect(build({ staff: '1,2', staff_mode: 'or' }).where).toContain('c.assignee_user_id = $');
    expect(build({ staff_none: '1' }).where).toContain('c.assignee_user_id IS NULL');
  });

  it('đánh giá và đơn hàng chưa có dữ liệu thì không trả hội thoại nào', () => {
    expect(build({ rated: '1' }).where).toContain('FALSE');
    expect(build({ kind: 'comment', comment: 'order_marked' }).where).toContain('FALSE');
  });

  it('thẻ hệ thống tính từ trạng thái, không từ bảng labels', () => {
    expect(build({ sys_in: 'draft,check', tag_mode: 'or' }).where).toContain("c.status = 'draft') OR (c.needs_check");
    expect(build({ sys_out: 'check' }).where).toContain('NOT (c.needs_check)');
    expect(() => listQuery.parse({ sys_in: 'labels' })).toThrow();
  });

  it('tham số lạ bị từ chối', () => {
    expect(listQuery.safeParse({ page_ids: '1;DROP' }).success).toBe(false);
    expect(listQuery.safeParse({ limit: '1000' }).success).toBe(false);
  });
});

describe('mẫu trả lời và thẻ hệ thống', () => {
  it('điền biến kiểu Pancake', () => {
    expect(fillPancakeVars('Dạ #{FULL_NAME}, em #{STAFF_NAME} ở #{PAGE_NAME} ạ #{LA}', { customer: 'Lan', staff: 'An', page: 'Gym VN' })).toBe('Dạ Lan, em An ở Gym VN ạ #{LA}');
    expect(fillPancakeVars('#{FULL_NAME}', { customer: null, staff: 'An', page: 'x' })).toBe('bạn');
  });

  it('Nháp bot và Cần kiểm lấy từ trạng thái', () => {
    expect(systemTags({ status: 'bot', needs_check: false })).toEqual([]);
    expect(systemTags({ status: 'draft', needs_check: true }).map((t) => t.name)).toEqual(['Nháp bot', 'Cần kiểm']);
  });
});

describe('dòng của hội thoại đang mở trên danh sách', () => {
  const row = (id: number, over: Record<string, unknown> = {}) => ({ id, customer_name: `Khách ${id}`, starred: false, labels: [], ...over }) as unknown as import('../web/src/pk/conversation/types.js').ConvRow;
  it('gắn sao ở hội thoại đang mở thì dòng của nó (ở trang đã nối) có sao ngay; các dòng khác giữ nguyên', async () => {
    const { patchRows } = await import('../web/src/pk/conversation/utils.js');
    const rows = [row(1), row(2), row(3)];
    const next = patchRows(rows, row(2, { starred: true, external_id: 'x' }));
    expect(next.map((r) => r.starred)).toEqual([false, true, false]);
    expect(next[0]).toBe(rows[0]);
    // Hỏi lại mà không có gì đổi: trả đúng mảng cũ để không vẽ lại
    expect(patchRows(next, row(2, { starred: true, external_id: 'x' }))).toBe(next);
    // Hội thoại không nằm trong các dòng đã tải: không đụng gì
    expect(patchRows(rows, row(9, { starred: true }))).toBe(rows);
  });
});
