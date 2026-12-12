// Bộ nhỏ dùng chung cho các trang Bot: thông báo, tiêu đề, trạng thái tải/lỗi/trống, hộp xác nhận, ô nhập có nhãn, chọn chế độ Tắt/Nháp/Tự gửi.
import { App as AntApp, Alert, Button, Card, Empty, Modal, Select, Skeleton, Tag, Tooltip } from 'antd';
import { Lock } from '@phosphor-icons/react';
import { useCallback, type ReactNode } from 'react';
import { MODE_LABEL } from '../../lib';
import type { Mode } from '../../types';
import './bot.css';

export type Notify = (text: string, kind?: 'ok' | 'error') => void;

/** Thông báo nổi kiểu antd; cùng chữ ký với toast cũ nên chỗ gọi giữ nguyên. Chỉ dùng trong BotLayout (có AntApp). */
export function useNotify(): Notify {
  const { message } = AntApp.useApp();
  return useCallback<Notify>(
    (text, kind = 'ok') => {
      if (kind === 'error') void message.error(text, 6);
      else void message.success(text, 3);
    },
    [message],
  );
}

export function BotHead({ title, extra }: { title: string; extra?: ReactNode }) {
  return (
    <div className="pk-bot-head">
      <h2 className="pk-bot-title">{title}</h2>
      {extra && <div className="pk-bot-head-extra">{extra}</div>}
    </div>
  );
}

export function Panel({ title, extra, flush, tight, className, children }: { title?: ReactNode; extra?: ReactNode; flush?: boolean; tight?: boolean; className?: string; children: ReactNode }) {
  return (
    <Card className={`pk-bot-card${flush ? ' flush' : ''}${tight ? ' tight' : ''}${className ? ` ${className}` : ''}`} title={title} extra={extra}>
      {children}
    </Card>
  );
}

/** Gói trạng thái tải / lỗi cho một khối dữ liệu. */
export function LoadState({ loading, error, onRetry, children, rows = 5 }: { loading: boolean; error: string | null; onRetry: () => void; children: ReactNode; rows?: number }) {
  if (error) {
    return <Alert type="error" showIcon message={error} action={<Button size="small" onClick={onRetry}>Thử lại</Button>} />;
  }
  if (loading) {
    return (
      <Card className="pk-bot-card" aria-busy="true">
        <Skeleton active paragraph={{ rows }} />
      </Card>
    );
  }
  return <>{children}</>;
}

export function EmptyPanel({ title, text, action }: { title: string; text?: string; action?: ReactNode }) {
  return (
    <Card className="pk-bot-card">
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={
          <>
            <strong>{title}</strong>
            {text && <div className="pk-bot-muted">{text}</div>}
          </>
        }
      >
        {action}
      </Empty>
    </Card>
  );
}

/** Hộp xác nhận: nút chính đỏ khi `danger`, khoá khi `busy`. */
export function ConfirmModal({ title, children, confirmLabel, danger, busy, onConfirm, onCancel }: { title: string; children: ReactNode; confirmLabel: string; danger?: boolean; busy?: boolean; onConfirm: () => void; onCancel: () => void }) {
  return (
    <Modal open centered className="pk-bot-modal" title={title} okText={confirmLabel} cancelText="Huỷ" okButtonProps={{ danger, loading: busy }} onOk={onConfirm} onCancel={onCancel} destroyOnClose>
      {children}
    </Modal>
  );
}

/** Ô nhập có nhãn (nhãn bọc cả ô nên bấm nhãn là vào ô). */
export function Field({ label, hint, className, children }: { label: string; hint?: string; className?: string; children: ReactNode }) {
  return (
    <label className={`pk-bot-field${className ? ` ${className}` : ''}`}>
      <span className="pk-bot-field-label">{label}</span>
      {children}
      {hint && <span className="pk-bot-field-hint">{hint}</span>}
    </label>
  );
}

/** Chọn chế độ Tắt / Nháp / Tự gửi. Nền tảng không hỗ trợ thì hiện nhãn khoá kèm lý do. */
/** Chế độ bot của một loại tin: ô chọn gọn Tắt / Nháp / Tự gửi, chữ màu theo chế độ; bot của gian tắt thì ô xám, không đổi được (như trước). Bị khoá thì hiện lý do. */
export function ModeSelect({ value, onChange, locked, disabled, label }: { value: Mode; onChange: (m: Mode) => void; locked?: string | null; disabled?: boolean; label: string }) {
  if (locked) {
    return (
      <Tooltip title={locked}>
        <Tag className="pk-bot-mode-lock" icon={<Lock size={12} />}>
          {locked}
        </Tag>
      </Tooltip>
    );
  }
  return (
    <Select<Mode>
      size="small"
      aria-label={label}
      className={`pk-mode-select is-${value}${disabled ? ' is-idle' : ''}`}
      popupMatchSelectWidth={false}
      disabled={disabled}
      value={value}
      options={(['off', 'draft', 'auto'] as Mode[]).map((m) => ({ value: m, label: MODE_LABEL[m] }))}
      onChange={(m) => m !== value && onChange(m)}
    />
  );
}
