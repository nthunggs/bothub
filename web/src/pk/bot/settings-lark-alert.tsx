// Thẻ Cảnh báo Lark (tab Cảnh báo và báo cáo): đang gửi bằng bot nào, cho ai; đổi người nhận hoặc bot nhóm, bật tắt từng loại cảnh báo, gửi tin thử.
import { Button, Input, Select } from 'antd';
import { BellRinging } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { Field, useNotify } from './bot-kit';
import { CardLoad, SaveBar, SettingCard, StatePill, ToggleRow } from './settings-kit';

type Route = 'direct' | 'webhook';

export interface View {
  bot: { configured: boolean; app_id: string | null; name: string | null };
  route: Route;
  recipient_user_id: number | null;
  recipient_name: string | null;
  recipient_set: boolean;
  recipients: { id: number; name: string }[];
  webhook_set: boolean;
  webhook_tail: string;
  server_watch: boolean;
  wait: boolean;
  wait_minutes: number;
  can_send: boolean;
}

interface Form {
  route: Route;
  recipient: number | null;
  /** Webhook mới dán vào; để trống = giữ cái đang lưu */
  webhook: string;
  serverWatch: boolean;
  wait: boolean;
}

const botLabel = (v: View): string => (v.bot.name ? `bot "${v.bot.name}"` : 'bot của app Lark botHub');

/** Một câu nói rõ tin cảnh báo đang đi đường nào, theo cài đặt đã lưu. */
export function sendingLine(v: View): string {
  if (v.route === 'webhook') return v.webhook_set ? `Bot của nhóm Lark (webhook kết thúc bằng ${v.webhook_tail}).` : 'Bot của nhóm Lark, nhưng chưa có webhook nên tin chưa gửi được.';
  if (!v.bot.configured) return 'Máy chủ chưa cấu hình app Lark nên chưa gửi tin riêng được.';
  const who = v.recipient_name ?? (v.recipient_set ? 'một người đặt sẵn trên máy chủ (không khớp người dùng nào trong botHub)' : null);
  const app = v.bot.app_id ? `, App ID ${v.bot.app_id}` : '';
  if (!who) return `Tin riêng từ ${botLabel(v)} (app Lark dùng để đăng nhập botHub${app}), nhưng chưa chọn người nhận.`;
  return `Tin riêng từ ${botLabel(v)} (app Lark dùng để đăng nhập botHub${app}) gửi cho ${who}.`;
}

/** Nguồn chung của tab: bản cảnh báo Lark mới nhất (sau lưu thì máy chủ trả bản mới). */
export function useLarkAlert() {
  const s = useApi<View>('/lark-alert');
  const [view, setView] = useState<View | null>(null);
  useEffect(() => {
    if (s.data) setView(s.data);
  }, [s.data]);
  return { s, view, setView };
}

const formOf = (v: View): Form => ({ route: v.route, recipient: v.recipient_user_id, webhook: '', serverWatch: v.server_watch, wait: v.wait });

/** Thẻ Cảnh báo Lark. `waitMinutes` là ngưỡng khách chờ đang lưu (thẻ Khách chờ nhân viên), để nhãn đúng ngay sau khi đổi số phút. */
export function LarkAlertCard({ lark, waitMinutes }: { lark: ReturnType<typeof useLarkAlert>; waitMinutes: number | null }) {
  const toast = useNotify();
  const { s, view, setView } = lark;
  const [f, setF] = useState<Form>({ route: 'direct', recipient: null, webhook: '', serverWatch: true, wait: false });
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    if (view) setF(formOf(view));
  }, [view]);

  const dirty = !!view && (f.route !== view.route || f.recipient !== view.recipient_user_id || f.webhook.trim() !== '' || f.serverWatch !== view.server_watch || f.wait !== view.wait);

  const save = async (): Promise<void> => {
    if (!view) return;
    const body: Record<string, unknown> = {};
    if (f.route !== view.route) body.route = f.route;
    if (f.recipient !== null && f.recipient !== view.recipient_user_id) body.recipient_user_id = f.recipient;
    if (f.webhook.trim()) body.webhook = f.webhook.trim();
    if (f.serverWatch !== view.server_watch) body.server_watch = f.serverWatch;
    if (f.wait !== view.wait) body.wait = f.wait;
    setBusy(true);
    try {
      setView(await api<View>('/lark-alert', { method: 'PUT', body }));
      toast('Đã lưu. Cảnh báo theo cài đặt mới trong vòng một phút');
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const test = async (): Promise<void> => {
    setTesting(true);
    try {
      const r = await api<{ ok: boolean }>('/lark-alert/test', { method: 'POST', body: {} });
      if (r.ok) toast('Lark đã nhận tin thử');
      else toast('Lark không nhận tin thử. Kiểm bot đã được bật trong app Lark và người nhận nằm trong phạm vi dùng app, hoặc webhook còn đúng', 'error');
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setTesting(false);
    }
  };

  const minutes = waitMinutes ?? view?.wait_minutes ?? 15;
  const on = view ? [view.server_watch, view.wait].filter(Boolean).length : 0;
  return (
    <SettingCard
      id="canh-bao-lark"
      icon={<BellRinging size={20} />}
      tone={view && !view.can_send ? 'bad' : 'info'}
      title="Cảnh báo Lark"
      state={view && (view.can_send ? <StatePill tone={on ? 'ok' : 'idle'}>{on ? `Đang báo ${on}/2 việc` : 'Đang tắt cả hai việc'}</StatePill> : <StatePill tone="bad">Chưa gửi được</StatePill>)}
      desc="Tin báo vận hành gửi qua Lark: gửi bằng bot nào, cho ai, và báo những việc gì. Có hiệu lực trong một phút, không cần khởi động lại."
      extra={<Button loading={testing} disabled={dirty || !view?.can_send} title={dirty ? 'Lưu trước rồi gửi tin thử' : undefined} onClick={() => void test()}>Gửi tin thử</Button>}
      footer={view && <SaveBar dirty={dirty} busy={busy} onSave={() => void save()} onReset={() => setF(formOf(view))} />}
    >
      <CardLoad s={s}>
        {() => view && (
          <>
            <div className="pk-bs-note"><span><b>Đang dùng:</b> {sendingLine(view)}</span></div>
            <div className="pk-bot-form-grid">
              <Field label="Gửi qua" hint="Tin riêng: bot nhắn thẳng cho một người. Bot của nhóm: tin vào một nhóm Lark, cả nhóm cùng thấy.">
                <Select<Route>
                  value={f.route}
                  onChange={(val) => setF((o) => ({ ...o, route: val }))}
                  options={[
                    { value: 'direct', label: `Tin riêng từ ${botLabel(view)}`, disabled: !view.bot.configured },
                    { value: 'webhook', label: 'Bot của một nhóm Lark (webhook)' },
                  ]}
                />
              </Field>
              {f.route === 'direct' ? (
                <Field label="Người nhận" hint="Chỉ chọn được người đã đăng nhập botHub bằng Lark. Người nhận phải nằm trong phạm vi dùng app của bot thì bot mới nhắn được.">
                  <Select<number>
                    value={f.recipient ?? undefined}
                    placeholder={view.recipient_set ? 'Đang dùng người đặt sẵn trên máy chủ' : 'Chọn người nhận'}
                    onChange={(val) => setF((o) => ({ ...o, recipient: val }))}
                    options={view.recipients.map((u) => ({ value: u.id, label: u.name }))}
                    showSearch
                    optionFilterProp="label"
                  />
                </Field>
              ) : (
                <Field label="Webhook của bot nhóm" hint="Trong nhóm Lark: Cài đặt nhóm → Bot → Thêm bot → Custom Bot, rồi chép Webhook URL dán vào đây. Địa chỉ được mã hoá khi lưu và không hiện lại.">
                  <Input.Password
                    autoComplete="off"
                    value={f.webhook}
                    placeholder={view.webhook_set ? `Đang lưu, kết thúc bằng ${view.webhook_tail}. Dán địa chỉ mới để đổi` : 'https://open.larksuite.com/open-apis/bot/v2/hook/…'}
                    onChange={(e) => setF((o) => ({ ...o, webhook: e.target.value }))}
                  />
                </Field>
              )}
            </div>
            <h4 className="pk-bs-subhead">Báo những việc gì</h4>
            <ToggleRow
              label="Máy chủ botHub không trả lời"
              hint="Máy chủ hỏng 3 lần kiểm liên tiếp (khoảng 90 giây) thì báo một tin, chạy lại bình thường thì báo một tin."
              checked={f.serverWatch}
              onChange={(val) => setF((o) => ({ ...o, serverWatch: val }))}
            />
            <ToggleRow
              label={`Khách chờ nhân viên quá ${minutes} phút`}
              hint="Mỗi hội thoại một tin kèm link mở thẳng, tối đa 5 tin mỗi phút, ngày đông có thể vài chục tin. Bật lên chỉ báo hội thoại quá ngưỡng từ lúc bật. Số phút sửa ở thẻ Khách chờ nhân viên; tắt ở đây thì hội thoại vẫn báo đỏ trong hộp thư."
              checked={f.wait}
              onChange={(val) => setF((o) => ({ ...o, wait: val }))}
            />
          </>
        )}
      </CardLoad>
    </SettingCard>
  );
}
