// Thẻ "Thành phần và hướng dẫn sử dụng" (Cài đặt bot › Bot): bot có được trả lời khách bằng bảng thành phần, hướng dẫn sử dụng không,
// và lấy ở Nguồn Data nào: đúng một cửa hàng, Sapo hoặc Shopify (nối ở trang Kết nối). Nút AI soạn trả lời của nhân viên luôn dùng nguồn này.
import { Select } from 'antd';
import { Flask } from '@phosphor-icons/react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errMsg, useApi } from '../../api';
import { useUser } from '../../auth';
import { Field, useNotify } from './bot-kit';
import type { SettingsLoad } from './settings-behavior';
import { CardLoad, SettingCard, StatePill, ToggleRow } from './settings-kit';

interface FactsSettings { bot_enabled: boolean; sapo_connection_id: number | null; shopify_connection_id: number | null }

const read = (raw: unknown): FactsSettings => {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const shopify = typeof o.shopify_connection_id === 'number' ? o.shopify_connection_id : null;
  // Chỉ một nguồn: đã có cửa hàng Shopify thì không tính cửa hàng Sapo (giống cách máy chủ đọc)
  return { bot_enabled: o.bot_enabled === true, sapo_connection_id: shopify === null && typeof o.sapo_connection_id === 'number' ? o.sapo_connection_id : null, shopify_connection_id: shopify };
};

/** Giá trị ô chọn Nguồn Data: "bot" = Sapo của bot đang trả lời, "sapo:<mã>" hoặc "shopify:<mã>" = một kết nối cụ thể */
const OF_BOT = 'bot';
const valueOf = (v: FactsSettings): string => (v.shopify_connection_id ? `shopify:${v.shopify_connection_id}` : v.sapo_connection_id ? `sapo:${v.sapo_connection_id}` : OF_BOT);
const sourceOf = (value: string): Pick<FactsSettings, 'sapo_connection_id' | 'shopify_connection_id'> => {
  const [kind, id] = value.split(':');
  const n = Number(id);
  return { sapo_connection_id: kind === 'sapo' && n > 0 ? n : null, shopify_connection_id: kind === 'shopify' && n > 0 ? n : null };
};

export function ProductFactsCard({ s }: { s: SettingsLoad }) {
  const toast = useNotify();
  const isAdmin = useUser().role === 'admin';
  const conns = useApi<{ sapo: { id: number; name: string; store: string }[]; shopify?: { id: number; name: string; domain: string }[] }>(isAdmin ? '/data-connections' : null);
  const [busy, setBusy] = useState(false);
  const cur = read(s.data?.settings.product_facts);
  // Bấm là lưu ngay, như các công tắc khác của trang
  const save = async (next: FactsSettings, okText: string): Promise<void> => {
    setBusy(true);
    try {
      await api('/settings', { method: 'PUT', body: { product_facts: next } });
      toast(okText);
      s.reload();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const list = conns.data?.sapo ?? [];
  const shops = conns.data?.shopify ?? [];
  const value = valueOf(cur);
  // Kết nối đã chọn nhưng không còn: vẫn hiện để Quản trị thấy và chọn lại
  const lost = conns.data && ((cur.shopify_connection_id && !shops.some((c) => c.id === cur.shopify_connection_id)) || (cur.sapo_connection_id && !list.some((c) => c.id === cur.sapo_connection_id)));
  const options = [
    { label: 'Sapo', options: [{ value: OF_BOT, label: 'Sapo của bot đang trả lời' }, ...list.map((c) => ({ value: `sapo:${c.id}`, label: `${c.name} (${c.store})` }))] },
    ...(shops.length ? [{ label: 'Shopify', options: shops.map((c) => ({ value: `shopify:${c.id}`, label: `${c.name} (${c.domain})` })) }] : []),
    ...(lost ? [{ label: 'Không còn', options: [{ value, label: 'Kết nối đã chọn không còn, bot đang không có nguồn này' }] }] : []),
  ];
  return (
    <SettingCard
      id="thanh-phan-cach-dung"
      icon={<Flask size={20} />}
      title="Thành phần và hướng dẫn sử dụng"
      state={s.data && <StatePill tone={cur.bot_enabled ? 'ok' : 'idle'}>{cur.bot_enabled ? 'Bot đang dùng' : 'Bot chưa dùng'}</StatePill>}
      desc="Khi khách hỏi thành phần, bảng dinh dưỡng hoặc cách dùng, bot lấy thông tin từ mô tả sản phẩm của cửa hàng chọn ở Nguồn Data."
    >
      <CardLoad s={s} rows={3}>
        {() => (
          <div className="pk-bot-form-grid">
            <div style={{ gridColumn: '1 / -1' }}>
              <ToggleRow
                label="Bot tự trả lời khách bằng thành phần, hướng dẫn sử dụng"
                hint="Bật: bot trả lời theo mô tả sản phẩm; mô tả không có thì tra sổ tay, sau cùng mới dùng kiến thức chung và nói rõ đó là thông tin chung. Số liệu riêng của sản phẩm mà mô tả chưa ghi thì chuyển nhân viên. Tắt: bot chỉ theo sổ tay. Bấm là lưu ngay."
                checked={cur.bot_enabled}
                disabled={!isAdmin || busy}
                title={isAdmin ? undefined : 'Chỉ Quản trị đổi được'}
                onChange={(val) => void save({ ...cur, bot_enabled: val }, val ? 'Đã bật: bot trả lời thành phần, hướng dẫn sử dụng theo mô tả sản phẩm' : 'Đã tắt: bot không dùng thành phần, hướng dẫn sử dụng trong mô tả')}
              />
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <Field
                label="Nguồn Data"
                hint="Bot chỉ lấy ở một cửa hàng. Thêm cửa hàng ở mục Kết nối."
              >
                <Select
                  value={value}
                  options={options}
                  loading={conns.loading}
                  disabled={!isAdmin || busy}
                  aria-label="Nguồn Data của thành phần, hướng dẫn sử dụng"
                  onChange={(v: string) => void save({ ...cur, ...sourceOf(v) }, v.startsWith('shopify:') ? 'Đã chọn cửa hàng Shopify làm Nguồn Data' : 'Đã chọn cửa hàng Sapo làm Nguồn Data')}
                />
              </Field>
            </div>
            {isAdmin && conns.data && shops.length === 0 && (
              <p className="pk-bot-muted" style={{ gridColumn: '1 / -1', margin: 0 }}>
                Chưa có kết nối Shopify nào. Thêm ở <Link to="/connect?kenh=shopify">Kết nối › Shopify</Link>, rồi quay lại chọn ở ô trên.
              </p>
            )}
          </div>
        )}
      </CardLoad>
    </SettingCard>
  );
}
