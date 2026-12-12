// Cột lọc trái của Bài viết (270 rộng): 5 nhóm. Nhóm nào chưa có dữ liệu ở hệ thống thì vẽ ra nhưng tắt.
import { Broadcast, Image as ImageIcon, MagnifyingGlass, Stack, TextAa, VideoCamera } from '@phosphor-icons/react';
import { Checkbox, Input, Radio, Tooltip } from 'antd';
import { useState } from 'react';
import { FLAG_OPTIONS, SORT_OPTIONS, UNSUPPORTED } from './posts-lib';
import type { PostFilters, PostSort } from './types';

interface Props {
  value: PostFilters;
  topics: { topic: string; posts: number }[];
  onChange: (patch: Partial<PostFilters>) => void;
}

const Off = ({ children }: { children: React.ReactNode }) => (
  <Tooltip title={UNSUPPORTED}>
    <span>{children}</span>
  </Tooltip>
);

/** Nhóm "Lọc bài đăng": ô màu 20×20 bo 4, biểu tượng trắng (màu đo trên Pancake). */
const TYPES: { value: PostFilters['type'] | 'image' | 'text' | 'ended' | 'live'; label: string; color: string; icon: React.ReactNode; on: boolean }[] = [
  { value: 'all', label: 'Tất cả bài đăng', color: '#9254de', icon: <Stack size={14} weight="fill" />, on: true },
  { value: 'image', label: 'Hình ảnh', color: '#4096ff', icon: <ImageIcon size={14} weight="fill" />, on: false },
  { value: 'video', label: 'Video', color: '#eb2f96', icon: <VideoCamera size={14} weight="fill" />, on: true },
  { value: 'text', label: 'Bài viết', color: '#faad14', icon: <TextAa size={14} weight="bold" />, on: false },
  { value: 'ended', label: 'Đã Livestream', color: '#98a2b3', icon: <Broadcast size={14} weight="bold" />, on: false },
  { value: 'live', label: 'Đang Livestream', color: '#f5222d', icon: <Broadcast size={14} weight="fill" />, on: false },
];

export function PostFiltersPanel({ value, topics, onChange }: Props) {
  const [topicQ, setTopicQ] = useState('');
  const shownTopics = topics.filter((t) => t.topic.toLowerCase().includes(topicQ.trim().toLowerCase()));
  return (
    <aside className="pk-po-side" aria-label="Bộ lọc bài viết">
      <div className="pk-po-group">
        <h3>Lọc bài đăng</h3>
        {TYPES.map((t) => {
          const btn = (
            <button
              key={t.value}
              type="button"
              className={`pk-po-opt${value.type === t.value ? ' on' : ''}`}
              disabled={!t.on}
              aria-pressed={value.type === t.value}
              onClick={() => t.on && onChange({ type: t.value as PostFilters['type'] })}
            >
              <span className="sq" style={{ background: t.color }}>{t.icon}</span>
              {t.label}
            </button>
          );
          return t.on ? btn : <Off key={t.value}>{btn}</Off>;
        })}
      </div>

      <div className="pk-po-group">
        <h3>Lọc bài viết</h3>
        {/* Một lựa chọn mỗi lần; bấm lại lựa chọn đang chọn thì bỏ chọn */}
        {FLAG_OPTIONS.map((o) => (
          <Checkbox key={o.value} checked={value.flag === o.value} onChange={() => onChange({ flag: value.flag === o.value ? null : o.value })}>
            {o.label}
          </Checkbox>
        ))}
      </div>

      <div className="pk-po-group">
        <h3>Sắp xếp theo</h3>
        <Radio.Group value={value.sort} onChange={(e) => onChange({ sort: e.target.value as PostSort })}>
          {SORT_OPTIONS.map((o) => (
            <Radio key={o.value} value={o.value}>{o.label}</Radio>
          ))}
        </Radio.Group>
      </div>

      <div className="pk-po-group">
        <h3>Lọc tương tác</h3>
        <Radio.Group disabled value={null}>
          {['Nhiều tương tác', 'Ít tương tác', 'Nhiều chia sẻ', 'Ít chia sẻ'].map((l) => (
            <Off key={l}><Radio value={l}>{l}</Radio></Off>
          ))}
        </Radio.Group>
      </div>

      <div className="pk-po-group">
        <h3>Lọc chủ đề</h3>
        <Input className="pk-po-topic-search" allowClear placeholder="Tìm kiếm chủ đề" prefix={<MagnifyingGlass size={16} />} value={topicQ} onChange={(e) => setTopicQ(e.target.value)} />
        {shownTopics.length ? (
          <Checkbox.Group value={value.topics} onChange={(v) => onChange({ topics: v as string[] })} style={{ display: 'block', marginTop: 4 }}>
            {shownTopics.map((t) => (
              <Checkbox key={t.topic} value={t.topic}>{t.topic} <span style={{ color: '#98a2b3' }}>{t.posts}</span></Checkbox>
            ))}
          </Checkbox.Group>
        ) : (
          <div className="pk-po-none">Không có chủ đề</div>
        )}
      </div>
    </aside>
  );
}
