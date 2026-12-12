// Nguồn gốc hàng của một bot: Quản trị tải .xlsx/.csv đánh dấu sản phẩm xách tay hay chính ngạch có tem phụ.
// Đọc tệp ngay trên trình duyệt, gửi máy chủ kiểm trước (xem số dòng nhận, dòng lỗi), bấm Lưu mới thay toàn bộ danh sách.
import { Alert, Button, Modal, Table } from 'antd';
import { DownloadSimple, UploadSimple } from '@phosphor-icons/react';
import { useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { readSheetFile } from '../../read-sheet';
import type { Bot } from '../../types';
import { saveText } from '../statistics/table-export';
import { LoadState, useNotify } from './bot-kit';

interface OriginRow { sku: string | null; name: string | null; kind: 'xach_tay' | 'tem_phu'; note: string | null }
interface Summary { total: number; xach_tay: number; tem_phu: number; sample: OriginRow[] }
interface CheckResult { saved: number; valid: number; errors: { row: number; reason: string }[] }

const KIND_LABEL = { xach_tay: 'Xách tay', tem_phu: 'Tem phụ' } as const;
const TEMPLATE = '﻿SKU,Tên sản phẩm,Loại,Ghi chú\n,ON Gold Standard 100% Whey 5.64 Lbs,tem phụ,\nNB-WPI-50,,xách tay,hàng về đợt 11/2026\n';
/** Gửi tối đa 20 cột, mỗi ô 500 ký tự (máy chủ chỉ cần SKU, tên, loại, ghi chú) */
const trim = (rows: string[][]): string[][] => rows.slice(0, 5001).map((r) => r.slice(0, 20).map((c) => c.slice(0, 500)));

export function OriginsModal({ bot, onClose }: { bot: Bot; onClose: () => void }) {
  const toast = useNotify();
  const sum = useApi<Summary>(`/bots/${bot.id}/origins`);
  const [rows, setRows] = useState<string[][] | null>(null);
  const [fileName, setFileName] = useState('');
  const [check, setCheck] = useState<CheckResult | null>(null);
  const [busy, setBusy] = useState(false);

  const pick = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    setBusy(true);
    setCheck(null);
    try {
      const table = trim(await readSheetFile(file));
      const r = await api<CheckResult>(`/bots/${bot.id}/origins`, { method: 'PUT', body: { rows: table, dry_run: true } });
      setRows(table);
      setFileName(file.name);
      setCheck(r);
    } catch (e) {
      setRows(null);
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const save = async (): Promise<void> => {
    if (!rows) return;
    setBusy(true);
    try {
      const r = await api<CheckResult>(`/bots/${bot.id}/origins`, { method: 'PUT', body: { rows } });
      toast(`Đã lưu ${r.saved} sản phẩm${r.errors.length ? `, bỏ ${r.errors.length} dòng lỗi` : ''}`);
      setRows(null);
      setCheck(null);
      sum.reload();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      centered
      width={720}
      className="pk-bot-modal"
      title={`Nguồn gốc hàng · ${bot.name}`}
      onCancel={onClose}
      destroyOnClose
      footer={
        <>
          <Button onClick={onClose}>Đóng</Button>
          <Button type="primary" disabled={!check || check.valid === 0} loading={busy && !!rows} onClick={() => void save()}>
            {check ? `Lưu ${check.valid} sản phẩm (thay toàn bộ)` : 'Lưu'}
          </Button>
        </>
      }
    >
      <p className="pk-bot-sub" style={{ marginTop: 0 }}>
        Đánh dấu sản phẩm nào là hàng xách tay (không có tem phụ tiếng Việt), sản phẩm nào chính ngạch có tem phụ. Khách hỏi tem, bot trả lời theo danh sách này; sản phẩm không có trong danh sách thì bot nhờ nhân viên kiểm tra.
      </p>
      <p className="pk-bot-sub">
        Tệp .xlsx hoặc .csv, dòng đầu là tiêu đề: cột <b>SKU</b> hoặc <b>Tên sản phẩm</b> (tên như trên Sapo, có thể ghi phần đầu), cột <b>Loại</b> ghi "xách tay" hoặc "tem phụ", cột <b>Ghi chú</b> nếu cần.
      </p>
      <div className="pk-bot-actions" style={{ marginTop: 0 }}>
        <Button icon={<DownloadSimple size={16} />} onClick={() => saveText('mau-nguon-goc-hang.csv', 'text/csv', TEMPLATE)}>Tải file mẫu</Button>
        <label className="ant-btn ant-btn-default" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: busy ? 'wait' : 'pointer' }}>
          <UploadSimple size={16} /> Chọn tệp
          <input type="file" accept=".xlsx,.csv" hidden disabled={busy} aria-label="Chọn tệp nguồn gốc hàng" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
      </div>

      {check && (
        <Alert
          style={{ marginTop: 16 }}
          type={check.valid ? (check.errors.length ? 'warning' : 'success') : 'error'}
          showIcon
          message={`${fileName}: nhận ${check.valid} sản phẩm${check.errors.length ? `, ${check.errors.length} dòng lỗi` : ''}. Bấm Lưu để thay danh sách cũ.`}
          description={check.errors.length ? (
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {check.errors.slice(0, 8).map((e) => <li key={e.row}>Dòng {e.row}: {e.reason}</li>)}
              {check.errors.length > 8 && <li>… và {check.errors.length - 8} dòng khác</li>}
            </ul>
          ) : undefined}
        />
      )}

      <div style={{ marginTop: 16 }}>
        <LoadState loading={sum.loading} error={sum.error} onRetry={sum.reload} rows={3}>
          {sum.data && (
            <>
              <strong>Đang dùng: {sum.data.total} sản phẩm</strong>
              <small className="pk-bot-muted"> · xách tay {sum.data.xach_tay} · tem phụ {sum.data.tem_phu}</small>
              {sum.data.total > 0 && (
                <Table<OriginRow>
                  size="small"
                  style={{ marginTop: 8 }}
                  rowKey={(r, i) => `${r.sku ?? ''}|${r.name ?? ''}|${i ?? 0}`}
                  pagination={false}
                  scroll={{ y: 240 }}
                  dataSource={sum.data.sample}
                  columns={[
                    { title: 'SKU', dataIndex: 'sku', width: 140, render: (v: string | null) => v ?? '' },
                    { title: 'Tên sản phẩm', dataIndex: 'name', render: (v: string | null) => v ?? '' },
                    { title: 'Loại', dataIndex: 'kind', width: 100, render: (v: OriginRow['kind']) => KIND_LABEL[v] },
                    { title: 'Ghi chú', dataIndex: 'note', width: 160, render: (v: string | null) => v ?? '' },
                  ]}
                />
              )}
              {sum.data.total > sum.data.sample.length && <small className="pk-bot-muted">Hiện {sum.data.sample.length} dòng đầu.</small>}
            </>
          )}
        </LoadState>
      </div>
    </Modal>
  );
}
