// Công cụ: quảng cáo TikTok, đánh dấu đã đọc toàn bộ, gắn thẻ hàng loạt, tác vụ trong hội thoại, làm mới xem trước link, chữ ký, tự sửa câu chữ, mẫu in tin nhắn.
import { App as AntApp, Alert, Button, Card, DatePicker, Form, Input, Modal, Popconfirm, Select, Switch } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errMsg, useApi } from '../../api';
import { ArrowsClockwise, CheckSquare, Checks, Eye, LinkSimple, ListChecks, PencilLine, Signature, TagSimple, TiktokLogo } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { bulkVisibilityText, fmtPostTime, type BulkVisibilityResult } from '../posts/posts-lib';
import type { PostsResponse } from '../posts/types';
import { MME_REF_RE, mmeLink } from './mme-link';
import { Group } from './option-row';
import { TextFixCard } from './text-fix-card';

/** Biểu tượng cột trái của từng nhóm (Pancake vẽ mỗi nhóm một biểu tượng 20). */
const TOOL_ICONS: Record<string, ReactNode> = {
  'Quảng cáo tin nhắn TikTok': <TiktokLogo size={20} />,
  'Đánh dấu đã đọc toàn bộ': <Checks size={20} />,
  'Ẩn và hiển thị bình luận': <Eye size={20} />,
  'Gắn thẻ hàng loạt': <TagSimple size={20} />,
  'Tác vụ trong hội thoại': <ListChecks size={20} />,
  'Refresh Preview URL': <ArrowsClockwise size={20} />,
  'Tạo đường dẫn m.me có nguồn truy cập': <LinkSimple size={20} />,
  'Bật chữ ký': <Signature size={20} />,
  'Phân tách nội dung tin nhắn và chữ ký bằng một dòng mới': <PencilLine size={20} />,
};

function OptionRow({ title, ...rest }: { title: string; desc?: ReactNode; control?: ReactNode; unsupported?: boolean; note?: ReactNode }) {
  return <Group icon={TOOL_ICONS[title] ?? <CheckSquare size={20} />} title={title} {...rest} />;
}
import { pageApi, useSettings } from './settings-context';
import type { Candidate, LabelItem, SignatureValue } from './types';

const PARAMS = ['[PAGE_NAME]', '[CUSTOMER_NAME]', '[PHONE_NUMBER]', '[ADDRESS]', '[TIME]', '[MESSAGE]', '[PAGE_LINK]'];
const SAMPLE: Record<string, string> = {
  '[PAGE_NAME]': 'Tên trang',
  '[CUSTOMER_NAME]': 'Khách hàng mẫu',
  '[PHONE_NUMBER]': '09xx xxx xxx',
  '[ADDRESS]': 'Địa chỉ mẫu',
  '[TIME]': '08:00 01/01/2026',
  '[MESSAGE]': 'Nội dung tin nhắn mẫu',
  '[PAGE_LINK]': 'https://…',
};

/** Thay tham số bằng dữ liệu mẫu để xem trước (không dùng dữ liệu khách thật). */
export function renderPrint(tpl: string): string {
  return PARAMS.reduce((t, p) => t.split(p).join(SAMPLE[p]!), tpl);
}

function MarkAllRead() {
  const { message } = AntApp.useApp();
  const { pageId, can } = useSettings();
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (kind: 'message' | 'comment' | 'all'): Promise<void> => {
    setBusy(kind);
    try {
      const r = await api<{ count: number }>(pageApi(pageId, '/tools/mark-all-read'), { method: 'POST', body: { kind } });
      message.success(`Đã đánh dấu đã đọc ${r.count} hội thoại`);
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setBusy(null);
    }
  };
  const btn = (kind: 'message' | 'comment' | 'all', text: string) => (
    <Popconfirm key={kind} title={`Đánh dấu đã đọc toàn bộ (${text.toLowerCase()})?`} description="Không hoàn tác được. Áp dụng cho cả đội: mọi tài khoản cùng hết chưa đọc, kể cả tin nhắn chưa ai trả lời." okText="Đánh dấu" cancelText="Không" onConfirm={() => void run(kind)}>
      <Button loading={busy === kind} disabled={!can()}>{text}</Button>
    </Popconfirm>
  );
  return <OptionRow title="Đánh dấu đã đọc toàn bộ" desc="Cho cả đội trên trang này" control={<span style={{ display: 'flex', gap: 6 }}>{btn('message', 'Tin nhắn')}{btn('comment', 'Bình luận')}{btn('all', 'Tất cả')}</span>} />;
}

/** Ẩn hoặc hiện lại hàng loạt bình luận khách của một bài (Facebook, Instagram). */
function CommentVisibilityModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { message } = AntApp.useApp();
  const { pageId } = useSettings();
  const posts = useApi<PostsResponse>(open ? `/pk/posts?page_ids=${pageId}&sort=latest&type=all&limit=100` : null);
  const [ref, setRef] = useState<string | undefined>();
  const [busy, setBusy] = useState<'hide' | 'show' | null>(null);
  const run = async (action: 'hide' | 'show'): Promise<void> => {
    if (!ref) return;
    setBusy(action);
    try {
      const r = await api<BulkVisibilityResult>(pageApi(pageId, '/tools/comment-visibility'), { method: 'POST', body: { post_ref: ref, action } });
      message.info(bulkVisibilityText(action, r));
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setBusy(null);
    }
  };
  const options = (posts.data?.items ?? []).map((p) => ({
    value: p.post_ref,
    label: `${fmtPostTime(p.last_at)} · ${p.comment_count} bình luận${p.topic ? ` · ${p.topic}` : ''} · ${p.post_ref}`,
  }));
  return (
    <Modal open={open} title="Ẩn và hiển thị bình luận theo bài viết" onCancel={onClose} footer={<Button onClick={onClose}>Đóng</Button>} width={560} destroyOnHidden>
      <div className="pk-set-row-desc" style={{ marginBottom: 8 }}>Chọn bài (100 bài có bình luận gần nhất). Mỗi lượt xử lý tối đa 200 bình luận, mới nhất trước.</div>
      <Select
        style={{ width: '100%' }}
        showSearch
        optionFilterProp="label"
        placeholder={posts.loading ? 'Đang tải danh sách bài…' : 'Chọn bài viết'}
        notFoundContent={posts.error ?? 'Gian này chưa có bài nào có bình luận'}
        value={ref}
        onChange={setRef}
        options={options}
      />
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <Popconfirm title="Ẩn mọi bình luận khách đã có của bài này?" description="Người bình luận và bạn bè họ vẫn thấy, người khác không thấy." okText="Ẩn" cancelText="Không" disabled={!ref} onConfirm={() => void run('hide')}>
          <Button disabled={!ref} loading={busy === 'hide'}>Ẩn bình luận đã có</Button>
        </Popconfirm>
        <Button disabled={!ref} loading={busy === 'show'} onClick={() => void run('show')}>Hiện lại bình luận đã ẩn</Button>
      </div>
      <div className="pk-set-row-note" style={{ marginTop: 10 }}>Chỉ hiện lại được bình luận do botHub ẩn. Muốn tự ẩn bình luận mới: Cài đặt chung › Tự động ẩn bình luận, hoặc menu của từng bài ở mục Bài viết.</div>
    </Modal>
  );
}

/** Tạo đường dẫn m.me có nguồn truy cập: khách bấm rồi nhắn thì hội thoại ghi nguồn này ở mục Nguồn. */
function MmeLinkModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { message } = AntApp.useApp();
  const { bundle } = useSettings();
  const [ref, setRef] = useState('');
  const valid = MME_REF_RE.test(ref);
  const link = valid && bundle.m_me_page_id ? mmeLink(bundle.m_me_page_id, ref) : '';
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(link);
      message.success('Đã chép đường dẫn');
    } catch {
      message.error('Không chép được, hãy chọn và chép tay');
    }
  };
  return (
    <Modal open={open} title="Tạo đường dẫn m.me có nguồn truy cập" onCancel={onClose} footer={<Button onClick={onClose}>Đóng</Button>} width={520} destroyOnHidden>
      <label className="pk-set-field-label" htmlFor="pk-mme-ref">Nguồn truy cập</label>
      <Input id="pk-mme-ref" className="pk-set-field" maxLength={100} placeholder="vd: tiktok-bio, qr-quay-xa-dan, zalo-oa" value={ref} status={ref && !valid ? 'error' : undefined} onChange={(e) => setRef(e.target.value.trim())} autoFocus />
      {ref && !valid && <div className="pk-set-row-desc" style={{ color: '#ff4d4f' }}>Chỉ dùng chữ không dấu, số và các dấu - _ = .</div>}
      <label className="pk-set-field-label" htmlFor="pk-mme-link">Đường dẫn</label>
      <div style={{ display: 'flex', gap: 8 }}>
        <Input id="pk-mme-link" className="pk-set-field" readOnly value={link} placeholder="Nhập nguồn truy cập để tạo đường dẫn" onFocus={(e) => e.target.select()} />
        <Button type="primary" disabled={!link} onClick={() => void copy()}>Chép</Button>
      </div>
      <div className="pk-set-row-note" style={{ marginTop: 10 }}>Khách bấm đường dẫn rồi nhắn cho trang thì hội thoại ghi "Đường dẫn m.me: {ref || 'nguồn'}" ở mục Nguồn. Mỗi nơi đặt link nên dùng một nguồn riêng để biết khách đến từ đâu.</div>
    </Modal>
  );
}

const FACEBOOK_SCRAPE_TEXT: Record<string, string> = {
  ok: 'Facebook đã được nhờ quét lại link.',
  denied: 'Facebook chưa cho quét lại (token trang thiếu quyền). Bản xem trước trong botHub vẫn đã làm mới.',
  failed: 'Facebook chưa quét lại được lúc này. Bản xem trước trong botHub vẫn đã làm mới.',
};

/** Làm mới bản xem trước của một link: xoá bản botHub đã nhớ, đọc lại, và nhờ Facebook quét lại nếu gian nối Meta. */
function RefreshPreviewModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { message } = AntApp.useApp();
  const { pageId } = useSettings();
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ preview: { title: string; description: string; site: string; image: string | null }; facebook: string } | null>(null);
  const run = async (): Promise<void> => {
    setBusy(true);
    setResult(null);
    try {
      setResult(await api(pageApi(pageId, '/tools/refresh-preview'), { method: 'POST', body: { url: url.trim() } }));
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} title="Làm mới xem trước link" onCancel={onClose} footer={<Button onClick={onClose}>Đóng</Button>} width={520} destroyOnHidden>
      <label className="pk-set-field-label" htmlFor="pk-refresh-url">Link cần làm mới</label>
      <div style={{ display: 'flex', gap: 8 }}>
        <Input id="pk-refresh-url" className="pk-set-field" maxLength={2000} placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} onPressEnter={() => url.trim() && void run()} autoFocus />
        <Button type="primary" loading={busy} disabled={!url.trim()} onClick={() => void run()}>Làm mới</Button>
      </div>
      {result && (
        <div style={{ marginTop: 12 }}>
          <Alert type="success" showIcon message={result.preview.title} description={<>{result.preview.site}{result.preview.description ? ` · ${result.preview.description}` : ''}</>} />
          {result.preview.image && <img src={result.preview.image} alt="" style={{ maxWidth: '100%', maxHeight: 160, marginTop: 8, borderRadius: 6 }} />}
          {FACEBOOK_SCRAPE_TEXT[result.facebook] && <div className="pk-set-row-desc" style={{ marginTop: 8 }}>{FACEBOOK_SCRAPE_TEXT[result.facebook]}</div>}
        </div>
      )}
      <div className="pk-set-row-note" style={{ marginTop: 10 }}>Dùng khi trang đã đổi tiêu đề hoặc ảnh mà thẻ xem trước trong hộp thư còn hiện bản cũ. Chỉ nhận link https công khai. Mỗi người tối đa 10 lần mỗi phút.</div>
    </Modal>
  );
}

/** Quảng cáo tin nhắn TikTok: tình trạng kết nối (quản lý ở trang Kết nối, mục Quảng cáo). */
function TiktokAdsRow() {
  const { pageId } = useSettings();
  const st = useApi<{ connected: boolean; ok: boolean | null }>(pageApi(pageId, '/tools/tiktok-ads'));
  const connected = st.data?.connected === true;
  const desc = st.loading ? 'Đang kiểm tra kết nối…' : st.error ? 'Chưa đọc được tình trạng kết nối' : !connected ? 'Chưa kết nối tài khoản quảng cáo TikTok' : st.data?.ok === false ? 'Đã kết nối nhưng lần kiểm gần nhất báo lỗi' : 'Đã kết nối tài khoản quảng cáo TikTok';
  return <OptionRow title="Quảng cáo tin nhắn TikTok" desc={desc} control={<Link to="/connect?kenh=quang-cao"><Button>{connected ? 'Quản lý kết nối' : 'Kết nối'}</Button></Link>} />;
}

function BulkLabelModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { message } = AntApp.useApp();
  const { pageId } = useSettings();
  const labels = useApi<{ labels: LabelItem[] }>(open ? pageApi(pageId, '/labels') : null);
  const rot = useApi<{ candidates: Candidate[] }>(open ? pageApi(pageId, '/rotation') : null);
  const [labelId, setLabelId] = useState<number | null>(null);
  const [range, setRange] = useState<[string, string] | null>(null);
  const [assignee, setAssignee] = useState<number | undefined>();
  const [hasLabel, setHasLabel] = useState<number | undefined>();
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ matched: number; tagged: number; skipped: number } | null>(null);
  const active = (labels.data?.labels ?? []).filter((l) => !l.archived_at);
  const body = (dry: boolean) => ({ label_id: labelId, from: range?.[0], to: range?.[1], assignee_user_id: assignee, has_label_id: hasLabel, dry_run: dry });
  useEffect(() => setPreview(null), [labelId, range, assignee, hasLabel]);
  const go = async (dry: boolean): Promise<void> => {
    setBusy(true);
    try {
      const r = await api<{ matched: number; tagged: number; skipped: number }>(pageApi(pageId, '/tools/bulk-label'), { method: 'POST', body: body(dry) });
      if (dry) setPreview(r);
      else {
        message.success(`Đã gắn thẻ cho ${r.tagged} hội thoại${r.skipped ? `, bỏ qua ${r.skipped}` : ''}`);
        onClose();
      }
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} destroyOnClose title="Gắn thẻ hàng loạt" onCancel={onClose} width={520} footer={[
      <Button key="x" onClick={onClose}>Đóng</Button>,
      <Button key="c" loading={busy} disabled={!labelId} onClick={() => void go(true)}>Đếm hội thoại</Button>,
      <Popconfirm key="ok" title={`Gắn thẻ cho ${preview?.tagged ?? 0} hội thoại?`} description="Thao tác này không vào thống kê thẻ." okText="Gắn thẻ" cancelText="Không" disabled={!preview || preview.tagged === 0} onConfirm={() => void go(false)}>
        <Button type="primary" loading={busy} disabled={!preview || preview.tagged === 0}>Gắn thẻ</Button>
      </Popconfirm>,
    ]}>
      <Form layout="vertical">
        <Form.Item label="Thẻ cần gắn"><Select placeholder="Chọn thẻ" value={labelId ?? undefined} onChange={setLabelId} options={active.map((l) => ({ value: l.id, label: l.name }))} /></Form.Item>
        <Form.Item label="Tin gần nhất trong khoảng thời gian"><DatePicker.RangePicker showTime style={{ width: '100%' }} onChange={(v) => setRange(v?.[0] && v[1] ? [v[0].toISOString(), v[1].toISOString()] : null)} /></Form.Item>
        <Form.Item label="Nhân viên phụ trách"><Select allowClear placeholder="Tất cả" value={assignee} onChange={setAssignee} options={[{ value: 0, label: 'Chưa ai phụ trách' }, ...(rot.data?.candidates ?? []).map((c) => ({ value: c.id, label: c.display_name }))]} /></Form.Item>
        <Form.Item label="Chỉ hội thoại đang có thẻ"><Select allowClear placeholder="Tất cả" value={hasLabel} onChange={setHasLabel} options={active.map((l) => ({ value: l.id, label: l.name }))} /></Form.Item>
      </Form>
      {preview && <Alert type="info" showIcon message={`Khớp ${preview.matched} hội thoại: sẽ gắn ${preview.tagged}, bỏ qua ${preview.skipped} (đã có thẻ này hoặc đủ số thẻ tối đa).`} />}
    </Modal>
  );
}

function SignatureCard() {
  const { bundle, save, can } = useSettings();
  const cur = bundle.values.signature;
  const [sig, setSig] = useState<SignatureValue>(cur);
  const [saving, setSaving] = useState(false);
  useEffect(() => setSig(cur), [cur]);
  const dirty = JSON.stringify(sig) !== JSON.stringify(cur);
  const editable = can('signature');
  return (
    <Card className="pk-set-card" title="Chữ ký" variant="borderless">
      <OptionRow title="Bật chữ ký" desc="Chung cho cả trang, tối đa 150 ký tự" note="Chữ ký được lưu; việc tự nối vào tin gửi cần sửa file chung." control={<Switch checked={sig.enabled} disabled={!editable} onChange={(v) => setSig({ ...sig, enabled: v })} />} />
      <OptionRow title="Phân tách nội dung tin nhắn và chữ ký bằng một dòng mới" control={<Switch checked={sig.newline} disabled={!editable} onChange={(v) => setSig({ ...sig, newline: v })} />} />
      <div style={{ padding: '8px 0' }}>
        <Input.TextArea rows={2} maxLength={150} showCount disabled={!editable} value={sig.text} placeholder="Nội dung chữ ký" onChange={(e) => setSig({ ...sig, text: e.target.value })} />
      </div>
      <div className="pk-set-row-desc">Xem trước:</div>
      <div className="pk-set-hr" style={{ whiteSpace: 'pre-wrap' }}>{`Nội dung tin nhắn${sig.enabled && sig.text ? `${sig.newline ? '\n' : ' '}${sig.text}` : ''}`}</div>
      <div style={{ textAlign: 'right', paddingBottom: 8 }}>
        <Button type="primary" disabled={!editable || !dirty} loading={saving} onClick={async () => { setSaving(true); await save({ signature: { ...sig, text: sig.text.trim() } }); setSaving(false); }}>Lưu</Button>
      </div>
    </Card>
  );
}

function PrintCard() {
  const { bundle, save, can } = useSettings();
  const cur = bundle.values.print_template.text;
  const [text, setText] = useState(cur);
  const [saving, setSaving] = useState(false);
  const area = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => setText(cur), [cur]);
  const editable = can('print_template');
  const insert = (p: string): void => {
    const el = area.current;
    const a = el?.selectionStart ?? text.length;
    const b = el?.selectionEnd ?? a;
    setText(text.slice(0, a) + p + text.slice(b));
  };
  const reset = 'Khôi phục mặc định';
  return (
    <Card className="pk-set-card" title="Mẫu in tin nhắn" variant="borderless">
      <div className="pk-set-row-desc" style={{ padding: '8px 0 4px' }}>Kéo thả hoặc bấm tham số vào mẫu:</div>
      <div>{PARAMS.map((p) => <span key={p} className="pk-set-chip" draggable={editable} onDragStart={(e) => e.dataTransfer.setData('text/plain', p)} onClick={() => editable && insert(p)}>{p}</span>)}</div>
      <div className="pk-set-print" style={{ marginTop: 8 }}>
        <Input.TextArea ref={(r) => { area.current = r?.resizableTextArea?.textArea ?? null; }} rows={9} maxLength={1000} disabled={!editable} value={text} onChange={(e) => setText(e.target.value)} />
        <div className="pk-set-paper" aria-label="Xem trước khổ 58mm">{renderPrint(text)}</div>
      </div>
      <div style={{ textAlign: 'right', padding: '8px 0', display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <Button disabled={!editable} onClick={() => setText('[PAGE_NAME]\n[CUSTOMER_NAME] - [PHONE_NUMBER]\n[ADDRESS]\n[TIME]\n[MESSAGE]\n[PAGE_LINK]')}>{reset}</Button>
        <Button type="primary" disabled={!editable || text === cur} loading={saving} onClick={async () => { setSaving(true); await save({ print_template: { text } }); setSaving(false); }}>Lưu thay đổi</Button>
      </div>
    </Card>
  );
}

export function ToolsSection() {
  const { bundle, save, can } = useSettings();
  const [bulk, setBulk] = useState(false);
  const [visibility, setVisibility] = useState(false);
  const [mme, setMme] = useState(false);
  const [refresh, setRefresh] = useState(false);
  const isMeta = bundle.page.platform === 'facebook' || bundle.page.platform === 'instagram';
  return (
    <>
      <Card className="pk-set-card" title="Quảng cáo tin nhắn TikTok" variant="borderless">
        <TiktokAdsRow />
      </Card>
      <Card className="pk-set-card" title="Chức năng" variant="borderless">
        <MarkAllRead />
        <OptionRow title="Ẩn và hiển thị bình luận" desc={isMeta ? 'Hàng loạt theo bài viết' : 'Hàng loạt theo bài viết. Chỉ dùng cho gian Facebook, Instagram.'} control={<Button disabled={!can() || !isMeta} onClick={() => setVisibility(true)}>Thực hiện</Button>} />
        <OptionRow title="Gắn thẻ hàng loạt" desc="Lọc theo thời gian, nhân viên, thẻ hiện tại. Không vào thống kê thẻ." control={<Button disabled={!can()} onClick={() => setBulk(true)}>Cài đặt</Button>} />
        <OptionRow
          title="Tác vụ trong hội thoại"
          desc="Đánh dấu hội thoại đã xử lý xong hoặc cần xử lý tiếp; bật thì danh sách hội thoại có thêm bộ lọc theo trạng thái tác vụ."
          control={<Select style={{ width: 81 }} disabled={!can('conversation_tasks')} value={bundle.values.conversation_tasks ? 'on' : 'off'} options={[{ value: 'off', label: 'Tắt' }, { value: 'on', label: 'Bật' }]} onChange={(v) => void save({ conversation_tasks: v === 'on' })} />}
        />
      </Card>
      <PrintCard />
      <Card className="pk-set-card" title="Kết nối" variant="borderless">
        <OptionRow title="Refresh Preview URL" desc="Làm mới bản xem trước của một link khi trang đã đổi tiêu đề hoặc ảnh" control={<Button disabled={!can()} onClick={() => setRefresh(true)}>Làm mới</Button>} />
        <OptionRow title="Tạo đường dẫn m.me có nguồn truy cập" desc={bundle.m_me_page_id ? 'Đặt ở bio, mã QR, bài viết để biết khách nhắn đến từ đâu' : 'Chỉ dùng cho gian Facebook đã nối Meta'} control={<Button disabled={!bundle.m_me_page_id} onClick={() => setMme(true)}>Tạo</Button>} />
      </Card>
      <SignatureCard />
      <TextFixCard />
      <BulkLabelModal open={bulk} onClose={() => setBulk(false)} />
      <CommentVisibilityModal open={visibility} onClose={() => setVisibility(false)} />
      <MmeLinkModal open={mme} onClose={() => setMme(false)} />
      <RefreshPreviewModal open={refresh} onClose={() => setRefresh(false)} />
    </>
  );
}
