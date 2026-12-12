// Tab Quảng cáo (gộp tab Quảng cáo cũ và Dashboard Ads): báo kết nối → hai hàng chỉ số (tiền, hội thoại) → biểu đồ theo ngày
// → lý do không chốt và doanh thu theo nguồn đơn → bảng chi tiết Từng quảng cáo / Theo bài / Theo ngày / Theo gian.
// Số liệu lấy từ hai nguồn có sẵn, không tính lại: /pk/statistics/ads và /pk/statistics/ads-dashboard (xem ads-merge.ts).
import { Alert, Button, Switch, Tabs } from 'antd';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { tableRows, totalRow, type View } from './ads-merge';
import { LegendBottom, LineBarChart } from './charts';
import { DataTable, type Col } from './data-table';
import { fmtBucket, fmtDuration, fmtNum, fmtRatio } from './format';
import { useStat } from './stat-context';
import type { ExportRow } from './table-export';
import type { AdsDashResponse, AdsResponse } from './types';
import { Card, Loadable, StatCell, n } from './ui';

const PLATFORM: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', whatsapp: 'WhatsApp', tiktok: 'TikTok', zalo_oa: 'Zalo' };
const platformLabel = (p: string | undefined): string => (p ?? '').split(', ').filter(Boolean).map((x) => PLATFORM[x] ?? x).join(', ');

const money = (v: number | null): string => (v === null ? '—' : `${fmtNum(Math.round(v))} đ`);
const ratio = (a: number, b: number | null): number | null => (b && b > 0 ? a / b : null);
/** Biểu đồ để tiền theo triệu đồng cho trục phải gọn */
const mil = (v: number): number => Math.round(v / 100_000) / 10;

const CLOSE_TAG_HINT = (labels: string[]): string =>
  labels.length
    ? `Hội thoại mới từ quảng cáo đang gắn thẻ: ${labels.join(', ')}. Tính theo thẻ hiện có.`
    : 'Chưa có thẻ "Đã chốt đơn" (hoặc tương đương) trong hệ thống nên chưa tính được.';

/**
 * Ảnh thu nhỏ của quảng cáo: ảnh Meta đã đồng bộ; chưa có hoặc địa chỉ ảnh đã hết hạn thì lấy ảnh bài quảng cáo qua hội thoại
 * gần nhất của khách bấm quảng cáo đó (máy chủ hỏi Meta bằng token của trang và đệm); không có nữa thì ô xám.
 */
function AdThumb({ thumbnail, convId }: { thumbnail: string | null; convId: number | null }) {
  const sources = [thumbnail, convId ? `/api/pk/conversation/conversations/${convId}/post-picture` : null].filter((s): s is string => !!s);
  const [at, setAt] = useState(0);
  const src = sources[at];
  return src ? <img key={src} src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setAt((i) => i + 1)} /> : <span className="pk-st-ad-noimg" />;
}

const FILE: Record<View, string> = { ad: 'quang-cao-tung-quang-cao', post: 'quang-cao-theo-bai', day: 'quang-cao-theo-ngay', page: 'quang-cao-theo-gian' };

function columns(view: View, closeLabels: string[]): Col[] {
  const byAd = view === 'ad' || view === 'post';
  const noMoney = view === 'page' ? 'Chi phí và đơn Sapo không chia theo gian' : undefined;
  const first: Col =
    view === 'day'
      ? { key: 'name', title: 'Ngày', kind: 'date', locked: true, width: 130 }
      : view === 'page'
        ? { key: 'name', title: 'Gian', kind: 'text', locked: true, width: 240 }
        : {
            key: 'name', title: view === 'post' ? 'Bài quảng cáo' : 'Quảng cáo', kind: 'text', locked: true, width: 340,
            render: (r: ExportRow) => (
              <div className="pk-st-ad">
                <AdThumb thumbnail={r.thumbnail ? String(r.thumbnail) : null} convId={r.convId ? Number(r.convId) : null} />
                <div className="pk-st-ad-text">
                  <strong title={String(r.name ?? '')}>{r.name}</strong>
                  <small>
                    {r.adCount && Number(r.adCount) > 1 ? `${r.adCount} quảng cáo dùng bài này` : r.adId}
                    {r.post ? <> · <a href={`https://www.facebook.com/${String(r.post)}`} target="_blank" rel="noreferrer noopener">Xem bài</a></> : null}
                  </small>
                  {r.body ? <small className="pk-st-ad-body" title={String(r.body)}>{r.body}</small> : null}
                </div>
              </div>
            ),
          };
  const cols: Col[] = [first];
  if (byAd)
    cols.push({
      key: 'flags', title: 'Cần xem', kind: 'text', width: 260, emptyHint: false,
      render: (r: ExportRow) => (r.flags ? <span className="pk-st-flag">{String(r.flags).split('\n').map((t) => <span key={t}>{t}</span>)}</span> : null),
    });
  if (view === 'ad') cols.push({ key: 'campaign', title: 'Chiến dịch', kind: 'text', width: 200, hiddenByDefault: true }, { key: 'status', title: 'Trạng thái', kind: 'text', width: 110, hiddenByDefault: true });
  if (byAd) cols.push({ key: 'platform', title: 'Nền tảng', kind: 'text', width: 110, hiddenByDefault: true, emptyHint: false });
  cols.push({ key: 'spend', title: 'Chi phí', kind: 'num', width: 110, emptyHint: noMoney ?? 'Chưa có số liệu Meta' });
  if (view === 'day') cols.push({ key: 'revenueAll', title: 'Doanh thu toàn kênh', kind: 'num', width: 150, hiddenByDefault: true, emptyHint: 'Ngày này chưa có doanh thu toàn kênh từ Sapo' });
  cols.push(
    { key: 'sapoOrders', title: 'Đơn Sapo', kind: 'num', width: 90, emptyHint: noMoney ?? false },
    { key: 'sapoRevenue', title: 'Doanh thu Sapo', kind: 'num', width: 130, emptyHint: noMoney ?? false },
    { key: 'costPerOrder', title: 'Chi phí / đơn Sapo', kind: 'num', width: 140, emptyHint: noMoney ?? false },
    { key: 'roas', title: 'ROAS thực', kind: 'num', width: 100, emptyHint: noMoney ?? false },
  );
  if (byAd)
    cols.push(
      { key: 'touches', title: 'Hội thoại (lần bấm)', kind: 'num', width: 140 },
      { key: 'closeRate', title: 'Tỉ lệ chốt', kind: 'pct', width: 90, emptyHint: false },
    );
  cols.push(
    { key: 'newConv', title: 'Hội thoại mới', kind: 'num', width: 120 },
    { key: 'newCust', title: 'Khách mới', kind: 'num', width: 100 },
    { key: 'phones', title: 'Có SĐT', kind: 'num', hiddenByDefault: true },
    { key: 'phoneRate', title: 'Tỉ lệ có SĐT', kind: 'pct', width: 110, emptyHint: false },
    { key: 'avgRespMs', title: 'Phản hồi đầu TB', kind: 'dur', width: 130, hiddenByDefault: byAd, emptyHint: 'Chưa có hội thoại nào được nhân viên trả lời' },
    { key: 'closedTag', title: 'Gắn thẻ chốt', kind: 'num', width: 110, hiddenByDefault: true, emptyHint: CLOSE_TAG_HINT(closeLabels) },
  );
  if (byAd)
    cols.push(
      { key: 'metaConversations', title: 'Hội thoại Meta báo', kind: 'num', width: 130, hiddenByDefault: true, emptyHint: false },
      { key: 'metaOrders', title: 'Đơn Meta báo', kind: 'num', width: 110, hiddenByDefault: true, emptyHint: false },
      { key: 'reasons', title: 'Lý do không chốt nhiều nhất', kind: 'text', width: 280, emptyHint: 'Chưa chấm lý do cho hội thoại của quảng cáo này' },
    );
  return cols;
}

export function AdsTab() {
  const fresh = useStat<AdsResponse>('ads');
  const dash = useStat<AdsDashResponse>('ads-dashboard');
  const [view, setView] = useState<View>('ad');
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const a = fresh.data?.data;
  const d = dash.data?.data;
  const both = useMemo(() => (a && d ? { a, d } : null), [a, d]);
  const state = { data: both, loading: fresh.loading || dash.loading, error: fresh.error ?? dash.error };

  const table = useMemo(() => {
    const cols = columns(view, a?.closeLabels ?? []);
    if (!a || !d) return { cols, rows: [] as ExportRow[], total: undefined };
    return { cols, rows: tableRows(view, a, d, onlyFlagged, platformLabel), total: totalRow(a, d) };
  }, [a, d, view, onlyFlagged]);

  const byAd = view === 'ad' || view === 'post';

  return (
    <div className="pk-st-grid">
      <Loadable state={state} height={420}>
        {({ a: nc, d: data }) => {
          const t = data.total;
          const hasAds = data.status.adsAccounts > 0;
          const reasonSum = Object.values(data.reasonTotals).reduce((x, y) => x + y, 0);
          const lost = t.conversations - t.won;
          // Doanh thu toàn kênh đồng bộ dần theo ngày: kỳ có ngày chưa có số thì báo rõ và chỉ tính tỉ lệ trên những ngày đã có
          const cov = data.salesCoverage ?? { from: null, missingDays: 0, adRevenueCovered: t.adRevenue };
          const partial = data.status.salesStores > 0 && cov.missingDays > 0 && cov.from !== null;
          const noSalesInRange = data.status.salesStores > 0 && cov.missingDays > 0 && cov.from === null;
          const share = ratio(partial ? cov.adRevenueCovered : t.adRevenue, t.revenueAll);
          const fd = new Map(nc.byDay.map((x) => [x.key, x]));
          const hasCloseTag = nc.closeLabels.length > 0;
          return (
            <div className="pk-st-grid">
              {!hasAds && (
                <Alert type="info" showIcon message="Chưa kết nối tài khoản quảng cáo" description="Chi phí và đơn do Meta báo chưa có. Quản trị kết nối ở trang Kết nối, mục Quảng cáo. Hội thoại và đơn Sapo từ quảng cáo vẫn hiện bên dưới." action={<Link to="/connect?kenh=quang-cao"><Button size="small" type="primary">Kết nối quảng cáo</Button></Link>} />
              )}
              {hasAds && data.status.adsError && <Alert type="warning" showIcon message="Lần đồng bộ quảng cáo gần nhất bị lỗi" description={data.status.adsError} />}
              {data.status.salesStores === 0 && <Alert type="info" showIcon message="Chưa có doanh thu toàn kênh" description="botHub đọc doanh thu từ kết nối Sapo, mỗi 30 phút một lần. Vừa kết nối thì chờ lượt đọc đầu tiên." />}
              {partial && (
                <Alert
                  type="warning" showIcon message={`Doanh thu toàn kênh mới có từ ${fmtBucket(cov.from!).slice(0, 5)}, còn ${n(cov.missingDays)} ngày trong kỳ chưa có số`}
                  description="botHub đọc dần doanh thu các ngày cũ từ Sapo mỗi đêm. Trong lúc chờ, ô Doanh thu toàn kênh và biểu đồ chỉ gồm những ngày đã có; tỉ lệ doanh thu từ quảng cáo cũng chỉ tính trên những ngày đó."
                />
              )}
              {noSalesInRange && <Alert type="warning" showIcon message="Kỳ đang xem chưa có ngày nào có doanh thu toàn kênh" description="botHub đọc dần doanh thu các ngày cũ từ Sapo mỗi đêm. Chọn kỳ gần hơn hoặc xem lại sau." />}
              <Card title="Tổng quan quảng cáo" desc={`Đơn tạo trong ${data.attributionDays} ngày sau khi khách bấm quảng cáo được tính cho quảng cáo đó`}>
                <div className="pk-st-cells five">
                  <StatCell label="Doanh thu toàn kênh" value={noSalesInRange ? '—' : money(t.revenueAll)} hint={`${n(t.ordersAll)} đơn không huỷ trên mọi kênh, theo ngày tạo đơn${partial ? `; mới có số từ ${fmtBucket(cov.from!).slice(0, 5)}` : ''}`} />
                  <StatCell label="Doanh thu từ quảng cáo" value={money(t.adRevenue)} hint={`${n(t.adOrders)} đơn Sapo nối với hội thoại đến từ quảng cáo${share === null ? '' : `, bằng ${fmtRatio(share)} doanh thu toàn kênh${partial ? ' (chỉ tính những ngày đã có doanh thu toàn kênh)' : ''}`}`} />
                  <StatCell label="Chi phí quảng cáo" value={hasAds ? money(t.spend) : '—'} hint="Tổng chi phí của các tài khoản quảng cáo đã bật" />
                  <StatCell label="Đơn từ quảng cáo" value={`${n(t.adOrders)} / ${hasAds ? n(t.metaOrders) : '—'}`} hint="Số trước: đơn Sapo ghi nhận thực tế. Số sau: đơn do Meta báo (gồm cả đơn Meta tự quy cho quảng cáo)." />
                  <StatCell label="ROAS thực" value={hasAds && t.spend > 0 ? fmtNum(Math.round((t.adRevenue / t.spend) * 100) / 100) : '—'} hint={`Doanh thu Sapo từ quảng cáo chia chi phí.${hasAds && t.spend > 0 ? ` Theo Meta báo: ${fmtNum(Math.round((t.metaRevenue / t.spend) * 100) / 100)}.` : ''}`} />
                </div>
                <div className="pk-st-cells five pk-st-cells-gap">
                  <StatCell label="Hội thoại mới từ QC" value={n(nc.total.conversations)} hint={`Hội thoại bắt đầu trong kỳ khi khách bấm quảng cáo rồi nhắn tin. Tính cả khách cũ bấm lại thì có ${n(t.conversations)} hội thoại (lần bấm).`} />
                  <StatCell label="Khách mới từ QC" value={n(nc.total.newCust)} hint="Khách lần đầu nhắn tới gian và đến từ quảng cáo" />
                  <StatCell label="Tỉ lệ có SĐT" value={nc.total.phoneRate === null ? '—' : fmtRatio(nc.total.phoneRate)} hint={`${n(nc.total.phones)} / ${n(nc.total.conversations)} hội thoại mới có khách gửi số điện thoại`} />
                  <StatCell label="Phản hồi đầu TB" value={nc.total.avgRespMs === null ? '—' : fmtDuration(nc.total.avgRespMs)} hint={`Từ tin khách đầu tiên tới tin nhân viên đầu tiên, chỉ tính giờ làm việc. Có ${n(nc.total.responded)} hội thoại mới đã được nhân viên trả lời.`} />
                  <StatCell
                    label="Tỉ lệ chốt"
                    value={t.conversations ? fmtRatio(t.won / t.conversations) : '—'}
                    hint={`${n(t.won)} / ${n(t.conversations)} hội thoại (lần bấm) có đơn Sapo trong ${data.attributionDays} ngày sau lần bấm.${hasCloseTag ? ` Theo thẻ chốt: ${n(nc.total.closed)} hội thoại mới đang gắn thẻ ${nc.closeLabels.join(', ')}.` : ''}`}
                  />
                </div>
              </Card>
              <Card title="Hội thoại, doanh thu và chi phí theo ngày" desc="Cột: hội thoại mới từ quảng cáo (trục trái). Đường: tiền, đơn vị triệu đồng (trục phải).">
                <LineBarChart
                  labels={data.days.map((x) => x.day)}
                  fmtLabel={(k) => fmtBucket(k).slice(0, 5)}
                  series={[
                    { name: 'Hội thoại mới từ QC', color: '#722ed1', type: 'bar', values: data.days.map((x) => fd.get(x.day)?.conversations ?? 0) },
                    { name: 'Doanh thu toàn kênh (triệu đ)', color: '#1677ff', axis: 'r', values: data.days.map((x) => mil(x.revenueAll)) },
                    { name: 'Doanh thu từ quảng cáo (triệu đ)', color: '#13a36f', axis: 'r', values: data.days.map((x) => mil(x.adRevenue)) },
                    { name: 'Chi phí quảng cáo (triệu đ)', color: '#d9730d', axis: 'r', values: data.days.map((x) => mil(x.spend)) },
                  ]}
                />
                <LegendBottom
                  items={[
                    { name: 'Hội thoại mới từ QC', color: '#722ed1' },
                    { name: 'Doanh thu toàn kênh', color: '#1677ff' },
                    { name: 'Doanh thu từ quảng cáo', color: '#13a36f' },
                    { name: 'Chi phí quảng cáo', color: '#d9730d' },
                  ]}
                />
              </Card>
              <div className="pk-st-cells two">
                <Card title="Lý do không chốt" desc={`${n(lost)} hội thoại từ quảng cáo chưa có đơn, đã chấm lý do ${n(reasonSum)}. AI chấm mỗi ngày một lượt; nhân viên sửa được trong cửa sổ chat.`}>
                  {reasonSum === 0 ? (
                    <p className="pk-st-note">Chưa có hội thoại nào được chấm lý do trong khoảng ngày này.</p>
                  ) : (
                    <ul className="pk-st-bars">
                      {data.reasons.filter((r) => data.reasonTotals[r.key]).sort((x, y) => data.reasonTotals[y.key]! - data.reasonTotals[x.key]!).map((r) => (
                        <li key={r.key}>
                          <span>{r.label}</span>
                          <i><b style={{ width: `${Math.round((data.reasonTotals[r.key]! / reasonSum) * 100)}%` }} /></i>
                          <em>{n(data.reasonTotals[r.key]!)} · {fmtRatio(data.reasonTotals[r.key]! / reasonSum)}</em>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
                <Card title="Doanh thu theo nguồn đơn" desc="Nguồn đơn do Sapo ghi; đơn huỷ không tính">
                  {data.sources.length === 0 ? (
                    <p className="pk-st-note">Chưa có số liệu doanh thu trong khoảng ngày này.</p>
                  ) : (
                    <ul className="pk-st-bars">
                      {data.sources.slice(0, 10).map((s) => (
                        <li key={s.source || '-'}>
                          <span>{s.source || 'Không ghi nguồn'}</span>
                          <i><b style={{ width: `${t.revenueAll > 0 ? Math.round((s.revenue / t.revenueAll) * 100) : 0}%` }} /></i>
                          <em>{money(s.revenue)} · {n(s.orders)} đơn</em>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
              </div>
            </div>
          );
        }}
      </Loadable>
      <DataTable
        title={
          <Tabs
            size="small"
            activeKey={view}
            onChange={(k) => setView(k as View)}
            items={[
              { key: 'ad', label: 'Từng quảng cáo' },
              { key: 'post', label: 'Theo bài quảng cáo' },
              { key: 'day', label: 'Theo ngày' },
              { key: 'page', label: 'Theo gian' },
            ]}
          />
        }
        desc={
          byAd
            ? `Sắp theo chi phí. Hội thoại và đơn Sapo tính trên các gian đang chọn. "Hội thoại (lần bấm)" đếm mọi lần khách bấm quảng cáo trong kỳ, kể cả khách cũ bấm lại; "Hội thoại mới" chỉ đếm hội thoại bắt đầu trong kỳ.${d ? ` Cần xem: tiêu tiền ${d.flagNoOrderDays} ngày liền chưa có đơn Sapo, hoặc đơn Meta báo gấp ${d.flagMetaRatio} lần đơn Sapo (ngưỡng sửa ở Cài đặt bot → Cảnh báo và báo cáo → Quảng cáo trên Dashboard Ads).` : ''} Bật thêm cột ở Tuỳ chỉnh.`
            : view === 'day'
              ? 'Đơn Sapo tính theo ngày tạo đơn. Tỉ lệ chốt chỉ có khi xem theo quảng cáo. Bật thêm cột ở Tuỳ chỉnh.'
              : 'Meta không chia chi phí theo gian nên cột tiền để trống; dòng Tổng là của mọi gian đang chọn. Bật thêm cột ở Tuỳ chỉnh.'
        }
        name={FILE[view]}
        columns={table.cols}
        rows={table.rows}
        total={onlyFlagged && byAd ? undefined : table.total}
        loading={fresh.loading || dash.loading}
        controls={
          byAd ? (
            <label className="pk-st-flag-switch">
              <Switch size="small" checked={onlyFlagged} onChange={setOnlyFlagged} /> Chỉ quảng cáo cần xem{d ? ` (${d.flagged})` : ''}
            </label>
          ) : undefined
        }
        emptyText={onlyFlagged && byAd ? 'Không có quảng cáo nào cần xem trong khoảng ngày này' : 'Chưa có số liệu quảng cáo trong khoảng ngày này'}
      />
    </div>
  );
}
