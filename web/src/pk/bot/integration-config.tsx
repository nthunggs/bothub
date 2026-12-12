// Khối "Cấu hình" của từng tích hợp ở Connect (chỉ Quản trị): app Meta, dịch vụ cầu nối Shopee/TikTok/Zalo, app Lark.
// Máy chủ trả mô tả từng ô; ô bí mật không bao giờ có giá trị, để trống khi sửa là giữ nguyên. Lưu xong dùng ngay.
import { Alert, Button, Input, Popconfirm, Select } from 'antd';
import { useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { useNotify } from './bot-kit';

export type IntegrationId = 'meta' | 'threads' | 'shopee' | 'tiktok' | 'zalo' | 'lark' | 'hub' | 'operator';

export interface IntegrationField {
  key: string;
  label: string;
  hint: string | null;
  placeholder: string | null;
  secret: boolean;
  required: boolean;
  kind: 'text' | 'url' | 'select';
  options: { value: string; label: string }[] | null;
  value: string | null;
  has_value: boolean;
}

export interface Integration {
  id: IntegrationId;
  title: string;
  source: 'ui' | 'env' | null;
  configured: boolean;
  env_configured: boolean;
  saved_at: string | null;
  saved_by: string | null;
  fields: IntegrationField[];
}

export interface IntegrationsResponse {
  integrations: Integration[];
  endpoints: Record<string, string>;
}

/** Danh sách cấu hình và địa chỉ của botHub; chỉ Quản trị gọi được (vai khác truyền enabled=false). */
export function useIntegrations(enabled: boolean) {
  return useApi<IntegrationsResponse>(enabled ? '/integrations' : null);
}

const fmtTime = (iso: string): string => new Date(iso).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' });

export function IntegrationConfig({ item, onChanged }: { item: Integration; onChanged: () => void }) {
  const toast = useNotify();
  const [editing, setEditing] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const fromUi = item.source === 'ui';

  const start = (): void => {
    // Ô không bí mật điền sẵn giá trị đang dùng (mã nhận diện đã che thì để trống, ghi gợi ý "Đang dùng …" để nhập lại); ô bí mật luôn trống
    const init: Record<string, string> = {};
    for (const f of item.fields) init[f.key] = f.kind === 'select' ? f.value ?? f.options?.[0]?.value ?? '' : !f.secret && f.value && !f.value.includes('…') ? f.value : '';
    setValues(init);
    setEditing(true);
  };
  const cancel = (): void => {
    setEditing(false);
    setValues({});
  };
  const done = (msg: string): void => {
    cancel();
    toast(msg);
    onChanged();
  };
  const save = (): void => {
    setBusy(true);
    api(`/integrations/${item.id}`, { method: 'PUT', body: { values } })
      .then(() => done('Đã lưu cấu hình, có hiệu lực ngay'))
      .catch((e: unknown) => toast(errMsg(e), 'error'))
      .finally(() => setBusy(false));
  };
  const remove = (): void => {
    setBusy(true);
    api(`/integrations/${item.id}`, { method: 'DELETE' })
      .then(() => done('Đã xoá cấu hình trên giao diện'))
      .catch((e: unknown) => toast(errMsg(e), 'error'))
      .finally(() => setBusy(false));
  };

  const sourceText = fromUi
    ? `Nhập trên giao diện${item.saved_by ? ` bởi ${item.saved_by}` : ''}${item.saved_at ? ` lúc ${fmtTime(item.saved_at)}` : ''}`
    : 'Cấu hình máy chủ';
  // Bảng giá trị đang dùng: ô thường hiện giá trị, ô bí mật chỉ báo đã lưu hay chưa
  const shown = item.fields
    .filter((f) => (f.secret ? f.has_value : f.value))
    .map((f) => ({ key: f.key, label: f.label, value: f.secret ? 'Đã lưu' : f.kind === 'select' ? f.options?.find((o) => o.value === f.value)?.label ?? f.value ?? '' : f.value ?? '' }));
  // Lần đầu (chưa có gì trên giao diện) phải nhập đủ ô bắt buộc, kể cả ô bí mật; sửa thì ô bí mật để trống là giữ nguyên
  const missing = item.fields.some((f) => f.required && !(values[f.key] ?? '').trim() && !(f.secret && fromUi && f.has_value));

  return (
    <div className="pk-int">
      <div className="pk-int-head">
        <b>{item.title}</b>
        {!editing && <Button onClick={start}>{item.configured ? 'Sửa cấu hình' : 'Nhập cấu hình'}</Button>}
      </div>
      {!editing && (
        item.configured ? (
          <dl className="pk-int-table">
            <div><dt>Nguồn</dt><dd>{sourceText}</dd></div>
            {shown.map((f) => <div key={f.key}><dt>{f.label}</dt><dd className="pk-bot-num">{f.value}</dd></div>)}
          </dl>
        ) : <p className="pk-bot-muted" style={{ margin: 0 }}>Chưa cấu hình. Bấm Nhập cấu hình, xem các bước ở tab Hướng dẫn.</p>
      )}
      {editing && (
        <div className="pk-g-oauth-form">
          <div className="pk-int-grid">
            {item.fields.map((f) => (
              <label key={f.key} className="pk-int-field">
                <span className="pk-int-label">{f.label}{f.required ? ' *' : ''}</span>
                {f.kind === 'select' ? (
                  <Select value={values[f.key] ?? ''} options={f.options ?? []} onChange={(v: string) => setValues((s) => ({ ...s, [f.key]: v }))} aria-label={f.label} />
                ) : f.secret ? (
                  <Input.Password
                    value={values[f.key] ?? ''}
                    autoComplete="new-password"
                    visibilityToggle={false}
                    placeholder={f.has_value ? (fromUi ? 'Đã lưu. Để trống nếu không đổi' : 'Máy chủ đang có khoá. Lưu trên giao diện thì nhập lại khoá') : f.placeholder ?? ''}
                    aria-label={f.label}
                    onChange={(e) => setValues((s) => ({ ...s, [f.key]: e.target.value }))}
                  />
                ) : (
                  <Input value={values[f.key] ?? ''} autoComplete="off" placeholder={f.value && f.value.includes('…') ? `Đang dùng ${f.value}` : f.placeholder ?? ''} aria-label={f.label} onChange={(e) => setValues((s) => ({ ...s, [f.key]: e.target.value }))} />
                )}
                {f.hint && <small className="pk-bot-muted">{f.hint}</small>}
              </label>
            ))}
          </div>
          <div className="pk-bot-copy-row">
            <Button type="primary" loading={busy} disabled={missing} onClick={save}>Lưu</Button>
            <Button disabled={busy} onClick={cancel}>Thôi</Button>
            {fromUi && (
              <Popconfirm
                title="Xoá cấu hình trên giao diện?"
                description={item.env_configured ? 'Sau khi xoá, botHub dùng cấu hình của máy chủ.' : 'Sau khi xoá, tích hợp này ngừng hoạt động tới khi nhập lại.'}
                okText="Xoá"
                cancelText="Thôi"
                onConfirm={remove}
              >
                <Button type="link" danger disabled={busy} style={{ marginLeft: 'auto' }}>Xoá cấu hình</Button>
              </Popconfirm>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Nền tảng dùng chung cấu hình với nền tảng khác: một khung chỉ chỗ sửa, bấm để mở. */
export function SharedConfigNote({ item, where, onOpen }: { item: Integration | undefined; where: string; onOpen?: () => void }) {
  if (!item) return null;
  return (
    <div className="pk-int-shared">
      <span>Dùng chung cấu hình với {where}{item.configured ? '. Sửa một chỗ, áp cho cả hai.' : ' (chưa cấu hình).'}</span>
      {onOpen && <Button onClick={onOpen}>Mở cấu hình {where}</Button>}
    </div>
  );
}

/** Lỗi tải cấu hình hiện gọn trong trang. */
export function IntegrationsError({ error }: { error: string | null }) {
  return error ? <Alert type="error" showIcon style={{ marginBottom: 8 }} message={error} /> : null;
}
