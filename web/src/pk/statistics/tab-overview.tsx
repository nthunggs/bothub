// Tab Tổng quan (bố cục theo do-pancake/statistic.md): biểu đồ hoạt động hai trục (cột Tổng tương tác, đường Khách hàng mới) và chú thích dưới;
// cột trái 350: Tổng quan về trang, Top thẻ hội thoại, Đánh giá; cột phải: Tương tác (kèm chỉ số chăm sóc), Nhân viên, Tổng đài, giờ cao điểm.
import { Button, Popover, Tooltip } from 'antd';
import { CaretRight, ChatCircleText, ChatsCircle, Info, Tag as TagIcon, Trophy } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { scopePath, usePageScope } from '../page-scope';
import { UserAvatar } from '../user-avatar';
import { HourColumns, LegendBottom, LineBarChart, Sparkline, TONE_COLORS } from './charts';
import { fmtBucket, fmtDuration, fmtRatio } from './format';
import { useStat } from './stat-context';
import { UNSUPPORTED, type OverviewResponse } from './types';
import { Card, Loadable, n } from './ui';

/** Ô biểu tượng 52×52 của "Tổng quan về trang". */
function KpiIcon({ bg, children }: { bg: string; children: ReactNode }) {
  return <span className="pk-st-kpi-ico" style={{ background: bg }}>{children}</span>;
}

/** Một chỉ số của thẻ "Tương tác": số 24, nhãn 14 #667085, đường nhỏ 132×46. */
function Metric({ label, value, spark, hint }: { label: string; value: ReactNode; spark?: ReactNode; hint?: string }) {
  return (
    <div className="pk-st-metric">
      <div className="pk-st-metric-num">{value}</div>
      <div className="pk-st-metric-label">
        {label}
        {hint && (
          <Tooltip title={hint}>
            <Info size={13} className="pk-st-info" />
          </Tooltip>
        )}
      </div>
      {spark}
    </div>
  );
}

export function OverviewTab() {
  const st = useStat<OverviewResponse>('overview');
  const nav = useNavigate();
  const scope = usePageScope();
  const go = (tab: string) => () => nav(scopePath(scope, `statistic/${tab}`));
  const more = (tab: string, title: string) => (
    <Tooltip title={title}>
      <Button className="pk-st-more" aria-label={title} icon={<CaretRight size={18} />} onClick={go(tab)} />
    </Tooltip>
  );

  return (
    <Loadable state={st} height={600}>
      {({ data: d, waiting, top_staff, self_only }) => (
        <div className="pk-st-grid">
          <Card title="Tổng quan về hoạt động" desc="Thống kê tổng quan">
            <LineBarChart
              height={268}
              labels={d.keys}
              fmtLabel={(k) => fmtBucket(k).slice(0, 5)}
              series={[
                { name: 'Tổng tương tác', color: '#87e8de', values: d.series.totalInter, type: 'bar' },
                { name: 'Khách hàng mới', color: '#f759ab', values: d.series.newCust, axis: 'r' },
                { name: 'Số đơn chốt', color: '#1890ff', values: d.series.orders, axis: 'r' },
              ]}
            />
            <LegendBottom
              items={[
                { name: 'Tổng tương tác', color: '#87e8de' },
                { name: 'Khách hàng mới', color: '#f759ab' },
                { name: 'Số đơn chốt', color: '#1890ff' },
              ]}
            />
          </Card>

          <div className="pk-st-row top">
            <div className="pk-st-stack" style={{ width: 350, flex: 'none' }}>
              <Card title="Tổng quan về trang" desc="Số tin nhắn và bình luận khách gửi tới trang" extra={more('page', 'Xem thống kê trang')}>
                <div className="pk-st-kpis">
                  <div className="pk-st-kpi">
                    <KpiIcon bg="#e6f4ff"><ChatCircleText size={26} color="#1677ff" weight="fill" /></KpiIcon>
                    <div>
                      <div className="pk-st-kpi-label">Tin nhắn tới trang</div>
                      <div className="pk-st-kpi-num">{n(d.totals.custMessages)}</div>
                    </div>
                  </div>
                  <div className="pk-st-kpi">
                    <KpiIcon bg="#fff0f6"><ChatsCircle size={26} color="#eb2f96" weight="fill" /></KpiIcon>
                    <div>
                      <div className="pk-st-kpi-label">Bình luận tới trang</div>
                      <div className="pk-st-kpi-num">{n(d.totals.custComments)}</div>
                    </div>
                  </div>
                </div>
              </Card>
              <Card title="Top thẻ hội thoại" desc="Thẻ đang được gắn nhiều nhất trong kỳ" extra={more('tag', 'Xem thống kê thẻ hội thoại')}>
                {d.topLabels.length ? (
                  <ul className="pk-st-toptags">
                    {d.topLabels.map((l, i) => (
                      <li key={l.name}>
                        <TagIcon size={20} weight="fill" color={TONE_COLORS[l.tone % TONE_COLORS.length]} />
                        <span className="nm" title={l.name}>{l.name}</span>
                        <span className={`ct${i < 3 ? ' hot' : ''}`}>{n(l.net)}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="pk-st-chart-empty static">Chưa có lượt gắn thẻ trong kỳ</div>
                )}
              </Card>
              <Card title="Đánh giá" desc="Đánh giá của khách sau hội thoại">
                <div className="pk-st-kpis">
                  <div className="pk-st-kpi"><div><div className="pk-st-kpi-label">Trung bình đánh giá chung</div><div className="pk-st-kpi-num">—</div></div></div>
                </div>
                <div className="pk-st-note">{UNSUPPORTED}.</div>
              </Card>
            </div>

            <div className="pk-st-stack" style={{ flex: 1 }}>
              <Card
                title="Tương tác"
                desc="Số liệu tương tác của trang trong kỳ đã chọn"
                extra={<a className="pk-st-link" onClick={go('engagement')} role="link">Xem thống kê tương tác</a>}
              >
                <div className="pk-st-metrics">
                  <div className="pk-st-metric-box grow">
                    <Metric label="Tổng tương tác" value={n(d.totals.totalInter)} spark={<Sparkline h={46} values={d.series.totalInter} color="#9254de" />} />
                    <Metric label="Tin nhắn" value={n(d.totals.messages)} spark={<Sparkline h={46} values={d.series.msgs} color="#1677ff" />} />
                    <Metric label="Bình luận" value={n(d.totals.comments)} spark={<Sparkline h={46} values={d.series.comments} color="#fa8c16" />} />
                  </div>
                  <div className="pk-st-metric-box">
                    <Metric label="HT tin nhắn mới" value={n(d.totals.newMsgConv)} spark={<Sparkline h={46} values={d.series.newMsgConv} color="#52c41a" />} />
                  </div>
                </div>
                <div>
                  <div className="pk-st-subhead">Chỉ số chăm sóc{self_only ? ' (chỉ số của bạn)' : ''}</div>
                  <div className="pk-st-metric-box" style={{ flexWrap: 'wrap' }}>
                    <Metric
                      label="Phản hồi TB"
                      hint="Trung bình thời gian từ tin đầu của khách tới tin đầu của nhân viên, chỉ tính trong giờ làm việc; tin bot không tính"
                      value={d.care.avgRespMs === null ? '—' : fmtDuration(d.care.avgRespMs)}
                    />
                    <Metric label="Trả lời ≤ 5 phút" hint="Số phiên có thời gian phản hồi từ 5 phút trở xuống, chia tổng số phiên" value={d.care.within5Rate === null ? '—' : fmtRatio(d.care.within5Rate)} />
                    <Metric label="Phiên trả lời" hint="Một lượt qua lại giữa khách và nhân viên là một phiên" value={n(d.care.sessions)} />
                    <Metric
                      label={`Tin nhắn chờ quá ${waiting.waitMinutes} phút / sắp quá hạn`}
                      hint="Chỉ tính hội thoại tin nhắn, tại thời điểm xem. Số đầu: khách nhắn trong 24 giờ gần nhất và chờ nhân viên quá ngưỡng. Số sau: chưa trả lời và còn dưới 4 giờ là hết hạn trả lời của sàn. Đã quá 24 giờ mà chưa ai trả lời thì tính vào “tồn”."
                      spark={waiting.backlog > 0 ? <div className="pk-st-note">Tồn quá 24 giờ: {n(waiting.backlog)}</div> : undefined}
                      value={
                        <Popover
                          placement="bottom"
                          content={
                            waiting.list.length ? (
                              <ul className="pk-st-waitlist">
                                {waiting.list.map((w) => (
                                  <li key={w.id}>
                                    <a onClick={() => nav(`${scopePath(scope)}${scope.merged ? '&' : '?'}c=${w.id}`)}>{w.customer_name ?? 'Khách'}</a> · {w.page_name} · chờ {w.waited_minutes} phút
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              'Không có hội thoại nào đang chờ quá hạn'
                            )
                          }
                        >
                          <span className={waiting.waiting + waiting.due > 0 ? 'pk-st-warn' : ''}>
                            {n(waiting.waiting)} / {n(waiting.due)}
                          </span>
                        </Popover>
                      }
                    />
                    <Metric
                      label="Bình luận chưa trả lời"
                      hint={`Bình luận khách gửi trong 24 giờ gần nhất, chờ nhân viên quá ${waiting.waitMinutes} phút, tại thời điểm xem. Đếm riêng vì hạn trả lời của sàn là hạn của tin nhắn.`}
                      spark={waiting.commentBacklog > 0 ? <div className="pk-st-note">Tồn quá 24 giờ: {n(waiting.commentBacklog)}</div> : undefined}
                      value={<span className={waiting.commentWaiting > 0 ? 'pk-st-warn' : ''} style={{ cursor: 'default' }}>{n(waiting.commentWaiting)}</span>}
                    />
                  </div>
                </div>
              </Card>
              <Card
                title="Nhân viên"
                desc="Nhân viên có nhiều phiên trả lời nhất trong kỳ"
                extra={!self_only && <a className="pk-st-link" onClick={go('user')} role="link">Xem thống kê nhân viên</a>}
              >
                {top_staff.length ? (
                  <ol className="pk-st-rank">
                    {top_staff.map((s, i) => (
                      <li key={s.name + i}>
                        <span className="cup">{i === 0 ? <Trophy size={24} weight="fill" /> : null}</span>
                        <span className="av">
                          {/* Ảnh Lark của nhân viên như ở tab Nhân viên; dòng gom chung (ngoài botHub, tin tự động) không có ảnh. Không hiện logo Lark vì góc đó là số thứ hạng */}
                          <UserAvatar userId={s.staff} name={s.name} size={64} noPhoto={s.staff <= 0} lark={false} style={{ fontSize: 24 }} />
                          <span className="no">{i + 1}</span>
                        </span>
                        <span>
                          <div className="nm">{s.name}</div>
                          <div className="ct" title={`${n(s.messageSessions)} tin nhắn · ${n(s.commentSessions)} bình luận`}>
                            <ChatsCircle size={18} /> {n(s.messageSessions + s.commentSessions)} lượt
                          </div>
                        </span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <div className="pk-st-chart-empty static">Chưa có phiên trả lời trong kỳ</div>
                )}
              </Card>
              <Card title="Tổng đài" desc="Cuộc gọi qua tổng đài">
                <div className="pk-st-metric-box">
                  <Metric label="Tổng cuộc gọi" value="—" />
                  <Metric label="Cuộc gọi đến" value="—" />
                  <Metric label="Cuộc gọi đi" value="—" />
                </div>
                <div className="pk-st-note">{UNSUPPORTED}.</div>
              </Card>
              <Card title="Tin khách gửi theo giờ trong ngày" desc="Tin nhắn và bình luận của khách theo từng khung giờ">
                <HourColumns values={d.byHour} />
              </Card>
            </div>
          </div>
        </div>
      )}
    </Loadable>
  );
}
