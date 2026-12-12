// Cài đặt chung: thông báo và hội thoại, tính năng tự động, chăm sóc chéo kênh, đồng bộ hệ sinh thái, giờ làm việc, ảnh và tệp trên máy chủ, giới hạn IP.
import { App as AntApp, Alert, Button, Card, Input, Modal, Select, Table } from 'antd';
import { At, BellSimpleRinging, Cake, ChatsCircle, EyeSlash, Images, MetaLogo, Plus, ShieldCheck, Sticker, ThumbsUp, Trash } from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errMsg, useApi } from '../../api';
import { scopePath, usePageScope } from '../page-scope';
import type { PagesResponse } from '../../types';
import { Group, OptionRow, SelectOpt, SwitchOpt } from './option-row';
import { GoogleReviewCard } from './google-review-card';
import { LarkForwardCard } from './lark-forward-card';
import { RetentionCard } from './retention-card';
import { StaffFilesCard } from './staff-files-card';
import { pageApi, useSettings } from './settings-context';
import type { IpEntry, SettingValues, WorkDay } from './types';
import { WorkHoursGrid } from './work-hours-grid';

const TIMEZONES: string[] = (() => {
  try {
    return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf('timeZone');
  } catch {
    return ['Asia/Ho_Chi_Minh', 'Asia/Bangkok', 'Asia/Singapore', 'Asia/Tokyo', 'UTC'];
  }
})();

const SPAM_KEYWORDS_MAX = 50;
const SPAM_KEYWORD_MAX_LENGTH = 40;

const SPAM_DOMAINS_MAX = 20;
const SPAM_DOMAIN_MAX_LENGTH = 60;

/** Tên miền người dùng gõ về dạng lưu: chữ thường, bỏ http(s)://, www., đường dẫn. Không phải tên miền thì null. Giống hàm cùng tên ở máy chủ. */
function normalizeDomain(raw: string): string | null {
  const host = raw.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/:?#].*$/, '').replace(/\.$/, '');
  return /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(host) ? host : null;
}

/** Ô danh sách chữ của phần spam: gõ một mục rồi Enter (hoặc dấu phẩy); lưu khi đổi. `clean` trả mục đã chuẩn hoá, hoặc null nếu mục không hợp lệ. */
function SpamListRow({ k, title, desc, placeholder, max, maxLength, unit, clean }: { k: 'spam_keywords' | 'spam_allowed_domains'; title: string; desc: string; placeholder: string; max: number; maxLength: number; unit: string; clean: (raw: string) => string | null }) {
  const { bundle, save, can } = useSettings();
  const { message } = AntApp.useApp();
  const server = bundle.values[k];
  const [val, setVal] = useState<string[]>(server);
  useEffect(() => setVal(server), [server]);
  const onChange = async (next: string[]): Promise<void> => {
    const items = next.map((v) => v.trim()).filter(Boolean).map(clean);
    if (items.some((v) => v === null)) return void message.warning(`Có ${unit} không hợp lệ`);
    const list = [...new Set(items as string[])];
    if (list.some((v) => v.length > maxLength)) return void message.warning(`Mỗi ${unit} tối đa ${maxLength} ký tự`);
    if (list.length > max) return void message.warning(`Tối đa ${max} ${unit}`);
    setVal(list);
    if (!(await save({ [k]: list }))) setVal(server);
  };
  return (
    <OptionRow
      indent
      title={title}
      desc={desc}
      control={<Select mode="tags" style={{ width: 320 }} tokenSeparators={[',']} open={false} value={val} disabled={!can(k)} placeholder={placeholder} onChange={(v) => void onChange(v)} />}
    />
  );
}

function WorkHoursCard() {
  const { bundle, save, can } = useSettings();
  const [tz, setTz] = useState(bundle.values.timezone);
  const [hours, setHours] = useState<(WorkDay | null)[]>(bundle.values.work_hours);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setTz(bundle.values.timezone);
    setHours(bundle.values.work_hours);
  }, [bundle.values.timezone, bundle.values.work_hours]);
  const dirty = tz !== bundle.values.timezone || JSON.stringify(hours) !== JSON.stringify(bundle.values.work_hours);
  const editable = can('work_hours');
  return (
    <Card className="pk-set-card" title="Thời gian làm việc trong ngày" variant="borderless">
      <OptionRow
        title="Múi giờ của trang"
        control={<Select showSearch style={{ width: 240 }} value={tz} disabled={!editable} options={TIMEZONES.map((z) => ({ value: z, label: z }))} onChange={setTz} />}
      />
      <WorkHoursGrid value={hours} onChange={setHours} disabled={!editable} />
      <div style={{ textAlign: 'right', paddingBottom: 8 }}>
        <Button
          type="primary"
          disabled={!editable || !dirty}
          loading={saving}
          onClick={async () => {
            setSaving(true);
            await save({ timezone: tz, work_hours: hours });
            setSaving(false);
          }}
        >
          Lưu
        </Button>
      </div>
    </Card>
  );
}

function IpModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { message } = AntApp.useApp();
  const { bundle, pageId, can, reload } = useSettings();
  const [rows, setRows] = useState<IpEntry[]>(bundle.ip_allowlist);
  const [ip, setIp] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const isAdmin = bundle.role === 'admin';
  useEffect(() => {
    if (open) setRows(bundle.ip_allowlist);
  }, [open, bundle.ip_allowlist]);
  const add = (): void => {
    const v = ip.trim();
    if (!v) return;
    if (rows.some((r) => r.ip.toLowerCase() === v.toLowerCase())) return void message.warning('Địa chỉ IP này đã có trong danh sách');
    setRows([...rows, { ip: v, note: note.trim(), by: null, at: '' }]);
    setIp('');
    setNote('');
  };
  const commit = async (): Promise<void> => {
    setSaving(true);
    try {
      await api(pageApi(pageId, '/ip-allowlist'), { method: 'PUT', body: { entries: rows.map((r) => ({ ip: r.ip, note: r.note })) } });
      message.success('Đã lưu danh sách IP');
      reload();
      onClose();
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal open={open} title="IP được phép truy cập" onCancel={onClose} onOk={() => void commit()} okText="Lưu" cancelText="Đóng" confirmLoading={saving} okButtonProps={{ disabled: !isAdmin || !can() }} width={640}>
      <Alert type="info" showIcon message="Chưa hỗ trợ: danh sách được lưu nhưng chưa chặn truy cập theo IP." style={{ marginBottom: 12 }} />
      {!isAdmin && <Alert type="info" showIcon message="Chỉ Quản trị sửa được danh sách IP." style={{ marginBottom: 12 }} />}
      {rows.length === 0 && <Alert type="warning" showIcon message="Danh sách trống: mọi địa chỉ IP đều được truy cập." style={{ marginBottom: 12 }} />}
      {rows.length === 1 && isAdmin && <Alert type="warning" showIcon message="Xoá IP cuối cùng thì mọi địa chỉ IP đều được truy cập." style={{ marginBottom: 12 }} />}
      <Table<IpEntry>
        size="small"
        rowKey="ip"
        pagination={false}
        dataSource={rows}
        locale={{ emptyText: 'Chưa có địa chỉ IP nào' }}
        columns={[
          { title: 'IP', dataIndex: 'ip', width: 150 },
          { title: 'Tên gợi nhớ', dataIndex: 'note' },
          { title: 'Người cập nhật', dataIndex: 'by', width: 130, render: (v: string | null) => v ?? '' },
          { title: 'Cập nhật lúc', dataIndex: 'at', width: 130, render: (v: string) => (v ? new Date(v).toLocaleString('vi-VN') : '') },
          { title: '', width: 40, render: (_: unknown, r) => isAdmin && <Button type="text" size="small" aria-label="Xoá IP" icon={<Trash size={15} />} onClick={() => setRows(rows.filter((x) => x.ip !== r.ip))} /> },
        ]}
      />
      {isAdmin && (
        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
          <Input size="small" placeholder="IP hoặc dải IP (vd 1.2.3.4, 10.0.0.0/24)" value={ip} onChange={(e) => setIp(e.target.value)} onPressEnter={add} />
          <Input size="small" placeholder="Tên gợi nhớ" value={note} onChange={(e) => setNote(e.target.value)} onPressEnter={add} />
          <Button size="small" icon={<Plus size={14} />} onClick={add}>Thêm IP</Button>
        </div>
      )}
      <div className="pk-set-row-note" style={{ marginTop: 10 }}>Tối đa 100 địa chỉ. Danh sách được lưu; việc chặn thật ở máy chủ cần sửa file chung.</div>
    </Modal>
  );
}

export function GeneralSection() {
  const { bundle, save, can } = useSettings();
  const scope = usePageScope();
  const [ipOpen, setIpOpen] = useState(false);
  const pages = useApi<PagesResponse>('/pages');
  const all = useMemo(() => (pages.data?.groups ?? []).flatMap((g) => g.pages), [pages.data]);
  const pageOptions = (kw: string) => [{ value: 0, label: 'Chưa chọn' }, ...all.filter((p) => p.platform.includes(kw)).map((p) => ({ value: p.id, label: p.name }))];
  const v = bundle.values;
  const setNullable = (k: 'cross_zalo_page' | 'cross_whatsapp_page', val: number): void => void save({ [k]: val === 0 ? null : val } as Partial<SettingValues>);
  const [email, setEmail] = useState(v.cross_email_box ?? '');
  useEffect(() => setEmail(v.cross_email_box ?? ''), [v.cross_email_box]);
  return (
    <>
      <Card className="pk-set-card" title="Thông báo và hội thoại" variant="borderless">
        <Group icon={<BellSimpleRinging size={20} />} title="Âm thanh và thông báo">
          <SwitchOpt k="notify_browser" title="Thông báo qua trình duyệt khi có tin nhắn mới hoặc bình luận mới" />
          <SelectOpt k="notify_sound" title="Phát âm thanh khi có hội thoại mới" options={[{ value: 'default', label: 'Mặc định' }, { value: 'bell', label: 'Chuông' }, { value: 'pop', label: 'Bong bóng' }, { value: 'off', label: 'Tắt' }]} />
        </Group>
        <Group icon={<ChatsCircle size={20} />} title="Hội thoại">
          <SwitchOpt k="push_unread_top" title="Đẩy những hội thoại chưa đọc lên đầu danh sách hội thoại" />
          <SelectOpt k="enter_twice_next_unread" title="Chuyển nhanh sang tin nhắn chưa đọc kế tiếp trong danh sách" desc="Nhấn Enter 2 lần" options={[{ value: 'off', label: 'Tắt' }, { value: 'enter_twice', label: 'Enter 2 lần' }]} />
          <SwitchOpt k="human_agent_reply" title="Nhân viên trả lời trong 7 ngày (thẻ Human Agent của Meta)" desc="Chỉ áp dụng cho tin nhân viên tự gõ trên Messenger và Instagram. Bot, gửi hàng loạt và nhắn riêng tự động vẫn theo hạn 24 giờ. App Meta phải được duyệt quyền Human Agent thì Meta mới nhận tin; chưa duyệt thì tin quá 24 giờ vẫn bị từ chối." />
        </Group>
        <Group icon={<Images size={20} />} title="Cách gửi tin nhắn chứa nhiều ảnh">
          <SelectOpt k="image_group_send" title="Gộp các ảnh thành một nhóm rồi gửi tới người nhận" desc="Chỉ áp dụng cho tin nhắn Messenger, tối đa 30 ảnh mỗi tin. Kênh khác vẫn gửi từng ảnh." options={[{ value: 'group', label: 'Gửi nhóm ảnh' }, { value: 'single', label: 'Gửi từng ảnh' }]} />
        </Group>
      </Card>

      <Card className="pk-set-card" title="Tính năng tự động" variant="borderless">
        <Group icon={<EyeSlash size={20} />} title="Tự động ẩn bình luận">
          <SelectOpt k="auto_hide_comments" title="Ẩn bình luận các bài viết (Ngoại trừ những bình luận được cấu hình ở mục Bài viết)" options={[{ value: 'off', label: 'Tắt' }, { value: 'with_phone', label: 'Có số điện thoại' }, { value: 'without_phone', label: 'Không có số điện thoại' }, { value: 'all', label: 'Tất cả' }]} />
          <SelectOpt k="auto_unhide_after" title="Bình luận đã ẩn đi trên sẽ được hiển thị lại ở tất cả bài viết sau" options={[{ value: 'never', label: 'Không hiện lại' }, { value: '1d', label: '1 ngày' }, { value: '3d', label: '3 ngày' }, { value: '7d', label: '7 ngày' }]} />
          <SwitchOpt k="hide_spam_comments" title="Ẩn tất cả các bình luận Spam" desc="Ẩn bình luận có link ra ngoài, chứa từ khoá bên dưới, hoặc cùng một người đăng nguyên văn từ 3 lần trong 24 giờ. Bình luận vẫn vào hộp thư; Quản trị hiện lại được." />
          <SpamListRow k="spam_keywords" title="Từ khoá bình luận spam" desc="Bình luận chứa một trong các cụm này sẽ bị ẩn khi công tắc trên đang bật. Không phân biệt hoa thường và dấu." placeholder="Gõ cụm từ rồi nhấn Enter" max={SPAM_KEYWORDS_MAX} maxLength={SPAM_KEYWORD_MAX_LENGTH} unit="từ khoá" clean={(v) => v} />
          <SpamListRow k="spam_allowed_domains" title="Tên miền không tính là spam" desc="Link tới các tên miền này (ví dụ web bán hàng của cửa hàng) không bị ẩn. Link Facebook, Instagram, Messenger luôn được giữ." placeholder="tencuahang.vn rồi nhấn Enter" max={SPAM_DOMAINS_MAX} maxLength={SPAM_DOMAIN_MAX_LENGTH} unit="tên miền" clean={normalizeDomain} />
        </Group>
        <SwitchOpt icon={<At size={20} />} k="skip_tag_friend_comment" title="Tự động bỏ qua bình luận tag bạn bè" desc="Bình luận Facebook chỉ gồm tên người được tag (kèm biểu tượng cảm xúc cũng tính) vẫn được lưu, nhưng không tính chưa đọc, không chuyển nhân viên và không kích hoạt nhắn riêng. Chưa áp dụng cho Instagram." />
        <SwitchOpt icon={<Sticker size={20} />} k="skip_sticker" title="Tự động bỏ qua tin nhắn mới là sticker" desc="Khi bật, sticker không đổi trạng thái đã xem và không được chia trong xoay vòng." />
        <SwitchOpt icon={<Cake size={20} />} k="auto_save_birthday" title="Tự động lưu ngày sinh" />
        {(bundle.page.platform === 'facebook' || bundle.page.platform === 'instagram') && (
          <Group icon={<ThumbsUp size={20} />} title={<>Tự nhắn riêng, trả lời và thích bình luận: cài ở trang <Link to={scopePath(scope, 'post')}>Bài viết</Link> › Mẫu chung</>} />
        )}
        <Group icon={<MetaLogo size={20} />} title="Gửi sự kiện cho Meta để tối ưu quảng cáo">
          <SwitchOpt k="meta_event_lead" title="Sự kiện Lead" />
          <SwitchOpt k="meta_event_purchase" title="Sự kiện Mua hàng" />
        </Group>
      </Card>

      {bundle.page.platform === 'google' && <GoogleReviewCard />}
      {(bundle.page.platform === 'whatsapp' || bundle.page.platform === 'whatsapp_qr') && <LarkForwardCard />}

      <Card className="pk-set-card" title="Chăm sóc chéo kênh" variant="borderless">
        <OptionRow title="Trang Zalo" desc="Dùng để liên hệ khách qua số điện thoại" unsupported control={<Select style={{ width: 200 }} value={v.cross_zalo_page ?? 0} options={pageOptions('zalo')} disabled={!can('cross_zalo_page')} onChange={(x) => setNullable('cross_zalo_page', x)} />} />
        <OptionRow title="Trang WhatsApp" desc="Dùng để liên hệ khách qua số điện thoại" unsupported control={<Select style={{ width: 200 }} value={v.cross_whatsapp_page ?? 0} options={pageOptions('whatsapp')} disabled={!can('cross_whatsapp_page')} onChange={(x) => setNullable('cross_whatsapp_page', x)} />} />
        <OptionRow
          title="Hộp thư email"
          desc="Dùng để liên hệ khách qua email"
          unsupported
          control={<Input style={{ width: 200 }} maxLength={120} value={email} disabled={!can('cross_email_box')} placeholder="Chưa chọn" onChange={(e) => setEmail(e.target.value)} onBlur={() => email.trim() !== (v.cross_email_box ?? '') && void save({ cross_email_box: email.trim() || null })} />}
        />
      </Card>

      <WorkHoursCard />

      <RetentionCard />

      <StaffFilesCard />

      <Card className="pk-set-card" title="Cài đặt khác" variant="borderless">
        <Group
          icon={<ShieldCheck size={20} />}
          title="Giới hạn IP truy cập"
          desc={bundle.ip_allowlist.length ? `${bundle.ip_allowlist.length} địa chỉ được phép` : 'Chưa giới hạn'}
          control={<Button onClick={() => setIpOpen(true)}>Thiết lập</Button>}
        />
        <div className="pk-set-row-note">Danh sách được lưu; việc chặn thật ở máy chủ cần sửa file chung.</div>
      </Card>
      <IpModal open={ipOpen} onClose={() => setIpOpen(false)} />
    </>
  );
}
