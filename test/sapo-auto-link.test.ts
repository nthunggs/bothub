// Tự gắn người dùng botHub với tài khoản Sapo (không cần DB): khớp email, khớp tên bỏ dấu, chỉ gắn khi duy nhất ở cả hai phía,
// bản đồ tồn theo kho giữ trong bộ nhớ (tươi, làm mới ở nền, tải lỗi giữ bản cũ).
import { describe, expect, it } from 'vitest';
import type { SapoStaffUser } from '../src/lib/sapo/client.js';
import { createStockMapCache, STOCK_FRESH_MS, STOCK_IDLE_MS } from '../src/lib/sapo/stock-map.js';
import { matchStaff, nameTokens, namesMatch, type LinkUser } from '../src/server/sapo-auto-link.js';

const su = (id: string, name: string, email: string | null = null, active = true): SapoStaffUser => ({ id, name, active, can_create_orders: true, can_discount: false, email, account_owner: false });
const bu = (id: number, display_name: string, lark_email: string | null = null, sapo_user_id: string | null = null, lark_name: string | null = null): LinkUser => ({ id, display_name, lark_name, lark_email, sapo_user_id });
const status = (r: ReturnType<typeof matchStaff>, id: number) => r.find((x) => x.user_id === id)!;

describe('khớp tên', () => {
  it('bỏ dấu, chữ thường; tập con và ít nhất 2 từ chung', () => {
    expect([...nameTokens('Nguyễn Đình Khánh')].sort()).toEqual(['dinh', 'khanh', 'nguyen']);
    expect(namesMatch(nameTokens('Duyên Nguyễn'), nameTokens('Nguyễn Thị Duyên'))).toBe(true);
    expect(namesMatch(nameTokens('Nguyễn Thị Duyên'), nameTokens('Duyên Nguyễn'))).toBe(true);
    expect(namesMatch(nameTokens('Tùng'), nameTokens('Nguyễn Tùng'))).toBe(false);
    expect(namesMatch(nameTokens('Nguyễn Lan'), nameTokens('Trần Lan'))).toBe(false);
    expect(namesMatch(new Set(), nameTokens('A B'))).toBe(false);
  });
});

describe('tự gắn người dùng với tài khoản Sapo', () => {
  it('email khớp (không phân biệt hoa thường) thắng, tên khớp khi không có email, đã gắn thì giữ nguyên', () => {
    const r = matchStaff(
      [bu(1, 'Ai đó', 'Thang@Gym.vn'), bu(2, 'Nguyễn Thị Duyên'), bu(3, 'Cũ', null, '999')],
      [su('11', 'Hoàn Toàn Khác', 'thang@gym.vn'), su('12', 'Duyên Nguyễn'), su('999', 'Cũ Cũ')],
    );
    expect(status(r, 1)).toMatchObject({ status: 'linked', sapo: { id: '11' } });
    expect(status(r, 2)).toMatchObject({ status: 'linked', sapo: { id: '12', name: 'Duyên Nguyễn' } });
    expect(status(r, 3).status).toBe('already_linked');
  });

  it('không gắn khi mơ hồ ở một trong hai phía; tài khoản Sapo tắt hoặc đã gắn cho người khác không là ứng viên', () => {
    // Hai người cùng khớp một tài khoản Sapo: cả hai chờ chọn tay
    const two = matchStaff([bu(1, 'Nguyễn Văn An'), bu(2, 'An Văn Nguyễn')], [su('1', 'Nguyễn Văn An')]);
    expect(two.map((x) => x.status)).toEqual(['ambiguous', 'ambiguous']);
    expect(status(two, 1).candidates).toEqual([{ id: '1', name: 'Nguyễn Văn An' }]);
    // Một người khớp hai tài khoản Sapo
    const many = matchStaff([bu(1, 'Nguyễn Văn An')], [su('1', 'Văn An'), su('2', 'An Nguyễn Văn')]);
    expect(status(many, 1)).toMatchObject({ status: 'ambiguous', candidates: [{ id: '1' }, { id: '2' }] });
    // Tài khoản tắt, tài khoản đã gắn cho người khác, không khớp
    const none = matchStaff([bu(1, 'Nguyễn Văn An'), bu(2, 'Khác Hẳn', null, '5')], [su('1', 'Nguyễn Văn An', null, false), su('5', 'Nguyễn Văn An'), su('6', 'Người Lạ')]);
    expect(status(none, 1).status).toBe('no_match');
  });

  it('tên Lark cũng được dùng để khớp', () => {
    const r = matchStaff([bu(1, 'Hùng', null, null, 'Trần Quốc Hùng')], [su('1', 'Quốc Hùng Trần')]);
    expect(status(r, 1).status).toBe('linked');
  });
});

describe('bản đồ tồn theo kho trong bộ nhớ', () => {
  const make = () => {
    let t = 1_000_000;
    let loads = 0;
    let fail = false;
    const cache = createStockMapCache(() => t);
    const load = (): Promise<Map<string, number>> => {
      loads++;
      return fail ? Promise.reject(new Error('x')) : Promise.resolve(new Map([['1', loads]]));
    };
    return { cache, load, tick: (ms: number) => { t += ms; }, loads: () => loads, failNext: (f: boolean) => { fail = f; } };
  };

  it('lần đầu chưa có bản đồ, tải đồng thời chỉ một lần; sau đó dùng bản đã tải', async () => {
    const m = make();
    const a = m.cache.get('k', m.load);
    const b = m.cache.get('k', m.load);
    expect(a.map).toBeNull();
    expect(b.loading).toBe(a.loading);
    expect(m.loads()).toBe(1);
    await a.loading;
    expect(m.cache.get('k', m.load).map?.get('1')).toBe(1);
    expect(m.loads()).toBe(1);
  });

  it('quá 3 phút: trả ngay bản cũ và làm mới ở nền; tải lỗi thì giữ bản cũ; lần đầu lỗi thì lần sau tải lại', async () => {
    const m = make();
    await m.cache.get('k', m.load).loading;
    m.tick(STOCK_FRESH_MS + 1);
    const stale = m.cache.get('k', m.load);
    expect(stale.map?.get('1')).toBe(1);
    await stale.loading;
    expect(m.cache.get('k', m.load).map?.get('1')).toBe(2);
    m.failNext(true);
    m.tick(STOCK_FRESH_MS + 1);
    await m.cache.get('k', m.load).loading;
    expect(m.cache.get('k', m.load).map?.get('1')).toBe(2);
    const first = make();
    first.failNext(true);
    await first.cache.get('z', first.load).loading;
    first.failNext(false);
    expect(first.cache.get('z', first.load).map).toBeNull();
    await first.cache.get('z', first.load).loading;
    expect(first.cache.get('z', first.load).map).not.toBeNull();
  });

  it('kho không ai hỏi 30 phút thì bị bỏ', async () => {
    const m = make();
    await m.cache.get('k', m.load).loading;
    m.tick(STOCK_IDLE_MS + 1);
    expect(m.cache.get('khac', m.load).map).toBeNull();
    expect(m.cache.get('k', m.load).map).toBeNull();
  });
});
