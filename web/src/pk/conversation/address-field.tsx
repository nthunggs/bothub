// Ô địa chỉ của khách kiểu Sapo, Pancake: chọn Tỉnh/Thành, chọn Phường/Xã (kèm tên quận/huyện), rồi gõ số nhà, tên đường.
// Danh mục lấy từ chính Sapo của gian (qua máy chủ) để lúc tạo đơn các ô Tỉnh/Thành, Quận/Huyện, Phường/Xã trên Sapo được điền đúng.
// Giá trị ra vẫn là một dòng "số nhà đường, phường, quận, tỉnh": nơi lưu (hồ sơ khách, đơn nháp) không đổi.
// Gian không nối Sapo hoặc chưa đọc được danh mục: trở về ô gõ một dòng như trước.
import { Input, Select } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';

interface Unit { code: string; name: string }
interface WardOpt extends Unit { district_code: string; district: string }
interface UnitsRes {
  provinces: Unit[];
  wards: WardOpt[];
  resolved: { line: string; province: Unit | null; district: Unit | null; ward: Unit | null } | null;
}

interface Props {
  convId: number;
  value: string;
  onChange: (full: string) => void;
  disabled?: boolean;
  /** Ô gõ nhiều dòng (màn tạo đơn) hay một dòng (cột thông tin) */
  multiline?: boolean;
  autoFocus?: boolean;
}

/** Bỏ dấu, chữ thường, để gõ "phuc xa" tìm được "Phường Phúc Xá". */
export const plain = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase();
const compose = (line: string, ward: string | null, district: string | null, province: string | null): string =>
  [line.trim().replace(/,+\s*$/, ''), ward, district, province].filter((s): s is string => !!s && s.trim() !== '').join(', ');
const filterOption = (input: string, o?: { search?: string }): boolean => (o?.search ?? '').includes(plain(input.trim()));

export function AddressField({ convId, value, onChange, disabled, multiline, autoFocus }: Props) {
  const [mode, setMode] = useState<'loading' | 'units' | 'plain'>('loading');
  const [provinces, setProvinces] = useState<Unit[]>([]);
  const [wards, setWards] = useState<WardOpt[]>([]);
  const [line, setLine] = useState('');
  const [province, setProvince] = useState<Unit | null>(null);
  const [district, setDistrict] = useState<Unit | null>(null);
  const [ward, setWard] = useState<Unit | null>(null);
  /** Dòng địa chỉ ô này vừa ghép ra: giá trị bên ngoài khác đi (bấm địa chỉ đã lưu, điền từ Sapo) thì dò lại */
  const emitted = useRef<string | null>(null);
  const path = `/pk/conversation/conversations/${convId}/address-units`;

  useEffect(() => {
    if (emitted.current === value) return;
    let stale = false;
    api<UnitsRes>(path, { method: 'POST', body: { address: value } })
      .then((r) => {
        if (stale) return;
        setProvinces(r.provinces);
        setWards(r.wards);
        setLine(r.resolved?.province ? r.resolved.line : value);
        setProvince(r.resolved?.province ?? null);
        setDistrict(r.resolved?.district ?? null);
        setWard(r.resolved?.ward ?? null);
        emitted.current = value;
        setMode('units');
      })
      .catch(() => { if (!stale) setMode((m) => (m === 'units' ? m : 'plain')); });
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convId, value]);

  const emit = (l: string, w: Unit | null, d: Unit | null, p: Unit | null): void => {
    const full = compose(l, w?.name ?? null, d?.name ?? null, p?.name ?? null);
    emitted.current = full;
    onChange(full);
  };

  const pickProvince = (code: string | undefined): void => {
    const p = provinces.find((x) => x.code === code) ?? null;
    setProvince(p);
    setDistrict(null);
    setWard(null);
    setWards([]);
    emit(line, null, null, p);
    if (p) void api<UnitsRes>(path, { method: 'POST', body: { province_code: p.code } }).then((r) => setWards(r.wards)).catch(() => undefined);
  };
  const pickWard = (code: string | undefined): void => {
    const w = wards.find((x) => x.code === code) ?? null;
    const d = w ? { code: w.district_code, name: w.district } : null;
    setWard(w ? { code: w.code, name: w.name } : null);
    setDistrict(d);
    emit(line, w, d, province);
  };

  if (mode !== 'units') {
    const common = { value, disabled: disabled || mode === 'loading', maxLength: 300, autoFocus, placeholder: 'Số nhà, đường, phường/xã, tỉnh/thành', onChange: (e: { target: { value: string } }) => onChange(e.target.value) };
    return multiline ? <Input.TextArea autoSize={{ minRows: 2, maxRows: 4 }} {...common} /> : <Input size="small" {...common} />;
  }
  return (
    <div className="pk-addr">
      <div className="pk-addr-row">
        <Select
          size={multiline ? 'middle' : 'small'} showSearch allowClear placeholder="Tỉnh/Thành" aria-label="Tỉnh hoặc thành phố" disabled={disabled} value={province?.code}
          options={provinces.map((p) => ({ value: p.code, label: p.name, search: plain(p.name) }))} filterOption={filterOption} onChange={pickProvince} popupMatchSelectWidth={false}
        />
        <Select
          size={multiline ? 'middle' : 'small'} showSearch allowClear placeholder={province ? 'Phường/Xã' : 'Chọn tỉnh trước'} aria-label="Phường hoặc xã" disabled={disabled || !province} value={ward?.code}
          options={wards.map((w) => ({ value: w.code, label: `${w.name} · ${w.district}`, search: plain(`${w.name} ${w.district}`) }))} filterOption={filterOption} onChange={pickWard} popupMatchSelectWidth={false}
        />
      </div>
      <Input
        size={multiline ? 'middle' : 'small'} autoFocus={autoFocus} value={line} disabled={disabled} maxLength={200} placeholder="Số nhà, tên đường" aria-label="Số nhà, tên đường"
        onChange={(e) => { setLine(e.target.value); emit(e.target.value, ward, district, province); }}
      />
      {district && !ward && <small className="pk-dim">{district.name}</small>}
    </div>
  );
}
