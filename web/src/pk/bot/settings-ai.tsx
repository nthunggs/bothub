// Thẻ Kết nối AI và Gói đăng ký qua 9router (Cài đặt › Agent AI). Thêm AI, đổi model, thay khoá đi qua hộp thoại.
import { Alert, AutoComplete, Button, Input, Modal, Select, Switch, Tag } from 'antd';
import { ArrowDown, ArrowUp, Cpu, Plugs, Plus } from '@phosphor-icons/react';
import { useState } from 'react';
import { api, ApiError, errMsg, useApi, type Loaded } from '../../api';
import { fmtDateTime, fmtVnd } from '../../lib';
import type { Provider } from '../../types';
import { ConfirmModal, Field, useNotify } from './bot-kit';
import { CardLoad, SettingCard, StatePill } from './settings-kit';

const PRESETS: { label: string; kind: Provider['kind']; base_url: string; model: string }[] = [
  { label: 'Claude API', kind: 'anthropic', base_url: '', model: 'claude-haiku-5-5' },
  { label: '9router', kind: 'openai_compatible', base_url: 'http://localhost:20128/v1', model: '' },
  { label: 'OpenAI API', kind: 'openai_compatible', base_url: 'https://api.openai.com/v1', model: '' },
  { label: 'Gemini API', kind: 'openai_compatible', base_url: 'https://generativelanguage.googleapis.com/v1beta/openai', model: '' },
];

/** Gốc trang 9router (https://host) từ địa chỉ đã lưu, kể cả khi lưu kèm đường /v1. Sai dạng thì null. */
export function routerOrigin(raw: string | undefined): string | null {
  if (!raw?.trim()) return null;
  try {
    return new URL(raw.trim()).origin;
  } catch {
    return null;
  }
}

/** Trang nối tài khoản trả theo tháng của từng loại trên 9router (đường dẫn lấy từ trang Providers của 9router) */
const OAUTH_LINKS: { label: string; path: string }[] = [
  { label: 'Nối ChatGPT', path: '/dashboard/providers/codex' },
  { label: 'Nối Claude', path: '/dashboard/providers/claude' },
  { label: 'Nối Gemini', path: '/dashboard/providers/gemini-cli' },
];

export type ProvidersLoad = Loaded<{ providers: Provider[] }>;

/** Thẻ Kết nối AI: danh sách theo thứ tự dự phòng, công tắc Dùng chỉ mở khi đã đạt bộ chấm. */
export function AiProvidersCard({ list }: { list: ProvidersLoad }) {
  const toast = useNotify();
  const [adding, setAdding] = useState(false);
  const [keyFor, setKeyFor] = useState<Provider | null>(null);
  const [modelFor, setModelFor] = useState<Provider | null>(null);
  const [removing, setRemoving] = useState<Provider | null>(null);
  const [evalHint, setEvalHint] = useState<string | null>(null);
  const providers = list.data?.providers ?? [];
  const using = providers.filter((p) => p.enabled).length;

  const act = async (fn: () => Promise<unknown>, okText?: string): Promise<void> => {
    try {
      await fn();
      if (okText) toast(okText);
      list.reload();
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  };

  const move = (i: number, dir: -1 | 1): void => {
    const ids = providers.map((p) => Number(p.id));
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    void act(() => api('/ai-providers/reorder', { method: 'POST', body: { ids } }));
  };

  const runEval = async (p: Provider): Promise<void> => {
    try {
      await api(`/ai-providers/${p.id}/eval`, { method: 'POST' });
    } catch (e) {
      if (e instanceof ApiError && typeof e.extra.command === 'string') setEvalHint(e.extra.command);
      else toast(errMsg(e), 'error');
    }
  };

  const ping = (p: Provider): Promise<void> =>
    act(async () => {
      const r = await api<{ ok: boolean; note: string }>(`/ai-providers/${p.id}/ping`, { method: 'POST' });
      toast(`${p.name}: ${r.note}`, r.ok ? 'ok' : 'error');
    });

  return (
    <SettingCard
      id="ket-noi-ai"
      icon={<Cpu size={20} />}
      tone={list.data && using === 0 ? 'bad' : 'info'}
      title="Kết nối AI"
      state={list.data && <StatePill tone={using ? 'ok' : 'bad'}>{using ? `${using}/${providers.length} AI đang dùng` : 'Chưa dùng AI nào'}</StatePill>}
      desc="Bot thử AI đầu danh sách trước, lỗi thì sang AI kế tiếp. Chỉ bật được AI đã đạt bộ chấm 100 câu (từ 90 điểm, 0 lỗi giá). Đổi model hoặc thay khoá thì AI tự tắt và cần chấm lại."
      extra={<Button icon={<Plus size={16} />} onClick={() => setAdding(true)}>Thêm AI</Button>}
      flush={providers.length > 0}
    >
      <CardLoad s={list}>
        {() =>
          providers.length === 0 ? (
            <p className="pk-bot-sub">Chưa có AI nào. Thêm Claude API hoặc 9router để bot có thể soạn câu trả lời.</p>
          ) : (
            <div className="pk-bot-rows">
              {providers.map((p, i) => {
                const passed = p.eval_score !== null && p.eval_score >= 90 && (p.eval_price_errors ?? 0) === 0;
                return (
                  <div key={p.id} className="pk-bot-provider">
                    <div className="pk-bot-provider-top">
                      <span className="pk-bot-order">{i + 1}</span>
                      <div className="pk-bot-provider-info">
                        <strong>{p.name}</strong>
                        <small className="pk-bot-muted pk-bot-num">{p.model}</small>
                        <small className="pk-bot-muted">
                          {p.has_key ? `Khoá đã lưu ••••${p.last4 ?? ''}` : 'Chưa có khoá'}
                          {p.monthly_budget_vnd ? ` · Hạn mức ${fmtVnd(p.monthly_budget_vnd)}/tháng` : ''}
                        </small>
                        <span>
                          {p.eval_score !== null ? (
                            <Tag color={passed ? 'green' : 'orange'} style={{ margin: 0 }}>
                              Chấm {p.eval_score} điểm, {p.eval_price_errors ?? 0} lỗi giá, ngày {fmtDateTime(p.eval_at)}
                            </Tag>
                          ) : (
                            <Tag style={{ margin: 0 }}>Chưa chấm</Tag>
                          )}
                        </span>
                      </div>
                      <div className="pk-bot-provider-use">
                        <span>Dùng</span>
                        <span title={!p.enabled && !p.can_enable ? 'Chạy bộ chấm và đạt từ 90 điểm, 0 lỗi giá mới bật được' : undefined}>
                          <Switch
                            checked={p.enabled}
                            aria-label={`Dùng ${p.name}`}
                            disabled={!p.enabled && !p.can_enable}
                            onChange={(v) => void act(() => api(`/ai-providers/${p.id}`, { method: 'PATCH', body: { enabled: v } }), v ? 'Đã bật AI này' : 'Đã tắt AI này')}
                          />
                        </span>
                      </div>
                    </div>
                    <div className="pk-bot-provider-actions">
                      <Button size="small" icon={<ArrowUp size={14} />} disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Đưa ${p.name} lên`}>Lên</Button>
                      <Button size="small" icon={<ArrowDown size={14} />} disabled={i === providers.length - 1} onClick={() => move(i, 1)} aria-label={`Đưa ${p.name} xuống`}>Xuống</Button>
                      <Button size="small" onClick={() => void ping(p)}>Kiểm kết nối</Button>
                      <Button size="small" onClick={() => void runEval(p)}>Chạy bộ chấm</Button>
                      <Button size="small" onClick={() => setModelFor(p)}>Đổi model</Button>
                      <Button size="small" onClick={() => setKeyFor(p)}>Thay khoá</Button>
                      <Button size="small" type="link" danger onClick={() => setRemoving(p)}>Gỡ</Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        }
      </CardLoad>

      {adding && <AddProviderModal onClose={() => setAdding(false)} onDone={() => { setAdding(false); list.reload(); }} />}
      {keyFor && <ReplaceKeyModal provider={keyFor} onClose={() => setKeyFor(null)} onDone={() => { setKeyFor(null); list.reload(); }} />}
      {modelFor && <ModelModal provider={modelFor} onClose={() => setModelFor(null)} onDone={() => { setModelFor(null); list.reload(); }} />}
      {removing && (
        <ConfirmModal title={`Gỡ ${removing.name}?`} confirmLabel="Gỡ" danger onCancel={() => setRemoving(null)} onConfirm={() => void act(() => api(`/ai-providers/${removing.id}`, { method: 'DELETE' }), 'Đã gỡ AI').then(() => setRemoving(null))}>
          <p>Bot không dùng AI này nữa. Lịch sử các lượt cũ vẫn giữ.</p>
        </ConfirmModal>
      )}
      {evalHint && (
        <Modal open centered className="pk-bot-modal" title="Chạy bộ chấm" onCancel={() => setEvalHint(null)} destroyOnClose footer={<Button type="primary" onClick={() => setEvalHint(null)}>Đã hiểu</Button>}>
          <p>Bộ chấm chạy trong terminal vì mất vài phút và tốn tiền AI. Chạy lệnh này trong thư mục dự án, xong quay lại đây tải lại trang để thấy điểm:</p>
          <pre className="pk-bot-code" style={{ marginBottom: 16 }}>{evalHint}</pre>
        </Modal>
      )}
    </SettingCard>
  );
}

/** Thẻ Gói đăng ký qua 9router: lưu địa chỉ trang 9router, rồi mở trang nối tài khoản trả theo tháng. */
export function RouterCard({ s }: { s: Loaded<{ settings: Record<string, unknown> }> }) {
  const toast = useNotify();
  const saved = typeof s.data?.settings.router_url === 'string' ? s.data.settings.router_url : '';
  const origin = routerOrigin(saved);
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const showInput = !origin || editing;

  const save = async (): Promise<void> => {
    setBusy(true);
    try {
      await api('/settings', { method: 'PUT', body: { router_url: url.trim() } });
      toast('Đã lưu địa chỉ 9router');
      setEditing(false);
      s.reload();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingCard
      id="goi-dang-ky"
      icon={<Plugs size={20} />}
      title="Gói đăng ký qua 9router"
      state={s.data && <StatePill tone={origin ? 'ok' : 'idle'}>{origin ? 'Đã có địa chỉ' : 'Chưa có địa chỉ'}</StatePill>}
      desc="Nối tài khoản ChatGPT, Claude hoặc Gemini đang trả tiền theo tháng qua trang nối của 9router, thay vì trả theo từng lượt. Địa chỉ này cũng được điền sẵn khi thêm AI loại 9router."
    >
      <CardLoad s={s} rows={2}>
        {() => (
          <>
            {origin && !editing && (
              <div className="pk-bs-note">
                <span>Trang 9router: <b>{origin}</b></span>
                <Button size="small" onClick={() => { setUrl(saved); setEditing(true); }}>Đổi địa chỉ</Button>
              </div>
            )}
            {showInput && (
              <div className="pk-bot-copy-row" style={{ marginBottom: 16 }}>
                <Input value={url} placeholder="Địa chỉ trang 9router, ví dụ https://ai.example.com" aria-label="Địa chỉ trang 9router" onChange={(e) => setUrl(e.target.value)} />
                {editing && <Button onClick={() => setEditing(false)}>Huỷ</Button>}
                <Button type="primary" loading={busy} disabled={!routerOrigin(url)} onClick={() => void save()}>Lưu địa chỉ</Button>
              </div>
            )}
            {origin && !editing && (
              <>
                <div className="pk-bot-actions" style={{ marginTop: 0 }}>
                  {OAUTH_LINKS.map((l) => (
                    <Button key={l.path} href={origin + l.path} target="_blank" rel="noopener noreferrer">{l.label}</Button>
                  ))}
                </div>
                <p className="pk-bot-sub" style={{ margin: '12px 0 16px' }}>
                  Nút mở trang của 9router (cần đăng nhập 9router). Ở đó bấm Add, đăng nhập tài khoản trả tiền rồi làm theo hướng dẫn trên trang.
                </p>
              </>
            )}
            <Alert type="warning" showIcon message="Dùng gói đăng ký cho bot có thể bị nhà cung cấp giới hạn tốc độ hoặc khoá tài khoản. Nên dùng một tài khoản riêng cho bot, không dùng tài khoản cá nhân của bạn." />
          </>
        )}
      </CardLoad>
    </SettingCard>
  );
}

function AddProviderModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useNotify();
  const [f, setF] = useState({ name: '', kind: 'openai_compatible' as Provider['kind'], base_url: '', model: '', api_key: '', budget: '' });
  // Đã chọn mẫu thì loại kết nối đã biết, ẩn ô Loại; tự nhập (không chọn mẫu) mới cần chọn
  const [preset, setPreset] = useState<string | null>(null);
  const settings = useApi<{ settings: { router_url?: string } }>('/settings');
  const router = routerOrigin(settings.data?.settings.router_url);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f, v: string): void => setF((o) => ({ ...o, [k]: v }));

  const submit = async (): Promise<void> => {
    setBusy(true);
    try {
      await api('/ai-providers', {
        method: 'POST',
        body: { name: f.name, kind: f.kind, base_url: f.kind === 'openai_compatible' ? f.base_url : null, model: f.model, api_key: f.api_key || undefined, monthly_budget_vnd: f.budget ? Number(f.budget) : null },
      });
      toast('Đã thêm AI, đang tắt cho tới khi đạt bộ chấm');
      onDone();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      centered
      className="pk-bot-modal"
      title="Thêm AI"
      onCancel={onClose}
      destroyOnClose
      footer={
        <>
          <Button onClick={onClose}>Huỷ</Button>
          <Button type="primary" disabled={busy || !f.name || !f.model || (f.kind === 'openai_compatible' && !f.base_url)} onClick={() => void submit()}>Thêm AI</Button>
        </>
      }
    >
      <div className="pk-bot-chips">
        {PRESETS.map((p) => (
          <Button
            key={p.label}
            size="small"
            shape="round"
            type={preset === p.label ? 'primary' : 'default'}
            onClick={() => {
              setPreset(p.label);
              // 9router: dùng địa chỉ 9router đã lưu ở mục Gói đăng ký (bot chạy trong Docker không gọi được localhost của máy)
              const base = p.label === '9router' && router ? `${router}/v1` : p.base_url;
              setF((o) => ({ ...o, name: p.label, kind: p.kind, base_url: base, model: p.model }));
            }}
          >
            {p.label}
          </Button>
        ))}
        <Button size="small" shape="round" type={preset === null ? 'primary' : 'default'} onClick={() => setPreset(null)}>Tự nhập</Button>
      </div>
      <Field label="Tên hiển thị"><Input value={f.name} onChange={(e) => set('name', e.target.value)} /></Field>
      {preset === null && (
        <Field label="Loại">
          <Select value={f.kind} onChange={(v) => set('kind', v)} options={[{ value: 'anthropic', label: 'Claude (Anthropic)' }, { value: 'openai_compatible', label: 'Kiểu OpenAI' }]} />
        </Field>
      )}
      {f.kind === 'openai_compatible' && <Field label="Địa chỉ kết nối"><Input value={f.base_url} onChange={(e) => set('base_url', e.target.value)} /></Field>}
      <Field label="Model"><Input value={f.model} onChange={(e) => set('model', e.target.value)} /></Field>
      <Field label="Khoá kết nối" hint="Lưu xong sẽ không xem lại được."><Input.Password autoComplete="off" value={f.api_key} onChange={(e) => set('api_key', e.target.value)} /></Field>
      <Field label="Hạn mức mỗi tháng (đ)" hint="Để trống nếu không giới hạn."><Input inputMode="numeric" value={f.budget} onChange={(e) => set('budget', e.target.value.replace(/\D/g, ''))} /></Field>
    </Modal>
  );
}

function ReplaceKeyModal({ provider, onClose, onDone }: { provider: Provider; onClose: () => void; onDone: () => void }) {
  const toast = useNotify();
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (): Promise<void> => {
    setBusy(true);
    try {
      await api(`/ai-providers/${provider.id}`, { method: 'PATCH', body: { api_key: key } });
      toast('Đã thay khoá. AI này cần chạy lại bộ chấm trước khi bật.');
      onDone();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open centered className="pk-bot-modal" title={`Thay khoá của ${provider.name}`} onCancel={onClose} destroyOnClose footer={<><Button onClick={onClose}>Huỷ</Button><Button type="primary" disabled={busy || key.length < 8} onClick={() => void submit()}>Thay khoá</Button></>}>
      <p className="pk-bot-muted">Khoá cũ không xem lại được. Sau khi thay, AI tự tắt và cần chạy lại bộ chấm.</p>
      <Field label="Khoá mới"><Input.Password autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} autoFocus /></Field>
    </Modal>
  );
}

function ModelModal({ provider, onClose, onDone }: { provider: Provider; onClose: () => void; onDone: () => void }) {
  const toast = useNotify();
  const [model, setModel] = useState(provider.model);
  const [busy, setBusy] = useState(false);
  const models = useApi<{ models: string[] }>(provider.kind === 'openai_compatible' ? `/ai-providers/${provider.id}/models` : null);
  const submit = async (): Promise<void> => {
    setBusy(true);
    try {
      await api(`/ai-providers/${provider.id}`, { method: 'PATCH', body: { model } });
      toast('Đã đổi model. AI này cần chạy lại bộ chấm trước khi bật.');
      onDone();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open centered className="pk-bot-modal" title={`Đổi model của ${provider.name}`} onCancel={onClose} destroyOnClose footer={<><Button onClick={onClose}>Huỷ</Button><Button type="primary" disabled={busy || !model.trim() || model === provider.model} onClick={() => void submit()}>Lưu</Button></>}>
      <Field label="Model" hint={models.error ? 'Chưa lấy được danh sách, gõ tên model bằng tay.' : models.loading ? 'Đang lấy danh sách model…' : undefined}>
        <AutoComplete value={model} onChange={setModel} options={(models.data?.models ?? []).map((m) => ({ value: m }))} filterOption={(input, o) => (o?.value ?? '').toLowerCase().includes(input.toLowerCase())} autoFocus style={{ width: '100%' }} />
      </Field>
    </Modal>
  );
}
