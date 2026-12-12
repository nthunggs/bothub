// Danh mục địa chỉ của Sapo (tỉnh/thành, quận/huyện, phường/xã, kèm mã) và cách tách một dòng địa chỉ thành các trường Sapo.
// Hộp thư lưu địa chỉ khách là một dòng chữ "số nhà đường, phường/xã, quận/huyện, tỉnh/thành" (ô chọn trên giao diện ghép ra đúng dạng này);
// lúc tạo khách và tạo đơn, dòng đó được dò ngược với danh mục của chính Sapo để gửi đủ province, district, ward kèm mã.
// Không dò được (khách tự gõ, thiếu tỉnh) thì giữ cách cũ: cả dòng vào address1, phần sau dấu phẩy cuối là tỉnh.
import { normalizeVi } from '../text.js';

export interface AddressUnit { code: string; name: string }
export interface District extends AddressUnit { province_code: string }
export interface Ward extends AddressUnit { province_code: string; district_code: string }
export interface AddressUnits { provinces: AddressUnit[]; districts: District[]; wards: Ward[] }

export interface ResolvedAddress {
  /** Phần còn lại sau khi tách tỉnh, quận, phường: số nhà, tên đường */
  line: string;
  province: AddressUnit | null;
  district: AddressUnit | null;
  ward: AddressUnit | null;
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
const idOf = (v: unknown): string | null => (typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'string' && v.trim() ? v.trim() : null);
const nameOf = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, 120) : '');
const list = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRec) : []);

/** Ba danh sách thô của Sapo (provinces.json, districts.json, wards.json) về một bộ nối với nhau bằng mã. Dòng thiếu mã, thiếu tên hay mồ côi thì bỏ. */
export function parseAddressUnits(provincesRaw: unknown, districtsRaw: unknown, wardsRaw: unknown): AddressUnits {
  const provinceCodeById = new Map<string, string>();
  const provinces: AddressUnit[] = [];
  for (const p of list(provincesRaw)) {
    const id = idOf(p.id);
    const code = idOf(p.code);
    const name = nameOf(p.name);
    if (!id || !code || !name) continue;
    provinceCodeById.set(id, code);
    provinces.push({ code, name });
  }
  const districtById = new Map<string, District>();
  const districts: District[] = [];
  for (const d of list(districtsRaw)) {
    const id = idOf(d.id);
    const code = idOf(d.code);
    const name = nameOf(d.name);
    const province = provinceCodeById.get(idOf(d.province_id) ?? '');
    if (!id || !code || !name || !province) continue;
    const row = { code, name, province_code: province };
    districtById.set(id, row);
    districts.push(row);
  }
  const wards: Ward[] = [];
  for (const w of list(wardsRaw)) {
    const code = idOf(w.code);
    const name = nameOf(w.name);
    const district = districtById.get(idOf(w.district_id) ?? '');
    if (!code || !name || !district) continue;
    wards.push({ code, name, province_code: district.province_code, district_code: district.code });
  }
  return { provinces, districts, wards };
}

interface Level { words: string[]; abbr: string[] }
// "words" đứng trước một khoảng trắng mới là tiền tố (Sapo ghi "TP Hồ Chí Minh", "TX Sơn Tây"); "abbr" phải có dấu chấm hoặc đi liền số
const PROVINCE: Level = { words: ['tinh', 'thanh pho', 'tp'], abbr: ['tp'] };
const DISTRICT: Level = { words: ['quan', 'huyen', 'thi xa', 'thanh pho', 'tp', 'tx'], abbr: ['q', 'h', 'tx', 'tp'] };
const WARD: Level = { words: ['phuong', 'xa', 'thi tran', 'tt'], abbr: ['p', 'x', 'tt'] };
/** Cách viết tắt hay gặp của tỉnh/thành (khoá đã bỏ dấu, bỏ khoảng trắng) */
const PROVINCE_ALIAS: Record<string, string> = { hcm: 'hochiminh', tphcm: 'hochiminh', saigon: 'hochiminh', sg: 'hochiminh', hn: 'hanoi', tphn: 'hanoi', brvt: 'bariavungtau', hue: 'thuathienhue' };

/**
 * Khoá so tên đơn vị hành chính: bỏ dấu, chữ thường, bỏ tiền tố cấp (Tỉnh, Quận, Phường…) và chữ viết tắt của cấp khi có dấu chấm hoặc đi
 * liền số ("Q.1", "P5", "TP. Thủ Đức"); bỏ khoảng trắng, gạch nối; số thì bỏ số 0 đứng đầu ("Phường 01" = "Phường 1").
 * Chữ viết tắt không có dấu chấm đứng trước chữ ("Phúc Xá", "Hoàn Kiếm") không bị coi là tiền tố.
 */
function unitKey(name: string, level: Level): string {
  const base = normalizeVi(name).replace(/\s+/g, ' ').trim();
  const word = new RegExp(`^(?:${level.words.join('|')})\\s+(?=\\S)`);
  const abbr = new RegExp(`^(?:${level.abbr.join('|')})(?:\\.\\s*|\\s*(?=\\d))(?=\\S)`);
  const bare = base.replace(word, '') !== base ? base.replace(word, '') : base.replace(abbr, '');
  const compact = bare.replace(/[\s.\-–]/g, '');
  return /^\d+$/.test(compact) ? String(Number(compact)) : compact;
}
const provinceKey = (name: string): string => {
  const k = unitKey(name, PROVINCE);
  return PROVINCE_ALIAS[k] ?? k;
};
const districtKey = (name: string): string => unitKey(name, DISTRICT);
const wardKey = (name: string): string => unitKey(name, WARD);

const fullKey = (name: string): string => normalizeVi(name).replace(/[\s.\-–]/g, '');
/**
 * Một đơn vị trong danh sách khớp với chữ người dùng ghi. Khớp theo tên đã bỏ tiền tố; nhiều đơn vị trùng tên trong cùng cấp trên
 * (Xã Yên Viên và Thị trấn Yên Viên cùng huyện) thì phải khớp cả tiền tố mới nhận, không đoán.
 */
function pickUnit<T extends AddressUnit>(pool: T[], text: string, key: (name: string) => string): T | null {
  const k = key(text);
  const hits = pool.filter((x) => key(x.name) === k);
  if (hits.length === 1) return hits[0]!;
  if (hits.length < 2) return null;
  // Trùng sau khi bỏ dấu ("Sa Pa" và "Sa Pả"): so nguyên chữ có dấu trước, rồi mới so tên đủ tiền tố
  const literal = (v: string): string => v.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
  const same = hits.filter((x) => literal(x.name) === literal(text));
  if (same.length === 1) return same[0]!;
  const exact = hits.filter((x) => fullKey(x.name) === fullKey(text));
  return exact.length === 1 ? exact[0]! : null;
}

/**
 * Tách "số nhà đường, phường, quận, tỉnh" theo danh mục Sapo, dò từ phải sang. Tỉnh phải khớp mới tách tiếp; quận có thể vắng
 * (địa chỉ hai cấp "…, Phường X, Tỉnh Y") nếu tên phường là duy nhất trong tỉnh. Phần không khớp ở lại trong `line`.
 */
export function resolveAddress(full: string, u: AddressUnits): ResolvedAddress {
  const none: ResolvedAddress = { line: full.trim(), province: null, district: null, ward: null };
  const parts = full.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return none;
  const pKey = provinceKey(parts[parts.length - 1]!);
  const province = u.provinces.find((p) => provinceKey(p.name) === pKey) ?? null;
  if (!province) return none;
  parts.pop();
  let district: District | null = null;
  let ward: Ward | null = null;
  const districts = u.districts.filter((d) => d.province_code === province.code);
  const tail = (): string | undefined => parts[parts.length - 1];
  if (tail() !== undefined) {
    district = pickUnit(districts, tail()!, districtKey);
    if (district) parts.pop();
  }
  if (tail() !== undefined) {
    const pool = u.wards.filter((w) => (district ? w.district_code === district.code && w.province_code === province.code : w.province_code === province.code));
    ward = pickUnit(pool, tail()!, wardKey);
    if (ward) {
      parts.pop();
      if (!district) district = districts.find((d) => d.code === ward!.district_code) ?? null;
    }
  }
  const pick = (x: AddressUnit | null): AddressUnit | null => (x ? { code: x.code, name: x.name } : null);
  return { line: parts.join(', '), province: pick(province), district: pick(district), ward: pick(ward) };
}

/** Ghép lại một dòng địa chỉ từ các phần đã chọn (đúng thứ tự mà resolveAddress dò ngược được). */
export function composeAddress(line: string, ward: string | null, district: string | null, province: string | null): string {
  return [line.trim().replace(/,+\s*$/, ''), ward, district, province].filter((s): s is string => !!s && s.trim() !== '').join(', ');
}
