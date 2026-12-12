// Thẻ Nhật ký thao tác (tab cuối của Cài đặt bot): ai đổi gì, lúc nào, 100 thao tác gần nhất.
import { Button, Table } from 'antd';
import { ArrowClockwise, ClockCounterClockwise } from '@phosphor-icons/react';
import type { ColumnsType } from 'antd/es/table';
import { useApi } from '../../api';
import { fmtDateTime } from '../../lib';
import type { AuditEntry } from '../../types';
import { CardLoad, SettingCard, StatePill } from './settings-kit';

const ACTION_LABEL: Record<string, string> = {
  AUTH_LOGIN: 'Đăng nhập',
  AUTH_LOGIN_DENIED: 'Đăng nhập bị từ chối',
  AUTH_LARK_BIND: 'Gắn tài khoản Lark',
  PAGE_CREATE: 'Thêm page',
  PAGE_UPDATE: 'Đổi cấu hình page',
  PAGE_DISCONNECT: 'Ngắt kết nối page',
  SETTINGS_UPDATE: 'Đổi cài đặt',
  LARK_ALERT_UPDATE: 'Đổi cảnh báo Lark',
  SAPO_CONNECTION_CREATE: 'Thêm kết nối Sapo',
  SAPO_CONNECTION_UPDATE: 'Sửa kết nối Sapo',
  SAPO_CONNECTION_DELETE: 'Xoá kết nối Sapo',
  ADS_CONNECTION_CREATE: 'Thêm kết nối quảng cáo',
  ADS_CONNECTION_UPDATE: 'Sửa kết nối quảng cáo',
  ADS_CONNECTION_DELETE: 'Xoá kết nối quảng cáo',
  ADS_ACCOUNT_UPDATE: 'Bật tắt tài khoản quảng cáo',
  CLOSE_REASON_SETTINGS: 'Đổi cài đặt lý do không chốt',
  CLOSE_REASON_RUN: 'Bấm chấm lý do không chốt',
  LARK_ALERT_TEST: 'Gửi tin thử cảnh báo Lark',
  BOT_CREATE: 'Tạo bot',
  BOT_UPDATE: 'Sửa bot',
  BOT_PRICE_CHECK: 'Kiểm nguồn giá',
  AI_PROVIDER_CREATE: 'Thêm AI',
  AI_PROVIDER_UPDATE: 'Sửa AI',
  AI_PROVIDER_DELETE: 'Gỡ AI',
  AI_PROVIDER_REORDER: 'Đổi thứ tự AI',
  KB_CREATE: 'Thêm dòng sổ tay',
  KB_UPDATE: 'Sửa dòng sổ tay',
  KB_DISABLE: 'Ngưng dòng sổ tay',
  KB_SUGGESTION_APPROVE: 'Duyệt đề xuất',
  KB_SUGGESTION_REJECT: 'Bỏ đề xuất',
  TURN_RELEASE: 'Trả hội thoại cho bot',
  TURN_TO_SUGGESTION: 'Đưa câu sửa vào sổ tay',
  USER_CREATE: 'Tạo người dùng',
  USER_UPDATE: 'Sửa người dùng',
  USER_RESET_PASSWORD: 'Đặt lại mật khẩu',
  USER_BOOTSTRAP: 'Tạo Quản trị đầu tiên',
};

const short = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  const s = JSON.stringify(v);
  return s.length > 140 ? `${s.slice(0, 140)}…` : s;
};

const columns: ColumnsType<AuditEntry> = [
  { title: 'Lúc', key: 'at', width: 120, render: (_, e) => <span className="pk-bot-num">{fmtDateTime(e.created_at)}</span> },
  { title: 'Ai', key: 'who', width: 150, render: (_, e) => e.user_name ?? 'Hệ thống' },
  { title: 'Việc', key: 'act', render: (_, e) => `${ACTION_LABEL[e.action] ?? e.action}${e.entity_id ? ` #${e.entity_id}` : ''}` },
  { title: 'Cũ', key: 'before', render: (_, e) => <span className="pk-bot-muted pk-bot-num" style={{ fontSize: 12, wordBreak: 'break-all' }}>{short(e.before)}</span> },
  { title: 'Mới', key: 'after', render: (_, e) => <span className="pk-bot-muted pk-bot-num" style={{ fontSize: 12, wordBreak: 'break-all' }}>{short(e.after)}</span> },
];

export function AuditCard() {
  const log = useApi<{ entries: AuditEntry[] }>('/audit?limit=100');
  const entries = log.data?.entries ?? [];
  return (
    <SettingCard
      id="nhat-ky"
      icon={<ClockCounterClockwise size={20} />}
      tone="idle"
      title="Nhật ký thao tác"
      state={log.data && <StatePill tone="idle">{entries.length} thao tác gần nhất</StatePill>}
      desc="Ai đổi gì, lúc nào: đăng nhập, đổi cài đặt, kết nối, bot, AI, sổ tay. Cột Cũ và Mới ghi giá trị trước và sau khi đổi."
      extra={<Button icon={<ArrowClockwise size={16} />} loading={log.loading && !!log.data} onClick={log.reload}>Tải lại</Button>}
      flush={entries.length > 0}
    >
      <CardLoad s={log} rows={6}>
        {() =>
          entries.length === 0 ? (
            <p className="pk-bot-sub">Chưa có thao tác nào.</p>
          ) : (
            <div className="pk-bot-table">
              <Table<AuditEntry> rowKey="id" size="small" columns={columns} dataSource={entries} pagination={{ pageSize: 25, showSizeChanger: false, hideOnSinglePage: true }} />
            </div>
          )
        }
      </CardLoad>
    </SettingCard>
  );
}
