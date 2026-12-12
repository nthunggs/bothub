// Thẻ Bot và nguồn giá (tab Bot của Cài đặt bot): mỗi bot một thương hiệu, chọn Sapo hoặc POSCake. Khoá chỉ thay được, không xem lại.
import { Button, Input, Modal, Select } from 'antd';
import { Plus, Robot } from '@phosphor-icons/react';
import { useState } from 'react';
import { api, errMsg, useApi, type Loaded } from '../../api';
import { fmtDateTime } from '../../lib';
import type { Bot } from '../../types';
import { Field, useNotify } from './bot-kit';
import { CardLoad, SettingCard, StatePill } from './settings-kit';
import { OriginsModal } from './origins-modal';
import { briefText, UpsellModal, type UpsellBrief } from './upsell-modal';

const SOURCE_LABEL = { none: 'Chưa dùng', sapo: 'Sapo', poscake: 'POSCake' } as const;

export type BotsLoad = Loaded<{ bots: Bot[] }>;

/** Thẻ Bot và nguồn giá: mỗi bot một dòng, có kết quả kiểm nguồn giá gần nhất. */
export function BotsCard({ list }: { list: BotsLoad }) {
  const toast = useNotify();
  const [edit, setEdit] = useState<Bot | 'new' | null>(null);
  const [checking, setChecking] = useState<number | null>(null);
  const [origins, setOrigins] = useState<Bot | null>(null);
  const [upsell, setUpsell] = useState<Bot | null>(null);
  // Tóm tắt Up AOV theo bot; chỉ Quản trị đọc được, lỗi thì bỏ dòng này (các nút khác vẫn dùng bình thường)
  const briefs = useApi<{ bots: Record<string, UpsellBrief> }>('/upsell-settings/summary');
  const bots = list.data?.bots ?? [];
  const failed = bots.filter((b) => b.price_last_check_at && !b.price_last_check_ok).length;

  const check = async (b: Bot): Promise<void> => {
    setChecking(b.id);
    try {
      const r = await api<{ ok: boolean; note: string }>(`/bots/${b.id}/price-check`, { method: 'POST' });
      toast(`${b.name}: ${r.note}`, r.ok ? 'ok' : 'error');
      list.reload();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setChecking(null);
    }
  };

  return (
    <SettingCard
      id="bot-nguon-gia"
      icon={<Robot size={20} />}
      title="Bot và nguồn giá"
      state={list.data && (failed ? <StatePill tone="bad">{failed} bot lỗi nguồn giá</StatePill> : <StatePill tone={bots.length ? 'ok' : 'idle'}>{bots.length} bot</StatePill>)}
      desc="Mỗi bot là một thương hiệu, có sổ tay và nguồn giá, tồn kho riêng (Sapo hoặc POSCake). Khoá đã lưu không xem lại được, chỉ thay được."
      extra={<Button icon={<Plus size={16} />} onClick={() => setEdit('new')}>Thêm bot</Button>}
      flush={bots.length > 0}
    >
      <CardLoad s={list}>
        {() =>
          bots.length === 0 ? (
            <p className="pk-bot-sub">Chưa có bot nào. Bấm Thêm bot để tạo bot đầu tiên rồi viết sổ tay cho bot ở trang Sổ tay.</p>
          ) : (
            <div className="pk-bot-rows">
              {bots.map((b) => (
                <div key={b.id} className="pk-bot-row">
                  <div className="pk-bot-row-main">
                    <strong>{b.name}</strong>
                    <small className="pk-bot-muted">
                      Thương hiệu {b.brand} · Nguồn giá: {SOURCE_LABEL[b.price_source]}
                      {b.price_config.configured ? ` · khoá đã lưu ••••${b.price_config.last4 ?? ''}` : ''}
                    </small>
                    {b.price_last_check_at && (
                      <small className={b.price_last_check_ok ? 'pk-bot-ok' : 'pk-bot-bad'}>
                        Kiểm lúc {fmtDateTime(b.price_last_check_at)}: {b.price_last_check_ok ? 'đạt' : 'lỗi'} · {b.price_last_check_note}
                      </small>
                    )}
                    {(() => {
                      const t = briefText(briefs.data?.bots[String(b.id)]);
                      return briefs.data && <small className={t.tone === 'bad' ? 'pk-bot-bad' : t.tone === 'ok' ? 'pk-bot-ok' : 'pk-bot-muted'}>{t.text}</small>;
                    })()}
                  </div>
                  <div className="pk-bot-row-actions">
                    <Button size="small" disabled={b.price_source === 'none'} loading={checking === b.id} onClick={() => void check(b)}>
                      {checking === b.id ? 'Đang kiểm…' : 'Kiểm kết nối'}
                    </Button>
                    <Button size="small" onClick={() => setOrigins(b)}>Nguồn gốc hàng</Button>
                    <Button size="small" onClick={() => setUpsell(b)}>Up AOV</Button>
                    <Button size="small" onClick={() => setEdit(b)}>Sửa</Button>
                  </div>
                </div>
              ))}
            </div>
          )
        }
      </CardLoad>
      {origins && <OriginsModal bot={origins} onClose={() => setOrigins(null)} />}
      {upsell && <UpsellModal bot={upsell} onClose={() => setUpsell(null)} onChanged={briefs.reload} />}
      {edit && <BotModal bot={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); list.reload(); }} />}
    </SettingCard>
  );
}

function BotModal({ bot, onClose, onDone }: { bot: Bot | null; onClose: () => void; onDone: () => void }) {
  const toast = useNotify();
  const [name, setName] = useState(bot?.name ?? '');
  const [brand, setBrand] = useState(bot?.brand ?? '');
  const [source, setSource] = useState<Bot['price_source']>(bot?.price_source ?? 'none');
  const [f, setF] = useState({ store: '', apiKey: '', apiPassword: '', shopId: '' });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f, v: string): void => setF((o) => ({ ...o, [k]: v }));
  const keepKey = !!bot && bot.price_source === source && bot.price_config.configured;

  const config = (): Record<string, string> | undefined => {
    if (source === 'sapo') return { store: f.store, apiKey: f.apiKey, apiPassword: f.apiPassword };
    if (source === 'poscake') return { shopId: f.shopId, apiKey: f.apiKey };
    return undefined;
  };
  const anyKeyInput = source === 'sapo' ? !!(f.store || f.apiKey || f.apiPassword) : source === 'poscake' ? !!(f.shopId || f.apiKey) : false;
  const filled = source === 'sapo' ? !!(f.store && f.apiKey && f.apiPassword) : source === 'poscake' ? !!(f.shopId && f.apiKey) : true;
  const canSave = !!name.trim() && !!brand.trim() && (source === 'none' || (keepKey && !anyKeyInput) || filled);

  const submit = async (): Promise<void> => {
    setBusy(true);
    try {
      const body = { name, brand, price_source: source, price_config: keepKey && !anyKeyInput ? undefined : config() };
      if (bot) await api(`/bots/${bot.id}`, { method: 'PATCH', body });
      else await api('/bots', { method: 'POST', body });
      toast('Đã lưu bot');
      onDone();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const keepHint = keepKey ? 'Để trống nếu giữ nguyên' : undefined;
  const keyHolder = keepKey ? `Đã lưu ••••${bot?.price_config.last4 ?? ''}, để trống nếu giữ` : undefined;

  return (
    <Modal open centered className="pk-bot-modal" title={bot ? 'Sửa bot' : 'Thêm bot'} onCancel={onClose} destroyOnClose footer={<><Button onClick={onClose}>Huỷ</Button><Button type="primary" disabled={busy || !canSave} onClick={() => void submit()}>Lưu</Button></>}>
      <Field label="Tên bot"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ví dụ: Bot chăm sóc khách hàng" autoFocus /></Field>
      <Field label="Thương hiệu"><Input value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="Tên thương hiệu" /></Field>
      <Field label="Nguồn giá và tồn kho">
        <Select value={source} onChange={setSource} options={[{ value: 'none', label: 'Chưa dùng' }, { value: 'sapo', label: 'Sapo' }, { value: 'poscake', label: 'POSCake' }]} />
      </Field>
      {source === 'sapo' && (
        <>
          <Field label="Tên cửa hàng Sapo"><Input value={f.store} onChange={(e) => set('store', e.target.value)} placeholder={keepHint} /></Field>
          <Field label="Khoá API"><Input.Password autoComplete="off" value={f.apiKey} onChange={(e) => set('apiKey', e.target.value)} placeholder={keyHolder} /></Field>
          <Field label="Mật khẩu API"><Input.Password autoComplete="off" value={f.apiPassword} onChange={(e) => set('apiPassword', e.target.value)} placeholder={keepHint} /></Field>
        </>
      )}
      {source === 'poscake' && (
        <>
          <Field label="Mã shop POSCake"><Input value={f.shopId} onChange={(e) => set('shopId', e.target.value)} placeholder={keepHint} /></Field>
          <Field label="Khoá API"><Input.Password autoComplete="off" value={f.apiKey} onChange={(e) => set('apiKey', e.target.value)} placeholder={keyHolder} /></Field>
        </>
      )}
      {keepKey && <p className="pk-bot-muted" style={{ marginBottom: 16 }}>Khoá đã lưu không xem lại được. Muốn đổi thì nhập lại đủ các ô.</p>}
    </Modal>
  );
}
