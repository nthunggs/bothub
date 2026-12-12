// Hỗ trợ trả lời: bảng mẫu trả lời nhanh, hộp "Thêm mẫu", chủ đề (tên, màu, kéo thả), gửi ngay khi chọn, thông tin nhân viên.
import { App as AntApp, Button, Card, ColorPicker, Dropdown, Form, Input, Modal, Popconfirm, Select, Table, Tabs, Tooltip } from 'antd';
import { ArrowsDownUp, BracketsCurly, CaretDown, DotsSixVertical, Folders, IdentificationCard, Image, Info, Lightning, MagnifyingGlass, Paperclip, Plus, Trash, Tray, X } from '@phosphor-icons/react';
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { api, errMsg, useApi } from '../../api';
import { FILE_ACCEPT, fmtSize, IMAGE_ACCEPT } from '../conversation/attachments';
import { MAX_QUICK_REPLY_FILES, uploadQuickReplyFile, type QuickReplyFile } from './quick-reply-files';
import { Group, SwitchOpt } from './option-row';
import { pageApi, useSettings } from './settings-context';
import { reorder } from './reorder';
import { PickedProducts, ProductButton, ProductPicker, productButtonBlock, storeInfoPath, type QuickReplyProduct, type StoreInfo } from './quick-reply-products';
import type { ReplyItem, TopicItem } from './types';

const VARS = ['#{FULL_NAME}', '#{STAFF_NAME}', '#{PAGE_NAME}', '#{STAFF_INFO}'];
export const GROUP_OPTIONS = [
  { value: 'shopee', label: 'Shopee' },
  { value: 'tiktok', label: 'TikTok Seller' },
  { value: 'facebook', label: 'Facebook' },
  { value: 'instagram', label: 'Instagram' },
  { value: 'zalo_oa', label: 'Zalo OA' },
  { value: 'zalo_personal', label: 'Nick Zalo cá nhân' },
];
const PRESETS = ['#1677ff', '#13c2c2', '#52c41a', '#faad14', '#fa8c16', '#f5222d', '#eb2f96', '#722ed1', '#8c8c8c'];

function ReplyModal({ item, topics, onClose, onSaved }: { item: ReplyItem | null; topics: TopicItem[]; onClose: () => void; onSaved: () => void }) {
  const { message } = AntApp.useApp();
  const { pageId } = useSettings();
  const [shortcut, setShortcut] = useState(item?.shortcut ?? '');
  const [topic, setTopic] = useState<number | null>(item?.topic_id ?? null);
  const [blocks, setBlocks] = useState<string[]>(item?.blocks?.length ? item.blocks : ['']);
  const [groups, setGroups] = useState<string[]>(item?.page_groups ?? []);
  // Ảnh, tệp gắn sẵn: tệp đã có (trừ tệp vừa gỡ) và tệp mới chọn; gỡ và tải lên chạy khi bấm Lưu mẫu
  const [kept, setKept] = useState<QuickReplyFile[]>(item?.files ?? []);
  const [pending, setPending] = useState<File[]>([]);
  const imageInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const room = MAX_QUICK_REPLY_FILES - kept.length - pending.length;
  const chosen = (e: ChangeEvent<HTMLInputElement>): void => {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (picked.length > room) void message.warning(`Mỗi mẫu gắn tối đa ${MAX_QUICK_REPLY_FILES} ảnh, tệp`);
    setPending([...pending, ...picked.slice(0, Math.max(0, room))]);
  };
  // Sản phẩm gắn kèm: chỉ gửi lên máy chủ khi anh chị đã đổi, không đổi thì mẫu giữ nguyên
  const [products, setProducts] = useState<QuickReplyProduct[]>(item?.products ?? []);
  const [productsChanged, setProductsChanged] = useState(false);
  const [pickingProduct, setPickingProduct] = useState(false);
  const storeInfo = useApi<StoreInfo>(storeInfoPath(pageId));
  const editProducts = (next: QuickReplyProduct[]): void => { setProducts(next); setProductsChanged(true); };
  const [saving, setSaving] = useState(false);
  const focused = useRef(0);
  const areas = useRef<(HTMLTextAreaElement | null)[]>([]);
  const insertVar = (v: string): void => {
    const i = focused.current;
    const el = areas.current[i];
    const at = el?.selectionStart ?? blocks[i]!.length;
    const end = el?.selectionEnd ?? at;
    setBlocks(blocks.map((b, j) => (j === i ? b.slice(0, at) + v + b.slice(end) : b)));
  };
  const submit = async (): Promise<void> => {
    setSaving(true);
    try {
      const body = { shortcut, topic_id: topic, blocks: blocks.map((b) => b.trim()), page_groups: groups, ...(productsChanged ? { products: products.map((p) => ({ variant_id: p.variant_id })) } : {}) };
      let id = item?.id;
      if (item) await api(pageApi(pageId, `/quick-replies/${item.id}`), { method: 'PUT', body });
      else id = (await api<{ id: number }>(pageApi(pageId, '/quick-replies'), { method: 'POST', body })).id;
      // Chữ đã lưu; tệp gỡ trước, thêm sau để không vượt giới hạn số tệp
      for (const f of (item?.files ?? []).filter((x) => !kept.some((k) => k.id === x.id))) await api(pageApi(pageId, `/quick-replies/${id}/files/${f.id}`), { method: 'DELETE' });
      for (const f of pending) await uploadQuickReplyFile(pageId, id!, f);
      message.success('Đã lưu mẫu');
      onSaved();
      onClose();
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      open
      destroyOnClose
      centered
      width={700}
      className="pk-set-modal pk-set-qr-modal"
      classNames={{ mask: 'pk-set-mask' }}
      closeIcon={<X size={20} />}
      title={item ? 'Sửa câu trả lời nhanh' : 'Thêm câu trả lời nhanh'}
      onCancel={onClose}
      footer={[
        <Button key="close" onClick={onClose}>Đóng</Button>,
        <Button key="ok" type="primary" loading={saving} disabled={!shortcut.trim() || blocks.every((b) => !b.trim())} onClick={() => void submit()}>Lưu mẫu</Button>,
      ]}
    >
      {topics.length > 0 && (
        <>
          <span className="pk-set-qr-label">Chủ đề</span>
          <Select className="pk-set-field" style={{ width: '100%' }} allowClear placeholder="Không có chủ đề" value={topic ?? undefined} onChange={(v) => setTopic(v ?? null)} options={topics.map((t) => ({ value: t.id, label: t.name }))} />
        </>
      )}
      <label className="pk-set-qr-label" htmlFor="pk-qr-shortcut">Ký tự tắt</label>
      <Input id="pk-qr-shortcut" className="pk-set-qr-shortcut" addonBefore="/" placeholder="Nhập kí tự" maxLength={24} value={shortcut} onChange={(e) => setShortcut(e.target.value.toLowerCase())} />
      <div className="pk-set-qr-hint">Gõ / rồi ký tự tắt trong ô soạn tin để chèn mẫu. Chữ thường không dấu, số, gạch ngang, tối đa 24 ký tự.</div>
      {blocks.map((b, i) => (
        <div key={i} className="pk-set-qr-block">
          <div className="pk-set-qr-block-head">
            <DotsSixVertical size={20} className="pk-set-drag" />
            <CaretDown size={18} />
            <span>Nội dung {i + 1}</span>
            <span className="sp" />
            {blocks.length > 1 && <Button type="text" size="small" aria-label="Xoá khối" icon={<Trash size={16} />} onClick={() => setBlocks(blocks.filter((_, j) => j !== i))} />}
          </div>
          <div className="pk-set-qr-editor">
            <Input.TextArea
              ref={(r) => { areas.current[i] = r?.resizableTextArea?.textArea ?? null; }}
              variant="borderless"
              autoSize={{ minRows: 4, maxRows: 10 }}
              maxLength={2000}
              placeholder="Nhập nội dung"
              value={b}
              onFocus={() => { focused.current = i; }}
              onChange={(e) => setBlocks(blocks.map((x, j) => (j === i ? e.target.value : x)))}
            />
            <div className="pk-set-qr-tools">
              <Tooltip title={room > 0 ? 'Gắn ảnh vào mẫu' : `Đã đủ ${MAX_QUICK_REPLY_FILES} ảnh, tệp`}><button type="button" aria-label="Gắn ảnh vào mẫu" disabled={room <= 0} onClick={() => imageInput.current?.click()}><Image size={24} /></button></Tooltip>
              <Tooltip title={room > 0 ? 'Gắn tệp vào mẫu' : `Đã đủ ${MAX_QUICK_REPLY_FILES} ảnh, tệp`}><button type="button" aria-label="Gắn tệp vào mẫu" disabled={room <= 0} onClick={() => fileInput.current?.click()}><Paperclip size={24} /></button></Tooltip>
              <ProductButton block={productButtonBlock(storeInfo.data ?? null, products)} onClick={() => setPickingProduct(true)} />
              <Dropdown
                trigger={['click']}
                menu={{ items: VARS.map((v) => ({ key: v, label: v, onClick: () => { focused.current = i; insertVar(v); } })) }}
              >
                <button type="button" className="on" aria-label="Chèn biến" onMouseDown={(e) => e.preventDefault()}><BracketsCurly size={24} /></button>
              </Dropdown>
            </div>
          </div>
        </div>
      ))}
      <input ref={imageInput} type="file" hidden multiple accept={IMAGE_ACCEPT} onChange={chosen} aria-hidden tabIndex={-1} />
      <input ref={fileInput} type="file" hidden multiple accept={FILE_ACCEPT} onChange={chosen} aria-hidden tabIndex={-1} />
      {(kept.length > 0 || pending.length > 0) && (
        <div className="pk-set-qr-files" aria-label="Ảnh, tệp gửi kèm mẫu">
          <span className="pk-set-qr-label">Ảnh, tệp gửi kèm ({kept.length + pending.length}/{MAX_QUICK_REPLY_FILES})</span>
          {kept.map((f) => (
            <span key={f.id} className="pk-set-qr-file">
              {f.kind === 'image' ? <Image size={16} /> : <Paperclip size={16} />}
              <span className="pk-clip" title={f.name}>{f.name}</span>
              <span className="sz">{fmtSize(f.size)}</span>
              <button type="button" aria-label={`Gỡ ${f.name}`} onClick={() => setKept(kept.filter((x) => x.id !== f.id))}><X size={14} /></button>
            </span>
          ))}
          {pending.map((f, i) => (
            <span key={`${f.name}-${i}`} className="pk-set-qr-file new">
              {f.type.startsWith('image/') ? <Image size={16} /> : <Paperclip size={16} />}
              <span className="pk-clip" title={f.name}>{f.name}</span>
              <span className="sz">{fmtSize(f.size)} · mới</span>
              <button type="button" aria-label={`Bỏ ${f.name}`} onClick={() => setPending(pending.filter((_, j) => j !== i))}><X size={14} /></button>
            </span>
          ))}
          <div className="pk-set-qr-hint">Chọn mẫu ở khung chat thì các ảnh, tệp này vào sẵn danh sách gửi kèm của tin. Kênh chưa nhận ảnh, tệp thì khung chat báo khi gửi.</div>
        </div>
      )}
      <PickedProducts items={products} onChange={editProducts} />
      {pickingProduct && storeInfo.data?.store && (
        <ProductPicker pageId={pageId} store={storeInfo.data.store} picked={products} onAdd={(p) => editProducts([...products, p])} onClose={() => setPickingProduct(false)} />
      )}
      <div className="pk-set-qr-adds">
        {blocks.length < 10 && <Button className="pk-set-dashed" icon={<Plus size={20} />} onClick={() => setBlocks([...blocks, ''])}>Thêm nội dung</Button>}
      </div>
      <span className="pk-set-qr-label">Dùng cho nhóm gian</span>
      <Select className="pk-set-field" style={{ width: '100%' }} mode="multiple" allowClear placeholder="Mọi gian" value={groups} onChange={setGroups} options={GROUP_OPTIONS} />
      <div className="pk-set-qr-foot"><Info size={14} /> Bạn có thể thêm tối đa 10 nội dung. Để trống "Dùng cho nhóm gian" thì mẫu hiện ở mọi gian.</div>
    </Modal>
  );
}

function StaffInfoModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { message } = AntApp.useApp();
  const { pageId } = useSettings();
  const res = useApi<{ text: string }>(open ? pageApi(pageId, '/staff-info') : null);
  const [text, setText] = useState('');
  useEffect(() => setText(res.data?.text ?? ''), [res.data]);
  return (
    <Modal open={open} title="Cài đặt thông tin nhân viên" okText="Lưu" cancelText="Đóng" onCancel={onClose} onOk={async () => {
      try {
        await api(pageApi(pageId, '/staff-info'), { method: 'PUT', body: { text } });
        message.success('Đã lưu');
        onClose();
      } catch (e) {
        message.error(errMsg(e));
      }
    }}>
      <div className="pk-set-row-desc" style={{ marginBottom: 8 }}>Nội dung này thay cho biến <b>{'#{STAFF_INFO}'}</b> trong mẫu khi bạn gửi. Chỉ áp dụng cho tài khoản của bạn.</div>
      <Input.TextArea rows={4} maxLength={300} showCount value={text} onChange={(e) => setText(e.target.value)} />
    </Modal>
  );
}

function RepliesCard({ topics, topicsOn, onChanged }: { topics: TopicItem[]; topicsOn: boolean; onChanged: () => void }) {
  const { message } = AntApp.useApp();
  const { pageId, can } = useSettings();
  const [q, setQ] = useState('');
  const [topic, setTopic] = useState<number | undefined>();
  const params = new URLSearchParams();
  if (q.trim()) params.set('q', q.trim());
  if (topic !== undefined) params.set('topic_id', String(topic));
  const res = useApi<{ items: ReplyItem[] }>(pageApi(pageId, `/quick-replies${params.size ? `?${params}` : ''}`));
  const [modal, setModal] = useState<{ item: ReplyItem | null } | null>(null);
  const topicOf = (id: number | null): TopicItem | undefined => topics.find((t) => t.id === id);
  return (
    <Card className="pk-set-card pk-set-card-tabbed" variant="borderless">
      <Tabs
        className="pk-set-tabs-big"
        activeKey="qr"
        items={[{ key: 'qr', label: 'Trả lời nhanh' }]}
        tabBarExtraContent={<Button type="primary" disabled={!can()} onClick={() => setModal({ item: null })}>Thêm mẫu</Button>}
      />
      <div className="pk-set-toolbar">
        <Input className="pk-set-search" allowClear prefix={<MagnifyingGlass size={20} />} placeholder="Tìm ký tự tắt hoặc nội dung" style={{ width: 300 }} value={q} onChange={(e) => setQ(e.target.value)} />
        <Select allowClear placeholder="Lọc chủ đề" style={{ width: 170 }} value={topic} onChange={(v) => setTopic(v)} options={[{ value: 0, label: 'Chưa có chủ đề' }, ...topics.map((t) => ({ value: t.id, label: t.name }))]} />
      </div>
      <Table<ReplyItem>
        className="pk-set-tags-table"
        rowKey="id"
        loading={res.loading && !res.data}
        dataSource={res.data?.items ?? []}
        pagination={{ pageSize: 10, hideOnSinglePage: true, size: 'small' }}
        locale={{ emptyText: 'Chưa có mẫu nào' }}
        columns={[
          { title: 'STT', width: 56, align: 'center', render: (_: unknown, __, i) => i + 1 },
          { title: 'Ký tự tắt', dataIndex: 'shortcut', width: 160, render: (s: string) => `/${s}` },
          { title: 'Chủ đề', width: 110, render: (_: unknown, r) => { const t = topicOf(r.topic_id); return t && topicsOn ? <span><span className="pk-set-dot" style={{ background: t.color }} />{t.name}</span> : t ? t.name : ''; } },
          { title: 'Tin nhắn', dataIndex: 'body', ellipsis: true },
          {
            title: '',
            width: 110,
            render: (_: unknown, r) =>
              can() && (
                <span style={{ whiteSpace: 'nowrap' }}>
                  <Button size="small" type="link" onClick={() => setModal({ item: r })}>Sửa</Button>
                  <Popconfirm title={`Xoá mẫu /${r.shortcut}?`} okText="Xoá" cancelText="Không" onConfirm={async () => {
                    try {
                      await api(pageApi(pageId, `/quick-replies/${r.id}`), { method: 'DELETE' });
                      message.success('Đã xoá mẫu');
                      res.reload();
                    } catch (e) {
                      message.error(errMsg(e));
                    }
                  }}>
                    <Button size="small" type="link" danger>Xoá</Button>
                  </Popconfirm>
                </span>
              ),
          },
        ]}
      />
      {modal && <ReplyModal item={modal.item} topics={topics} onClose={() => setModal(null)} onSaved={() => { res.reload(); onChanged(); }} />}
    </Card>
  );
}

function TopicModal({ item, onClose, onSaved }: { item: TopicItem | null; onClose: () => void; onSaved: () => void }) {
  const { message } = AntApp.useApp();
  const { pageId } = useSettings();
  const [name, setName] = useState(item?.name ?? '');
  const [color, setColor] = useState(item?.color ?? PRESETS[0]!);
  return (
    <Modal open destroyOnClose title={item ? 'Sửa chủ đề' : 'Thêm chủ đề'} okText="Lưu" cancelText="Đóng" okButtonProps={{ disabled: !name.trim() }} onCancel={onClose} onOk={async () => {
      try {
        if (item) await api(pageApi(pageId, `/reply-topics/${item.id}`), { method: 'PUT', body: { name, color } });
        else await api(pageApi(pageId, '/reply-topics'), { method: 'POST', body: { name, color } });
        message.success('Đã lưu chủ đề');
        onSaved();
        onClose();
      } catch (e) {
        message.error(errMsg(e));
      }
    }}>
      <Form layout="vertical">
        <Form.Item label="Tên chủ đề"><Input maxLength={40} value={name} onChange={(e) => setName(e.target.value)} autoFocus /></Form.Item>
        <Form.Item label="Màu chủ đề"><ColorPicker value={color} presets={[{ label: 'Gợi ý', colors: PRESETS }]} disabledAlpha format="hex" showText onChange={(c) => setColor(c.toHexString())} /></Form.Item>
      </Form>
    </Modal>
  );
}

function TopicsCard({ topics, reload }: { topics: TopicItem[]; reload: () => void }) {
  const { message } = AntApp.useApp();
  const { pageId, bundle, can } = useSettings();
  const [sorting, setSorting] = useState(false);
  const [from, setFrom] = useState<number | null>(null);
  const [modal, setModal] = useState<{ item: TopicItem | null } | null>(null);
  const on = bundle.values.topics_enabled;
  const [tq, setTq] = useState('');
  const shownTopics = tq.trim() ? topics.filter((t) => t.name.toLowerCase().includes(tq.trim().toLowerCase())) : topics;
  const drop = async (to: number): Promise<void> => {
    if (from === null) return;
    const ids = reorder(topics, from, to).map((t) => t.id);
    setFrom(null);
    try {
      await api(pageApi(pageId, '/reply-topics/order'), { method: 'PUT', body: { ids } });
    } catch (e) {
      message.error(errMsg(e));
    }
    reload();
  };
  return (
    <Card className="pk-set-card" title="Chủ đề câu trả lời nhanh" variant="borderless">
      <div className="pk-set-toolbar">
        <Input className="pk-set-search" allowClear prefix={<MagnifyingGlass size={20} />} placeholder="Tìm kiếm chủ đề" style={{ flex: 1 }} value={tq} onChange={(e) => setTq(e.target.value)} />
        <Tooltip title="Sắp xếp: kéo thả các dòng"><Button className="pk-set-ibtn" type={sorting ? 'primary' : 'default'} aria-label="Sắp xếp" icon={<ArrowsDownUp size={20} />} disabled={!can() || !!tq} onClick={() => setSorting(!sorting)} /></Tooltip>
        <Tooltip title="Thêm chủ đề"><Button className="pk-set-ibtn" aria-label="Thêm chủ đề" icon={<Plus size={20} />} disabled={!can()} onClick={() => setModal({ item: null })} /></Tooltip>
      </div>
      {!on ? (
        <div className="pk-set-off">
          <Tray size={48} color="#98a2b3" />
          <div className="t">Bạn chưa bật chức năng này</div>
          <div className="d">Bật "Chủ đề câu trả lời nhanh" ở mục Chức năng &amp; công cụ để phân loại mẫu theo chủ đề.</div>
        </div>
      ) : (
      <Table<TopicItem>
        className="pk-set-tags-table"
        rowKey="id"
        pagination={false}
        dataSource={shownTopics}
        locale={{ emptyText: 'Chưa có chủ đề nào' }}
        onRow={(_, i) => ({ draggable: sorting && can(), onDragStart: () => setFrom(i ?? null), onDragOver: (e) => sorting && e.preventDefault(), onDrop: () => i !== undefined && void drop(i) })}
        columns={[
          { title: '', width: 28, render: () => (sorting ? <DotsSixVertical className="pk-set-drag" size={16} /> : null) },
          { title: 'Tên chủ đề', dataIndex: 'name' },
          { title: 'Màu chủ đề', width: 100, render: (_: unknown, t) => <span className="pk-set-color" style={{ background: t.color }} /> },
          {
            title: '',
            width: 100,
            render: (_: unknown, t) =>
              can() && (
                <span style={{ whiteSpace: 'nowrap' }}>
                  <Button size="small" type="link" onClick={() => setModal({ item: t })}>Sửa</Button>
                  <Popconfirm title={`Xoá chủ đề "${t.name}"? Các mẫu trong chủ đề sẽ không còn chủ đề.`} okText="Xoá" cancelText="Không" onConfirm={async () => {
                    try {
                      await api(pageApi(pageId, `/reply-topics/${t.id}`), { method: 'DELETE' });
                    } catch (e) {
                      message.error(errMsg(e));
                    }
                    reload();
                  }}>
                    <Button size="small" type="link" danger>Xoá</Button>
                  </Popconfirm>
                </span>
              ),
          },
        ]}
      />
      )}
      {modal && <TopicModal item={modal.item} onClose={() => setModal(null)} onSaved={reload} />}
    </Card>
  );
}

export function ReplySection() {
  const { pageId } = useSettings();
  const topics = useApi<{ topics: TopicItem[] }>(pageApi(pageId, '/reply-topics'));
  const { bundle } = useSettings();
  const [infoOpen, setInfoOpen] = useState(false);
  const list = topics.data?.topics ?? [];
  return (
    <>
      <RepliesCard topics={list} topicsOn={bundle.values.topics_enabled} onChanged={topics.reload} />
      <div className="pk-set-two">
        <Card className="pk-set-card" title="Chức năng & công cụ" variant="borderless">
          <Group icon={<Lightning size={20} />} title="Gợi ý mẫu trả lời nhanh">
            <SwitchOpt k="suggest_on_slash" title="Gõ / trong ô soạn tin để hiện danh sách mẫu" />
            <SwitchOpt k="send_on_pick" title="Gửi ngay mẫu trả lời nhanh khi chọn từ mục gợi ý" desc="Tắt thì mẫu được chèn vào ô soạn để sửa trước khi gửi." />
          </Group>
          <SwitchOpt icon={<Folders size={20} />} k="topics_enabled" title="Chủ đề câu trả lời nhanh" desc="Phân loại mẫu trả lời nhanh theo chủ đề" />
          <Group icon={<IdentificationCard size={20} />} title="Cài đặt thông tin nhân viên" desc={<>Biến <b>{'#{STAFF_INFO}'}</b> trong mẫu</>} control={<Button className="pk-set-btn-link" onClick={() => setInfoOpen(true)}>Cài đặt</Button>} />
        </Card>
        <TopicsCard topics={list} reload={topics.reload} />
      </div>
      <StaffInfoModal open={infoOpen} onClose={() => setInfoOpen(false)} />
    </>
  );
}
