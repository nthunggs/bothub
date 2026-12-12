// Địa chỉ khách gửi sang Sapo có đủ Tỉnh/Thành, Quận/Huyện, Phường/Xã kèm mã: dòng địa chỉ của hộp thư được dò ngược với danh mục của chính Sapo.
import { describe, expect, it, vi } from 'vitest';
import { composeAddress, parseAddressUnits, resolveAddress } from '../src/lib/sapo/address-units.js';
import { buildCustomerBody, buildOrderBody, clearAddressUnitsCache, createSapoClient, sapoAddress } from '../src/lib/sapo/client.js';

const provinces = [{ id: 1, name: 'Hà Nội', code: '1', country_id: 201 }, { id: 2, name: 'Hồ Chí Minh', code: '2', country_id: 201 }, { id: 3, name: 'Bà Rịa - Vũng Tàu', code: '3', country_id: 201 }];
const districts = [
  { id: 2, name: 'Quận Ba Đình', code: '2', province_id: 1 }, { id: 7, name: 'Quận Hoàn Kiếm', code: '7', province_id: 1 }, { id: 9, name: 'Quận Đống Đa', code: '9', province_id: 1 },
  { id: 30, name: 'Quận 1', code: '30', province_id: 2 }, { id: 31, name: 'Thành phố Thủ Đức', code: '31', province_id: 2 }, { id: 99, name: 'Huyện mồ côi', code: '99', province_id: 777 },
];
const wards = [
  { id: 1, name: 'Phường Phúc Xá', code: '1', province_id: 1, district_id: 2, district_code: '2' },
  { id: 2, name: 'Phường Khương Thượng', code: '205', province_id: 1, district_id: 9, district_code: '9' },
  { id: 3, name: 'Phường Hàng Bài', code: '70', province_id: 1, district_id: 7, district_code: '7' },
  { id: 4, name: 'Phường Bến Nghé', code: '300', province_id: 2, district_id: 30, district_code: '30' },
  { id: 5, name: 'Phường 01', code: '301', province_id: 2, district_id: 30, district_code: '30' },
  { id: 6, name: 'Phường Tân Phú', code: '310', province_id: 2, district_id: 31, district_code: '31' },
  { id: 7, name: 'Phường Tân Phú', code: '311', province_id: 2, district_id: 30, district_code: '30' },
];
const units = parseAddressUnits(provinces, districts, wards);

describe('danh mục địa chỉ Sapo', () => {
  it('nối tỉnh, quận, phường bằng mã; bỏ dòng mồ côi', () => {
    expect(units.provinces).toHaveLength(3);
    expect(units.districts.map((d) => d.name)).not.toContain('Huyện mồ côi');
    expect(units.wards.find((w) => w.name === 'Phường Khương Thượng')).toEqual({ code: '205', name: 'Phường Khương Thượng', province_code: '1', district_code: '9' });
  });
  it('dò đủ ba cấp, có hay không có tiền tố, có dấu hay không dấu', () => {
    const want = { line: '12 Ngõ 34 Tôn Thất Tùng', province: { code: '1', name: 'Hà Nội' }, district: { code: '9', name: 'Quận Đống Đa' }, ward: { code: '205', name: 'Phường Khương Thượng' } };
    expect(resolveAddress('12 Ngõ 34 Tôn Thất Tùng, Phường Khương Thượng, Quận Đống Đa, Hà Nội', units)).toEqual(want);
    expect(resolveAddress('12 Ngõ 34 Tôn Thất Tùng, khuong thuong, dong da, TP. Hà Nội', units)).toEqual(want);
    expect(resolveAddress('12 Ngõ 34 Tôn Thất Tùng, P. Khương Thượng, Q. Đống Đa, HN', units)).toEqual(want);
  });
  it('địa chỉ hai cấp (phường, tỉnh): suy ra quận khi tên phường là duy nhất trong tỉnh; trùng tên thì không đoán', () => {
    expect(resolveAddress('12 Hàng Khay, Phường Hàng Bài, Hà Nội', units)).toMatchObject({ line: '12 Hàng Khay', district: { code: '7' }, ward: { code: '70' } });
    expect(resolveAddress('5 Lê Văn Việt, Phường Tân Phú, TP.HCM', units)).toEqual({ line: '5 Lê Văn Việt, Phường Tân Phú', province: { code: '2', name: 'Hồ Chí Minh' }, district: null, ward: null });
  });
  it('tên viết tắt và số: TPHCM, Sài Gòn, Q.1, Phường 1 = Phường 01; tên bắt đầu bằng chữ giống viết tắt không bị cắt (Phúc Xá, Hoàn Kiếm)', () => {
    expect(resolveAddress('12 Lê Lợi, Bến Nghé, Q.1, TPHCM', units)).toMatchObject({ line: '12 Lê Lợi', province: { code: '2' }, district: { code: '30' }, ward: { code: '300' } });
    expect(resolveAddress('8 Nguyễn Huệ, Phường 1, Quận 1, Sài Gòn', units)).toMatchObject({ line: '8 Nguyễn Huệ', ward: { code: '301', name: 'Phường 01' } });
    expect(resolveAddress('1 Hồng Hà, Phúc Xá, Ba Đình, Hà Nội', units)).toMatchObject({ line: '1 Hồng Hà', ward: { code: '1' }, district: { code: '2' } });
    expect(resolveAddress('3 Tràng Tiền, Hàng Bài, Hoàn Kiếm, Hà Nội', units)).toMatchObject({ district: { code: '7' }, ward: { code: '70' } });
    expect(resolveAddress('9 Thuỳ Vân, Vũng Tàu, Bà Rịa Vũng Tàu', units)).toMatchObject({ line: '9 Thuỳ Vân, Vũng Tàu', province: { code: '3' } });
  });
  it('tên như Sapo ghi ("TP Hồ Chí Minh"); xã và thị trấn trùng tên trong một huyện thì phải khớp cả tiền tố, tên khác dấu thì so chữ có dấu', () => {
    const u2 = parseAddressUnits(
      [{ id: 2, name: 'TP Hồ Chí Minh', code: '2' }, { id: 1, name: 'Hà Nội', code: '1' }, { id: 38, name: 'Lào Cai', code: '38' }],
      [{ id: 30, name: 'Quận 1', code: '30', province_id: 2 }, { id: 16, name: 'Huyện Gia Lâm', code: '16', province_id: 1 }, { id: 405, name: 'Huyện Sa Pa', code: '405', province_id: 38 }],
      [{ id: 4, name: 'Phường Bến Nghé', code: '300', district_id: 30 }, { id: 8, name: 'Thị trấn Yên Viên', code: '160', district_id: 16 }, { id: 9, name: 'Xã Yên Viên', code: '161', district_id: 16 },
        { id: 10, name: 'Phường Sa Pa', code: '4050', district_id: 405 }, { id: 11, name: 'Phường Sa Pả', code: '4051', district_id: 405 }],
    );
    expect(resolveAddress('12 Lê Lợi, Bến Nghé, Quận 1, TP.HCM', u2)).toMatchObject({ line: '12 Lê Lợi', province: { name: 'TP Hồ Chí Minh' }, ward: { code: '300' } });
    expect(resolveAddress('1 Hà Huy Tập, Thị trấn Yên Viên, Huyện Gia Lâm, Hà Nội', u2)).toMatchObject({ line: '1 Hà Huy Tập', ward: { code: '160' } });
    expect(resolveAddress('1 Hà Huy Tập, Xã Yên Viên, Huyện Gia Lâm, Hà Nội', u2)).toMatchObject({ ward: { code: '161' } });
    // Chỉ ghi "Yên Viên": không đoán là xã hay thị trấn, giữ trong dòng địa chỉ
    expect(resolveAddress('1 Hà Huy Tập, Yên Viên, Gia Lâm, Hà Nội', u2)).toMatchObject({ line: '1 Hà Huy Tập, Yên Viên', district: { code: '16' }, ward: null });
    expect(resolveAddress('5 Cầu Mây, Phường Sa Pả, Huyện Sa Pa, Lào Cai', u2)).toMatchObject({ ward: { code: '4051' } });
    expect(resolveAddress('5 Cầu Mây, Phường Sa Pa, Huyện Sa Pa, Lào Cai', u2)).toMatchObject({ ward: { code: '4050' } });
  });
  it('không khớp tỉnh (khách gõ thiếu) thì để nguyên cả dòng', () => {
    expect(resolveAddress('số 5 ngõ 10, gần chợ', units)).toEqual({ line: 'số 5 ngõ 10, gần chợ', province: null, district: null, ward: null });
    expect(resolveAddress('Hà Nội', units)).toMatchObject({ line: 'Hà Nội', province: null });
  });
  it('ghép lại đúng dạng dò ngược được', () => {
    const full = composeAddress('12 Ngõ 34 Tôn Thất Tùng,', 'Phường Khương Thượng', 'Quận Đống Đa', 'Hà Nội');
    expect(full).toBe('12 Ngõ 34 Tôn Thất Tùng, Phường Khương Thượng, Quận Đống Đa, Hà Nội');
    expect(resolveAddress(full, units)).toMatchObject({ line: '12 Ngõ 34 Tôn Thất Tùng', ward: { code: '205' } });
  });
});

describe('thân gửi Sapo', () => {
  const customer = { name: 'Nguyễn Thị Lan', phone: '0901234567', address: '12 Ngõ 34 Tôn Thất Tùng, Phường Khương Thượng, Quận Đống Đa, Hà Nội' };
  it('có danh mục: gửi province, district, ward kèm mã, address1 chỉ còn số nhà tên đường', () => {
    expect(sapoAddress(customer, units)).toEqual({
      first_name: 'Lan', last_name: 'Nguyễn Thị', phone: '0901234567', address1: '12 Ngõ 34 Tôn Thất Tùng', city: 'Hà Nội', province: 'Hà Nội', province_code: '1',
      district: 'Quận Đống Đa', district_code: '9', ward: 'Phường Khương Thượng', ward_code: '205', country: 'Vietnam',
    });
    const order = (buildOrderBody({ customerId: '77', locationId: '1', customer, note: null, idempotencyKey: 'k', conversationId: 1, lines: [{ variant_id: '9', qty: 1 }] } as never, units) as { order: Record<string, unknown> }).order;
    expect(order.shipping_address).toMatchObject({ ward_code: '205', district_code: '9', province_code: '1' });
    expect(order.billing_address).toEqual(order.shipping_address);
    expect((buildCustomerBody(customer, units) as { customer: { addresses: unknown[] } }).customer.addresses[0]).toMatchObject({ ward: 'Phường Khương Thượng' });
  });
  it('không có danh mục hoặc không dò được tỉnh: giữ cách cũ (cả dòng vào address1, phần cuối là tỉnh)', () => {
    expect(sapoAddress(customer)).toEqual({ first_name: 'Lan', last_name: 'Nguyễn Thị', phone: '0901234567', address1: '12 Ngõ 34 Tôn Thất Tùng, Phường Khương Thượng, Quận Đống Đa', city: 'Hà Nội', province: 'Hà Nội', country: 'Vietnam' });
    expect(sapoAddress({ ...customer, address: 'số 5 ngõ 10, gần chợ' }, units)).toMatchObject({ address1: 'số 5 ngõ 10', province: 'gần chợ' });
  });
  it('client đọc danh mục một lần rồi đệm; tạo khách gửi đủ mã; Sapo lỗi danh mục thì vẫn tạo khách với địa chỉ một dòng', async () => {
    clearAddressUnitsCache();
    const seen: string[] = [];
    let failUnits = false;
    const fetchFn = vi.fn(async (url: URL | string, init?: RequestInit) => {
      const path = new URL(String(url)).pathname.replace('/admin/', '');
      seen.push(`${init?.method ?? 'GET'} ${path}`);
      if (['provinces.json', 'districts.json', 'wards.json'].includes(path) && failUnits) return new Response('{}', { status: 500 });
      if (path === 'provinces.json') return new Response(JSON.stringify({ provinces }), { status: 200 });
      if (path === 'districts.json') return new Response(JSON.stringify({ districts }), { status: 200 });
      if (path === 'wards.json') return new Response(JSON.stringify({ wards }), { status: 200 });
      if (path === 'customers.json') return new Response(JSON.stringify({ customer: { id: 501, sent: JSON.parse(String(init?.body)) } }), { status: 201 });
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;
    const sapo = createSapoClient(() => ({ store: 'gymplaza', apiKey: 'k', apiPassword: 'p' }), fetchFn);
    expect((await sapo.listAddressUnits()).wards).toHaveLength(7);
    await sapo.listAddressUnits();
    expect(seen.filter((s) => s === 'GET wards.json')).toHaveLength(1);
    expect(await sapo.createCustomer(customer)).toBe('501');
    const body = JSON.parse(String((fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls.at(-1)![1].body)) as { customer: { addresses: Record<string, unknown>[] } };
    expect(body.customer.addresses[0]).toMatchObject({ address1: '12 Ngõ 34 Tôn Thất Tùng', ward_code: '205' });
    // Cửa hàng khác (đệm đọc theo cửa hàng) mà Sapo không trả danh mục
    failUnits = true;
    const other = createSapoClient(() => ({ store: 'cuahangkhac', apiKey: 'k', apiPassword: 'p' }), fetchFn);
    expect(await other.createCustomer(customer)).toBe('501');
    const plainBody = JSON.parse(String((fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls.at(-1)![1].body)) as { customer: { addresses: Record<string, unknown>[] } };
    expect(plainBody.customer.addresses[0]).not.toHaveProperty('ward_code');
  });
});
