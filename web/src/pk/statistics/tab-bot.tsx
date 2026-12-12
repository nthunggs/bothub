// Tab Bảng điểm bot: mỗi tuần một dòng (thứ Hai đến Chủ nhật) với 6 số đo, để thấy bot khá lên hay tụt đi sau mỗi lần sửa luật, Sổ tay.
import { Alert } from 'antd';
import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../../api';
import { DataTable, type Col } from './data-table';
import { fmtRatio } from './format';
import { useStatCtx } from './stat-context';
import type { BotCoverage, BotScoreboardResponse, BotWeek } from './types';
import { Card, Loadable, n } from './ui';

const WEEKS = 8;
const NO_TURNS = 'Chưa có lượt nào trong tuần';

const dm = (iso: string, addDays = 0): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + addDays);
  return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const weekLabel = (iso: string): string => `${dm(iso)} – ${dm(iso, 6)}`;
const ratio = (a: number, b: number): number | null => (b > 0 ? a / b : null);

const COLUMNS: Col[] = [
  { key: 'week', title: 'Tuần', kind: 'text', locked: true, width: 130 },
  { key: 'turns', title: 'Lượt bot xử lý', kind: 'num', width: 110 },
  { key: 'sent_rate', title: 'Tự trả lời', kind: 'pct', width: 100, emptyHint: NO_TURNS },
  { key: 'handoff_rate', title: 'Chuyển nhân viên', kind: 'pct', width: 120, emptyHint: NO_TURNS },
  { key: 'drafted', title: 'Soạn nháp', kind: 'num', width: 90 },
  { key: 'held', title: 'Giữ lại, cần kiểm', kind: 'num', width: 120 },
  { key: 'price_unasked', title: 'Nêu giá khi khách không hỏi', kind: 'num', width: 130 },
  { key: 'replied_rate', title: 'Khách nhắn tiếp', kind: 'pct', width: 110, emptyHint: 'Chưa có câu nào bot tự gửi đã qua đủ 24 giờ' },
  { key: 'order_convs', title: 'Hội thoại có đơn nháp', kind: 'num', width: 120 },
  { key: 'order_approved', title: 'Đơn được duyệt', kind: 'num', width: 110 },
];

const MODE: Record<'off' | 'draft' | 'auto', string> = { off: 'tắt', draft: 'soạn nháp', auto: 'tự gửi' };

/** Một câu nói rõ bot đang ở trạng thái nào trên gian đang xem. */
export function botStateText(p: BotCoverage['selected'][number]): string {
  if (!p.has_bot) return `${p.name}: chưa chọn bot.`;
  if (!p.bot_on) return `${p.name}: đã chọn bot nhưng công tắc bot đang tắt.`;
  return `${p.name}: bot đang bật (tin nhắn ${MODE[p.mode_inbox]}, bình luận ${MODE[p.mode_comment]}).`;
}

/** Bảng toàn số 0 thì nói rõ vì sao và chỉ sang gian đang có số liệu bot, thay cho một bảng trống trông như hỏng. */
function NoBotData({ coverage }: { coverage: BotCoverage }) {
  return (
    <Alert
      type="info"
      showIcon
      message={`Bot chưa xử lý lượt nào ở gian đang xem trong ${WEEKS} tuần gần nhất`}
      description={
        <div>
          {coverage.selected.map((p) => <div key={p.id}>{botStateText(p)}</div>)}
          {coverage.others.length > 0 ? (
            <div style={{ marginTop: 8 }}>
              Gian có số liệu bot:{' '}
              {coverage.others.map((p, i) => (
                <span key={p.id}>{i > 0 && ', '}<Link to={`/p/${p.id}/statistic/bot`}>{p.name}</Link> ({n(p.turns)} lượt)</span>
              ))}
              . Bấm tên gian để xem bảng điểm của gian đó.
            </div>
          ) : (
            <div style={{ marginTop: 8 }}>Chưa gian nào bạn được xem có lượt bot trong {WEEKS} tuần gần nhất.</div>
          )}
        </div>
      }
    />
  );
}

export function BotTab() {
  const { params } = useStatCtx();
  const state = useApi<BotScoreboardResponse>(params.pageIds.length ? `/pk/statistics/bot-scoreboard?page_ids=${params.pageIds.join(',')}&weeks=${WEEKS}&_=${params.tick}` : null);

  const { rows, latest } = useMemo(() => {
    // Tuần mới nhất ở trên cùng
    const weeks = [...(state.data?.weeks ?? [])].reverse();
    return {
      rows: weeks.map((w) => ({
        key: w.week,
        week: weekLabel(w.week),
        turns: w.turns,
        sent_rate: ratio(w.sent, w.turns),
        handoff_rate: ratio(w.handoff, w.turns),
        drafted: w.drafted,
        held: w.held,
        price_unasked: w.price_unasked,
        replied_rate: ratio(w.replied, w.replied_base),
        order_convs: w.order_convs,
        order_approved: w.order_approved,
      })),
      latest: weeks.find((w: BotWeek) => w.handoff > 0) ?? null,
    };
  }, [state.data]);

  const empty = !!state.data && state.data.weeks.every((w) => w.turns === 0 && w.order_convs === 0);

  return (
    <div className="pk-st-grid">
      {empty && state.data && <NoBotData coverage={state.data.coverage} />}
      <DataTable
        title="Bảng điểm bot theo tuần"
        desc="Lượt bot xử lý gồm lượt bot tự gửi, chuyển nhân viên và soạn nháp; không tính lượt bot bỏ qua (khách chỉ gửi nhãn dán, biểu tượng). Tự trả lời và Chuyển nhân viên tính trên số lượt bot xử lý. Khách nhắn tiếp tính trên các câu bot tự gửi đã qua đủ 24 giờ, nên tuần đang chạy còn đổi. Nêu giá khi khách không hỏi là số đếm theo luật dò chữ (câu bot có giá, ba tin gần nhất của khách không hỏi giá): dùng để xem xu hướng, từng lượt có thể lệch."
        name="bang-diem-bot"
        columns={COLUMNS}
        rows={rows}
        loading={state.loading}
        registerDownload={false}
        emptyText={state.error ?? 'Không có số liệu'}
      />
      <Card title="Vì sao bot chuyển nhân viên" desc={latest ? `Tuần ${weekLabel(latest.week)}, ${n(latest.handoff)} lượt` : undefined}>
        <Loadable state={state} height={120}>
          {() =>
            latest ? (
              <ul className="pk-st-reasons">
                {latest.handoff_reasons.map((r) => (
                  <li key={r.reason}>
                    <span>{r.reason}</span>
                    <b>
                      {n(r.count)} ({fmtRatio(r.count / latest.handoff)})
                    </b>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="pk-st-note">Chưa có lượt chuyển nhân viên trong {WEEKS} tuần gần nhất.</div>
            )
          }
        </Loadable>
        <div className="pk-st-note">Năm lý do nhiều nhất. Đây là chỗ để bổ sung Sổ tay trước.</div>
      </Card>
    </div>
  );
}
