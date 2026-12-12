// Tra khách cũ trên Sapo cho màn tạo đơn: gõ xong số điện thoại đủ 10 số (chờ 400ms) thì hỏi máy chủ một lần; đổi số thì bỏ kết quả cũ.
// Ô số điện thoại trống lúc mở màn: hỏi không kèm số, máy chủ lấy số đã lưu ở hội thoại hoặc số trên đơn Sapo gần nhất của hội thoại (trả kèm phone, source).
// Lỗi hay không có khách đều trả null: màn tạo đơn vẫn dùng bình thường, không báo lỗi.
import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { vnPhone } from './phone';

export interface SapoCustomer {
  /** Số dùng để tra (số đã gõ, số của hội thoại, hoặc số trên đơn Sapo) */
  phone: string;
  /** Nguồn của số: input (nhân viên gõ), conversation (đã lưu ở hội thoại), order (từ đơn Sapo) */
  source: 'input' | 'conversation' | 'order';
  /** Số hồ sơ Sapo có đúng số điện thoại này */
  profiles: number;
  orders_count: number;
  total_spent_vnd: number;
  name: string;
  /** Địa chỉ đã lưu, mỗi cái một dòng, mặc định đứng đầu */
  addresses: string[];
  /** Đơn chưa huỷ tạo trong 24 giờ qua */
  recent_order: { name: string; created_on: string; by: string | null; sapo_order_url: string | null } | null;
}

type Res = Partial<SapoCustomer> & { found: boolean };

const toCustomer = (r: Res, phone: string): SapoCustomer => ({
  phone: r.phone ?? phone, source: r.source ?? 'input', profiles: r.profiles ?? 1, orders_count: r.orders_count ?? 0, total_spent_vnd: r.total_spent_vnd ?? 0,
  name: r.name ?? '', addresses: r.addresses ?? [], recent_order: r.recent_order ?? null,
});

export function useSapoCustomer(convId: number, phoneText: string, enabled: boolean): SapoCustomer | null {
  const phone = enabled ? vnPhone(phoneText) : null;
  const empty = enabled && phoneText.trim() === '';
  const [found, setFound] = useState<SapoCustomer | null>(null);
  // Số đã gõ: hỏi lại sau 400ms trừ khi đã có kết quả của đúng số này (vd số vừa được điền từ lần hỏi không kèm số)
  useEffect(() => {
    if (!phone || found?.phone === phone) return undefined;
    let alive = true;
    const t = setTimeout(() => {
      api<Res>(`/pk/conversation/conversations/${convId}/order/customer?phone=${encodeURIComponent(phone)}`)
        .then((r) => { if (alive) setFound(r.found ? toCustomer(r, phone) : null); })
        .catch(() => { if (alive) setFound(null); });
    }, 400);
    return () => { alive = false; clearTimeout(t); };
  }, [convId, phone]); // eslint-disable-line react-hooks/exhaustive-deps
  // Ô số trống lúc mở: một lần hỏi không kèm số
  const autoTried = useRef(false);
  useEffect(() => {
    if (!empty || autoTried.current) return undefined;
    autoTried.current = true;
    api<Res>(`/pk/conversation/conversations/${convId}/order/customer`)
      .then((r) => { if (r.found && r.phone) setFound(toCustomer(r, r.phone)); })
      .catch(() => undefined);
    return undefined;
  }, [convId, empty]);
  return found && (found.phone === phone || (empty && found.source !== 'input')) ? found : null;
}
