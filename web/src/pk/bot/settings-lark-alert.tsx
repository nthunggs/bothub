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
  review_webhook_set: boolean;
  review_webhook_tail: string;
  review_chat_set: boolean;
  review_chat_name: string | null;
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
  /** Webhook mới của nhóm nhận cảnh báo đánh giá; để trống = giữ cái đang lưu */
  reviewWebhook: string;
  /** Nhóm mới chọn (bot của app nhắn vào); null = giữ nhóm đang lưu */
  reviewChat: string | null;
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

const formOf = (v: View): Form => ({ route: v.route, recipient: v.recipient_user_id, webhook: '', reviewWebhook: '', reviewChat: null, serverWatch: v.server_watch, wait: v.wait });

/** Thẻ Cảnh báo Lark. `waitMinutes` là ngưỡng khách chờ đang lưu (thẻ Khách chờ nhân viên), để nhãn đúng ngay sau khi đổi số phút. */
export function LarkAlertCard({ lark, waitMinutes }: { lark: ReturnType<typeof useLarkAlert>; waitMinutes: number | null }) {
  const toast = useNotify();
  const { s, view, setView } = lark;
  const [f, setF] = useState<Form>({ route: 'direct', recipient: null, webhook: '', reviewWebhook: '', reviewChat: null, serverWatch: true, wait: false });
  // Các nhóm Lark mà bot của app đang ở (để chọn nhóm quản lý nhận cảnh báo đánh giá)
  const chats = useApi<{ chats: { id: string; name: string }[]; error: string | null }>('/lark-alert/chats');
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    if (view) setF(formOf(view));
  }, [view]);

  const dirty = !!view && (f.route !== view.route || f.recipient !== view.recipient_user_id || f.webhook.trim() !== '' || f.reviewWebhook.trim() !== '' || f.reviewChat !== null || f.serverWatch !== view.server_watch || f.wait !== view.wait);

  const save = async (): Promise<void> => {
    if (!view) return;
    const body: Record<string, unknown> = {};
    if (f.route !== view.route) body.route = f.route;
    if (f.recipient !== null && f.recipient !== view.recipient_user_id) body.recipient_user_id = f.recipient;
    if (f.webhook.trim()) body.webhook = f.webhook.trim();
    if (f.reviewWebhook.trim()) body.review_webhook = f.reviewWebhook.trim();
    if (f.reviewChat !== null) body.review_chat_id = f.reviewChat;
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

  const testReviewGroup = async (): Promise<void> => {
    setTesting(true);
    try {
      const r = await api<{ ok: boolean }>('/lark-alert/test', { method: 'POST', body: { target: 'review_group' } });
      if (r.ok) toast('Nhóm đã nhận tin thử');
      else toast('Nhóm không nhận tin thử. Kiểm webhook còn đúng và bot chưa bị gỡ khỏi nhóm', 'error');
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setTesting(false);
    }
  };

  const clearReviewGroup = async (which: 'review_webhook' | 'review_chat_id'): Promise<void> => {
    setBusy(true);
    try {
      setView(await api<View>('/lark-alert', { method: 'PUT', body: { [which]: '' } }));
      toast(which === 'review_chat_id' ? 'Bot của app thôi gửi cảnh báo đánh giá vào nhóm' : 'Đã bỏ webhook của nhóm nhận cảnh báo đánh giá');
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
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
            <h4 className="pk-bs-subhead">Đánh giá cần xử lý</h4>
            <div className="pk-bs-note"><span>Nhóm quản lý nhận mọi tin về đánh giá ở mức "báo gấp" của các gian (bật và chọn người nhận riêng ở Cài đặt gian → Xử lý đánh giá Google). Chọn một trong hai cách dưới đây.</span></div>
            <div className="pk-bot-form-grid">
              <Field
                label={`Nhóm có ${botLabel(view)}`}
                hint="Thêm bot này vào nhóm Lark (Cài đặt nhóm → Bot → Thêm bot), rồi chọn nhóm ở đây. Không cần tạo bot riêng cho nhóm."
              >
                <Select<string>
                  value={f.reviewChat ?? undefined}
                  placeholder={view.review_chat_set ? `Đang gửi vào: ${view.review_chat_name}` : 'Chọn nhóm bot đang ở'}
                  onChange={(val) => setF((o) => ({ ...o, reviewChat: val }))}
                  options={(chats.data?.chats ?? []).map((g) => ({ value: g.id, label: g.name }))}
                  loading={chats.loading} disabled={!view.bot.configured}
                  notFoundContent={chats.data?.error ?? 'Bot chưa ở trong nhóm nào'}
                  showSearch optionFilterProp="label"
                />
                {chats.data?.error && <div className="pk-set-row-desc" style={{ marginTop: 4 }}>{chats.data.error}</div>}
              </Field>
              <Field
                label="Hoặc bot riêng của nhóm (webhook)"
                hint="Trong nhóm Lark: Cài đặt nhóm → Bot → Thêm bot → Custom Bot, rồi chép Webhook URL dán vào đây. Địa chỉ được mã hoá khi lưu và không hiện lại."
              >
                <Input.Password
                  autoComplete="off"
                  value={f.reviewWebhook}
                  placeholder={view.review_webhook_set ? `Đang lưu, kết thúc bằng ${view.review_webhook_tail}. Dán địa chỉ mới để đổi` : 'https://open.larksuite.com/open-apis/bot/v2/hook/…'}
                  onChange={(e) => setF((o) => ({ ...o, reviewWebhook: e.target.value }))}
                />
              </Field>
              {(view.review_webhook_set || view.review_chat_set) && (
                <Field label="Nhóm đang lưu" hint="Gửi một tin thử vào nhóm, hoặc bỏ để thôi gửi.">
                  <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <Button loading={testing} disabled={dirty} title={dirty ? 'Lưu trước rồi gửi tin thử' : undefined} onClick={() => void testReviewGroup()}>Gửi tin thử vào nhóm</Button>
                    {view.review_chat_set && <Button danger disabled={busy} onClick={() => void clearReviewGroup('review_chat_id')}>Bỏ nhóm của bot</Button>}
                    {view.review_webhook_set && <Button danger disabled={busy} onClick={() => void clearReviewGroup('review_webhook')}>Bỏ webhook</Button>}
                  </span>
                </Field>
              )}
            </div>
          </>
        )}
      </CardLoad>
    </SettingCard>
  );
}
