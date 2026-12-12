// Thẻ hội thoại: trái "Chức năng & công cụ", phải danh sách thẻ (thêm, sửa, màu, kéo thả sắp xếp, ngưng sử dụng / dùng lại).
import { App as AntApp, Button, Card, Checkbox, ColorPicker, Input, InputNumber, Modal, Select, Table, Tabs, Tooltip } from 'antd';
import { ArrowsDownUp, Check, DotsSixVertical, Funnel, Info, MagnifyingGlass, PencilSimple, Phone, Tag, Tag as TagIcon, TextAa, UsersThree, X } from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { Group, SelectOpt, SwitchOpt } from './option-row';
import { reorder } from './reorder';
import { pageApi, useSettings } from './settings-context';
import type { LabelItem, SettingValues } from './types';

/** Bảng màu của hộp "Thêm mới thẻ" (đo trên Pancake). */
const PRESETS = ['#009344', '#ff7a45', '#fa8c16', '#13c2c2', '#1890ff', '#597ef7', '#9254de', '#ffc53d', '#1cae67'];

/** Hộp "Thêm mới thẻ" / sửa thẻ 500 rộng: Số thứ tự, Tên thẻ, Bộ chọn màu, xem trước, Mô tả thẻ, "Ngưng sử dụng thẻ này"; nút Đóng và Thêm thẻ. */
function LabelModal({ open, item, active, onClose, onSaved }: { open: boolean; item: LabelItem | null; active: LabelItem[]; onClose: () => void; onSaved: () => void }) {
  const { message } = AntApp.useApp();
  const { pageId } = useSettings();
  const posOf = (it: LabelItem | null): number => (it ? active.findIndex((l) => l.id === it.id) + 1 || active.length + 1 : active.length + 1);
  const [name, setName] = useState(item?.name ?? `Thẻ ${active.length + 1}`);
  const [color, setColor] = useState(item?.color ?? PRESETS[0]!);
  const [pos, setPos] = useState<number>(posOf(item));
  const [archived, setArchived] = useState(!!item?.archived_at);
  const [desc, setDesc] = useState(item?.description ?? '');
  const [saving, setSaving] = useState(false);
  const submit = async (): Promise<void> => {
    setSaving(true);
    try {
      let id = item?.id;
      const description = desc.trim() || null;
      if (item) await api(pageApi(pageId, `/labels/${item.id}`), { method: 'PUT', body: { name, color, archived, description } });
      else {
        id = (await api<{ id: number }>(pageApi(pageId, '/labels'), { method: 'POST', body: { name, color, description } })).id;
        if (archived) await api(pageApi(pageId, `/labels/${id}`), { method: 'PUT', body: { archived: true } });
      }
      // Số thứ tự: đặt thẻ vào đúng vị trí trong danh sách đang dùng
      if (!archived && id !== undefined && pos !== posOf(item)) {
        const ids = active.map((l) => l.id).filter((x) => x !== id);
        ids.splice(Math.min(Math.max(pos, 1), ids.length + 1) - 1, 0, id);
        await api(pageApi(pageId, '/labels/order'), { method: 'PUT', body: { ids } });
      }
      message.success('Đã lưu thẻ');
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
      open={open}
      destroyOnClose
      width={500}
      centered
      className="pk-set-modal"
      classNames={{ mask: 'pk-set-mask' }}
      closeIcon={<X size={20} />}
      title={item ? 'Sửa thẻ' : 'Thêm mới thẻ'}
      onCancel={onClose}
      footer={[
        <Button key="close" onClick={onClose}>Đóng</Button>,
        <Button key="ok" type="primary" loading={saving} disabled={!name.trim()} onClick={() => void submit()}>{item ? 'Lưu' : 'Thêm thẻ'}</Button>,
      ]}
    >
      <label className="pk-set-field-label" htmlFor="pk-tag-pos">Số thứ tự</label>
      <InputNumber id="pk-tag-pos" className="pk-set-field" style={{ width: '100%' }} min={1} max={active.length + (item ? 0 : 1)} value={pos} onChange={(v) => setPos(Number(v) || 1)} />
      <label className="pk-set-field-label" htmlFor="pk-tag-name">Tên thẻ</label>
      <Input id="pk-tag-name" className="pk-set-field" value={name} maxLength={24} onChange={(e) => setName(e.target.value)} autoFocus />
      <span className="pk-set-field-label">Bộ chọn màu</span>
      <div className="pk-set-swatches" role="radiogroup" aria-label="Bộ chọn màu">
        <ColorPicker value={color} disabledAlpha format="hex" onChange={(c) => setColor(c.toHexString())}>
          <button type="button" className="pk-set-swatch pick" aria-label="Chọn màu khác"><PencilSimple size={20} /></button>
        </ColorPicker>
        {PRESETS.map((c) => (
          <button key={c} type="button" role="radio" aria-checked={color.toLowerCase() === c} aria-label={c} className="pk-set-swatch" style={{ background: c }} onClick={() => setColor(c)}>
            {color.toLowerCase() === c ? <Check size={16} weight="bold" /> : null}
          </button>
        ))}
      </div>
      <span className="pk-set-field-label">Màu chủ đề sẽ được hiển thị</span>
      <span className="pk-set-preview" style={{ background: color }}>{name.trim() || 'Tên thẻ'}</span>
      <label className="pk-set-field-label" htmlFor="pk-tag-desc">Mô tả thẻ</label>
      <Input.TextArea id="pk-tag-desc" className="pk-set-field" rows={2} maxLength={200} showCount placeholder="Khi nào dùng thẻ này (không bắt buộc)" value={desc} onChange={(e) => setDesc(e.target.value)} />
      <Checkbox checked={archived} onChange={(e) => setArchived(e.target.checked)}>Ngưng sử dụng thẻ này</Checkbox>
      <div className="pk-set-check-desc">Thẻ ngưng sử dụng không gắn được vào hội thoại mới, các hội thoại đã gắn vẫn giữ thẻ.</div>
    </Modal>
  );
}

function LabelsCard() {
  const { message } = AntApp.useApp();
  const { pageId, can } = useSettings();
  const res = useApi<{ labels: LabelItem[] }>(pageApi(pageId, '/labels'));
  const [tab, setTab] = useState<'active' | 'archived'>('active');
  const [q, setQ] = useState('');
  const [sorting, setSorting] = useState(false);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [modal, setModal] = useState<{ item: LabelItem | null } | null>(null);
  const editable = can();
  const all = res.data?.labels ?? [];
  const active = all.filter((l) => !l.archived_at);
  const shown = useMemo(() => {
    const list = tab === 'active' ? active : all.filter((l) => l.archived_at);
    const needle = q.trim().toLowerCase();
    return needle ? list.filter((l) => l.name.toLowerCase().includes(needle)) : list;
  }, [all, active, tab, q]);

  const call = async (fn: () => Promise<unknown>, ok?: string): Promise<void> => {
    try {
      await fn();
      if (ok) message.success(ok);
    } catch (e) {
      message.error(errMsg(e));
    }
    res.reload();
  };
  const drop = (to: number): void => {
    if (dragFrom === null) return;
    const ids = reorder(shown, dragFrom, to).map((l) => l.id);
    setDragFrom(null);
    setOver(null);
    void call(() => api(pageApi(pageId, '/labels/order'), { method: 'PUT', body: { ids } }), 'Đã sắp xếp lại thẻ');
  };

  return (
    <div>
      <Tabs
        activeKey={tab}
        onChange={(k) => setTab(k as 'active' | 'archived')}
        items={[{ key: 'active', label: 'Danh sách thẻ' }, { key: 'archived', label: 'Thẻ ngưng sử dụng' }]}
      />
      <div className="pk-set-toolbar">
        <Input className="pk-set-search" allowClear prefix={<MagnifyingGlass size={20} />} placeholder="Tìm kiếm thẻ" style={{ width: 240 }} value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="sp" />
        {tab === 'active' && (
          <Tooltip title="Sắp xếp: kéo thả các dòng">
            <Button className="pk-set-ibtn" type={sorting ? 'primary' : 'default'} aria-label="Sắp xếp" icon={<ArrowsDownUp size={20} />} disabled={!editable || !!q} onClick={() => setSorting(!sorting)} />
          </Tooltip>
        )}
        {tab === 'active' && <Button type="primary" disabled={!editable} onClick={() => setModal({ item: null })}>Thêm thẻ</Button>}
      </div>
      <Table<LabelItem>
        className="pk-set-tags-table"
        rowKey="id"
        pagination={false}
        loading={res.loading && !res.data}
        dataSource={shown}
        locale={{ emptyText: tab === 'active' ? 'Chưa có thẻ nào' : 'Không có thẻ ngưng sử dụng' }}
        onRow={(_, i) => ({
          draggable: sorting && editable,
          onDragStart: () => setDragFrom(i ?? null),
          onDragOver: (e) => { if (sorting) { e.preventDefault(); setOver(i ?? null); } },
          onDrop: () => i !== undefined && drop(i),
          onDragEnd: () => { setDragFrom(null); setOver(null); },
          className: over === i && dragFrom !== null && dragFrom !== i ? 'pk-set-drag-over' : '',
        })}
        columns={[
          { title: 'STT', width: 56, align: 'center', render: (_: unknown, __, i) => (sorting ? <DotsSixVertical className="pk-set-drag" size={16} /> : i + 1) },
          { title: 'Tên thẻ', dataIndex: 'name', render: (n: string, l) => <span className="pk-set-tag-name"><TagIcon size={20} weight="fill" color={l.color} /><span>{n}{l.description && <span className="pk-set-row-desc" style={{ display: 'block' }}>{l.description}</span>}</span></span> },
          { title: 'Màu sắc', width: 110, render: (_: unknown, l) => <span className="pk-set-color" style={{ background: l.color }} /> },
          {
            title: '',
            width: 130,
            align: 'right',
            render: (_: unknown, l) =>
              editable && (
                <span style={{ whiteSpace: 'nowrap' }}>
                  <Button size="small" type="link" onClick={() => setModal({ item: l })}>Sửa</Button>
                  <Button size="small" type="link" danger={!l.archived_at} onClick={() => void call(() => api(pageApi(pageId, `/labels/${l.id}`), { method: 'PUT', body: { archived: !l.archived_at } }), l.archived_at ? 'Đã dùng lại thẻ' : 'Đã ngưng sử dụng thẻ')}>
                    {l.archived_at ? 'Dùng lại' : 'Ngưng dùng'}
                  </Button>
                </span>
              ),
          },
        ]}
      />
      {modal && <LabelModal open item={modal.item} active={active} onClose={() => setModal(null)} onSaved={res.reload} />}
    </div>
  );
}

export function TagSection() {
  const { pageId, bundle, save, can } = useSettings();
  const res = useApi<{ labels: LabelItem[] }>(pageApi(pageId, '/labels'));
  const labels = (res.data?.labels ?? []).filter((l) => !l.archived_at);
  const labelOptions = labels.map((l) => ({ value: l.id, label: l.name }));
  const total = labels.length;
  const call = (k: 'call_label_success' | 'call_label_missed', v: number | undefined): void => void save({ [k]: v ?? null } as Partial<SettingValues>);
  return (
    <div className="pk-set-two">
      <Card className="pk-set-card" title="Chức năng & công cụ" variant="borderless">
        <SwitchOpt icon={<Tag size={20} />} k="multi_label" title="Gắn nhiều thẻ cho mỗi hội thoại" desc="Cho phép gắn nhiều thẻ vào một hội thoại" />
        <SwitchOpt icon={<TextAa size={20} />} k="full_label_name" title="Hiển thị đầy đủ tên thẻ" desc="Ở danh sách hội thoại" />
        <SelectOpt icon={<Funnel size={20} />} k="label_filter_mode" title="Chế độ lọc đồng thời nhiều thẻ" desc="Lọc đồng thời nhiều thẻ theo điều kiện OR hoặc AND" options={[{ value: 'off', label: 'Tắt' }, { value: 'or', label: 'OR' }, { value: 'and', label: 'AND' }]} />
        <SwitchOpt icon={<UsersThree size={20} />} k="sync_label_by_customer" title="Đồng bộ thẻ theo khách hàng" desc="Gắn một thẻ thì mọi hội thoại khác của khách cũng được gắn." />
        <Group icon={<Phone size={20} />} title="Thẻ tổng đài" unsupported>
          <span className="pk-set-row-title">Gắn thẻ hội thoại khi gọi thành công</span>
          <Select allowClear placeholder="Chọn thẻ" style={{ width: '100%' }} value={bundle.values.call_label_success ?? undefined} options={labelOptions} disabled={!can('call_label_success')} onChange={(v) => call('call_label_success', v)} />
          <span className="pk-set-row-title">Gắn thẻ hội thoại khi gọi không nghe máy</span>
          <Select allowClear placeholder="Chọn thẻ" style={{ width: '100%' }} value={bundle.values.call_label_missed ?? undefined} options={labelOptions} disabled={!can('call_label_missed')} onChange={(v) => call('call_label_missed', v)} />
        </Group>
      </Card>
      <Card
        className="pk-set-card"
        variant="borderless"
        title={
          <>
            <span>Thẻ hội thoại</span>
            <Tooltip title="Thẻ dùng chung cho mọi gian của hộp thư"><Info size={16} color="#667085" style={{ marginLeft: 6, verticalAlign: -2 }} /></Tooltip>
            <span className="pk-set-count">{total} Thẻ</span>
            <div className="pk-set-card-sub">Sử dụng thẻ hội thoại giúp phân biệt và lọc hội thoại nhanh hơn</div>
          </>
        }
      >
        <LabelsCard />
      </Card>
    </div>
  );
}
