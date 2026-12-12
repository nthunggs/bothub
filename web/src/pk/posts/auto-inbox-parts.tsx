// Thành phần dùng chung của hộp Mẫu chung và hộp cấu hình từng bài: danh sách dòng có nút chèn biến, xem trước câu, ảnh đính kèm, nhật ký.
import { ArrowClockwise, Image as ImageIcon, Plus, Trash } from '@phosphor-icons/react';
import { App as AntApp, Button, Input, Table, Upload } from 'antd';
import { useRef, useState } from 'react';
import { api, errMsg } from '../../api';
import {
  CARD_TEXT_MAX, fmtInt, insertToken, logExtras, logReason, logStatusText, MAX_IMAGE_BYTES,
  type AutoImage, type ErrorSlot, type LogRow, type VarChip,
} from './auto-inbox-lib';
import './auto-inbox.css';
import '../settings/settings.css';

/** Lỗi của danh sách: hiện dưới danh sách, và tô đỏ đúng dòng khi biết dòng nào sai. */
export function FieldError({ error }: { error: ErrorSlot | null }) {
  if (!error) return null;
  return <div className="pk-ai-error" role="alert">{error.text}</div>;
}

interface LineListProps {
  items: string[];
  onChange: (next: string[]) => void;
  maxItems: number;
  maxLength: number;
  minItems?: number;
  placeholder: string;
  addLabel: string;
  disabled?: boolean;
  /** Có danh sách biến thì mỗi dòng là ô soạn nhiều dòng và có hàng nút bấm để chèn biến */
  vars?: VarChip[];
  error: ErrorSlot | null;
  /** Đo độ dài của một dòng (câu dài nhất sau khi thay biến); bỏ trống thì đếm đúng số ký tự gõ */
  measure?: (text: string) => number;
  /** Giới hạn ký tự của nền tảng; vượt thì đếm đỏ */
  limit?: number;
  /** Mẫu có ảnh đính kèm: chữ chỉ đi cùng ảnh khi không quá mốc này */
  imageLimit?: number | null;
  /** Số dòng tối thiểu của ô soạn (mặc định 3) */
  rows?: number;
}

/** Bộ đếm "đã dùng / tối đa" của một dòng. */
function Counter({ used, max, imageLimit, worst }: { used: number; max: number; imageLimit: number | null | undefined; worst: boolean }) {
  const over = used > max;
  const warn = !over && imageLimit != null && used > imageLimit;
  return (
    <span className={`pk-ai-count${over ? ' over' : warn ? ' warn' : ''}`}>
      {worst ? <em>Tính theo câu dài nhất sau khi thay biến</em> : <em />}
      <span>
        {fmtInt(used)}/{fmtInt(max)}
        {over && ` · vượt ${fmtInt(used - max)} ký tự`}
        {warn && ` · quá ${imageLimit} ký tự: tin sẽ gửi chữ, không kèm ảnh`}
        {imageLimit != null && !over && !warn && ` · mốc kèm ảnh ${imageLimit}`}
      </span>
    </span>
  );
}

/** Danh sách dòng chữ (mẫu câu, lời kết, lời chào…): thêm, xoá, đếm ký tự, bấm tên biến để chèn vào ô đang gõ. */
export function LineList({ items, onChange, maxItems, maxLength, minItems = 0, placeholder, addLabel, disabled, vars, error, measure, limit, imageLimit, rows = 3 }: LineListProps) {
  const focus = useRef<{ i: number; el: HTMLTextAreaElement | HTMLInputElement | null }>({ i: Math.max(0, items.length - 1), el: null });
  const set = (i: number, text: string): void => onChange(items.map((x, j) => (j === i ? text : x)));
  const insert = (token: string): void => {
    const i = Math.min(focus.current.i, items.length - 1);
    if (i < 0) return;
    const el = focus.current.i === i ? focus.current.el : null;
    const text = items[i]!;
    const a = el?.selectionStart ?? text.length;
    set(i, insertToken(text, token, a, el?.selectionEnd ?? a, maxLength));
  };
  return (
    <div className="pk-ai-list">
      {vars && (
        <div className="pk-ai-chips" aria-label="Biến chèn vào câu">
          {vars.map((v) => (
            <button key={v.token} type="button" className="pk-set-chip pk-ai-chip" disabled={disabled} title={v.token} onClick={() => insert(v.token)}>
              {v.label}
            </button>
          ))}
        </div>
      )}
      {items.map((text, i) => {
        const bad = error?.index === i;
        return (
          <div key={i} className={`pk-ai-row${bad ? ' bad' : ''}`}>
            <div className="pk-ai-field">
              {vars ? (
                <Input.TextArea
                  value={text} maxLength={maxLength} disabled={disabled} placeholder={placeholder} autoSize={{ minRows: rows, maxRows: 8 }} status={bad ? 'error' : undefined}
                  onFocus={(e) => { focus.current = { i, el: e.target }; }}
                  onChange={(e) => set(i, e.target.value)}
                />
              ) : (
                <Input
                  value={text} maxLength={maxLength} disabled={disabled} placeholder={placeholder} status={bad ? 'error' : undefined}
                  onFocus={(e) => { focus.current = { i, el: e.target }; }}
                  onChange={(e) => set(i, e.target.value)}
                />
              )}
              {vars && <Counter used={measure ? measure(text) : text.length} max={limit ?? maxLength} imageLimit={imageLimit} worst={measure !== undefined} />}
              {bad && <div className="pk-ai-error" role="alert">{error.text}</div>}
            </div>
            <Button type="text" aria-label="Xoá dòng này" icon={<Trash size={16} />} disabled={disabled || items.length <= minItems} onClick={() => onChange(items.filter((_, j) => j !== i))} />
          </div>
        );
      })}
      {items.length < maxItems && (
        <Button size="small" type="dashed" icon={<Plus size={14} />} disabled={disabled} onClick={() => onChange([...items, ''])}>{addLabel}</Button>
      )}
      {error && error.index === null && <FieldError error={error} />}
    </div>
  );
}

interface ImageFieldProps {
  pageId: number;
  /** Mã bài; bỏ trống là ảnh của Mẫu chung */
  postRef?: string;
  image: AutoImage | null;
  onChange: (image: AutoImage | null) => void;
  disabled?: boolean;
  error: ErrorSlot | null;
}

/** Ảnh đính kèm tin nhắn riêng: tải lên và gỡ có hiệu lực ngay (không chờ nút Lưu của hộp). */
export function ImageField({ pageId, postRef, image, onChange, disabled, error }: ImageFieldProps) {
  const { message } = AntApp.useApp();
  const [busy, setBusy] = useState(false);
  const base = postRef ? `/pk/auto-inbox/${pageId}/posts/${postRef}/image` : `/pk/auto-inbox/${pageId}/shared/image`;
  const upload = async (file: File): Promise<void> => {
    if (file.size > MAX_IMAGE_BYTES) return void message.error('Ảnh tối đa 8 MB');
    setBusy(true);
    try {
      const form = new FormData();
      form.set('file', file, file.name);
      const res = await fetch(`/api${base}`, { method: 'PUT', headers: { 'X-Requested-With': 'fetch' }, body: form, credentials: 'same-origin' });
      const data = (await res.json().catch(() => ({}))) as { image?: AutoImage; error?: string };
      if (!res.ok || !data.image) throw new Error(data.error ?? 'Không tải được ảnh, thử lại sau');
      onChange(data.image);
      message.success('Đã đính kèm ảnh');
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (): Promise<void> => {
    setBusy(true);
    try {
      await api(base, { method: 'DELETE' });
      onChange(null);
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="pk-ai-image">
      <div className="pk-ai-image-row">
        {image ? (
          <>
            <img src={image.url} alt="Ảnh đính kèm tin nhắn riêng" className="pk-ai-thumb" />
            <div className="pk-ai-image-name" title={image.name}>{image.name}</div>
            <Button size="small" loading={busy} disabled={disabled} onClick={() => void remove()}>Gỡ ảnh</Button>
          </>
        ) : (
          <Upload accept="image/jpeg,image/png,image/gif" showUploadList={false} disabled={disabled || busy} beforeUpload={(f) => { void upload(f); return false; }}>
            <Button icon={<ImageIcon size={16} />} loading={busy} disabled={disabled}>Đính kèm ảnh</Button>
          </Upload>
        )}
        {image && (
          <Upload accept="image/jpeg,image/png,image/gif" showUploadList={false} disabled={disabled || busy} beforeUpload={(f) => { void upload(f); return false; }}>
            <Button size="small" disabled={disabled || busy}>Đổi ảnh</Button>
          </Upload>
        )}
      </div>
      <div className="pk-set-row-desc">Ảnh jpg, png, gif tối đa 8 MB, gửi dưới dạng thẻ kèm chữ nên chỉ đi được khi cả câu không quá {CARD_TEXT_MAX} ký tự; câu dài hơn thì chỉ gửi chữ.</div>
      <FieldError error={error} />
    </div>
  );
}

/** Nhật ký các lần chạy gần nhất (tối đa 20). */
export function LogTable({ rows, loading, onReload, showPost }: { rows: LogRow[]; loading?: boolean; onReload?: () => void; showPost?: boolean }) {
  return (
    <div>
      {onReload && (
        <div className="pk-ai-log-head">
          <span className="pk-set-row-desc">20 lần chạy gần nhất.</span>
          <Button size="small" icon={<ArrowClockwise size={14} />} loading={loading} onClick={onReload}>Tải lại</Button>
        </div>
      )}
      <Table<LogRow>
        size="small"
        rowKey="id"
        pagination={false}
        loading={loading}
        dataSource={rows}
        locale={{ emptyText: 'Chưa có lần chạy nào' }}
        columns={[
          { title: 'Bình luận lúc', dataIndex: 'comment_at', width: 120, render: (v: string) => new Date(v).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) },
          { title: 'Khách', dataIndex: 'customer_name', width: 120, ellipsis: true, render: (v: string | null) => v ?? '—' },
          ...(showPost ? [{ title: 'Bài', dataIndex: 'post_ref', width: 110, ellipsis: true, render: (v: string | null) => v ?? '—' }] : []),
          { title: 'Kết quả', dataIndex: 'status', width: 110, render: (_: unknown, r: LogRow) => <span className={`pk-ai-st ${r.status}`}>{logStatusText(r.status)}</span> },
          {
            title: 'Chi tiết',
            key: 'detail',
            render: (_: unknown, r: LogRow) => {
              const bits = [logReason(r), ...logExtras(r)].filter(Boolean);
              return <span className="pk-ai-detail">{bits.join(' · ') || '—'}</span>;
            },
          },
        ]}
      />
    </div>
  );
}
