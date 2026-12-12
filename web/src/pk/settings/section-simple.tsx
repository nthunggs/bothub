// Các mục đơn giản: Giao diện, Agent AI (các thẻ AI dùng chung với khu Bot, chỉ Quản trị), Cuộc gọi.
import { Alert, Button, Card, ColorPicker, Select } from 'antd';
import { Eye, UserCircleCheck, Browser } from '@phosphor-icons/react';
import { AgentAiSettings } from '../bot/agent-ai-settings';
import { TranslatorSettings } from '../bot/settings-translator';
import { Group, OptionRow, SwitchOpt } from './option-row';
import { useSettings } from './settings-context';

export function DisplaySection() {
  const { bundle, save, can } = useSettings();
  const color = bundle.values.page_color ?? '#0b9c69';
  const page = bundle.page;
  return (
    <Card className="pk-set-card" title="Cài đặt giao diện" variant="borderless">
      <SwitchOpt icon={<UserCircleCheck size={20} />} k="show_assignee" title="Hiển thị tài khoản được phân công chính" desc="Ở danh sách hội thoại" />
      <SwitchOpt icon={<Eye size={20} />} k="show_viewer" title="Hiển thị tài khoản đang xem tin nhắn" desc="Ở danh sách hội thoại" />
      <Group icon={<Browser size={20} />} title="Hiển thị trang">
        <div className="pk-set-pagebox" style={{ borderLeftColor: color }}>
          <span className="av" style={{ background: color }}>{(page.name.trim()[0] ?? '?').toUpperCase()}</span>
          <span className="tx">
            <span className="nm">{page.name}</span>
            <span className="id">{page.code ?? page.id}</span>
          </span>
          <ColorPicker disabled={!can('page_color')} disabledAlpha format="hex" value={color} onChangeComplete={(c) => void save({ page_color: c.toHexString() })}>
            <button type="button" className="bar" style={{ background: color }} aria-label="Chọn màu trang" disabled={!can('page_color')} />
          </ColorPicker>
          {bundle.values.page_color && <Button type="link" size="small" disabled={!can('page_color')} onClick={() => void save({ page_color: null })}>Bỏ màu</Button>}
        </div>
        <SwitchOpt k="show_page_name" title="Hiện tên trang trên dòng hội thoại" />
        <SwitchOpt k="show_page_code" title="Hiện mã trang trên dòng hội thoại" />
      </Group>
    </Card>
  );
}

/** Agent AI: kết nối AI, hạn mức tiền, gói 9router, trợ lý soạn trả lời. Dùng chung cho mọi gian, chỉ Quản trị xem và sửa. */
export function AgentAiSection() {
  const { bundle } = useSettings();
  if (!bundle.can_system) return <Alert className="pk-set-banner" type="info" showIcon message="Mục Agent AI (kết nối AI, hạn mức tiền, trợ lý soạn trả lời) chỉ Quản trị xem và sửa được." />;
  return <AgentAiSettings />;
}

/** Translator: công tắc tổng, mô hình AI, giọng văn, bot trả lời theo ngôn ngữ khách. Dùng chung cho mọi gian, chỉ Quản trị xem và sửa. */
export function TranslatorSection() {
  const { bundle } = useSettings();
  if (!bundle.can_system) return <Alert className="pk-set-banner" type="info" showIcon message="Mục Translator (công tắc tổng, mô hình AI, giọng văn) chỉ Quản trị xem và sửa được." />;
  return <TranslatorSettings />;
}

export function CallSection() {
  return (
    <Card className="pk-set-card" variant="borderless">
      <OptionRow
        title="Trạng thái bản ghi cuộc gọi"
        desc="Trang của bạn chưa hỗ trợ tính năng cuộc gọi"
        control={<Select className="pk-set-select-lock" disabled value="off" style={{ width: 81 }} options={[{ value: 'off', label: 'Tắt' }]} />}
      />
    </Card>
  );
}
