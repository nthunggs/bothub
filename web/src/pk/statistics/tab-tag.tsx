// Tab Thẻ hội thoại: Top 5 thẻ đang được gắn (gắn − gỡ), tỉ lệ các thẻ, bảng theo ngày (hoặc theo giờ của hôm nay).
import { Input, Tabs } from 'antd';
import { Tag as TagIcon } from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import { useApi } from '../../api';
import { Donut, HBars, Legend, TONE_COLORS } from './charts';
import { DataTable, type Col } from './data-table';
import { fmtBucket, fmtRatio } from './format';
import { nowVn, rangeToApi } from './date-range';
import { statPath, useStat, useStatCtx } from './stat-context';
import type { TagResponse } from './types';
import { Card, Loadable, n } from './ui';

const color = (tone: number): string => TONE_COLORS[tone % TONE_COLORS.length]!;

export function TagTab() {
  const [view, setView] = useState<'detail' | 'today'>('detail');
  const [search, setSearch] = useState('');
  const { params } = useStatCtx();
  const detail = useStat<TagResponse>('tag', { mode: 'day' });
  const today = useApi<TagResponse>(
    view === 'today' ? statPath('tag', { ...params, ...rangeToApi([nowVn().startOf('day'), nowVn().endOf('day')]) }, { mode: 'hour' }) : null,
  );
  const table = view === 'today' ? today : detail;

  const { columns, rows, total } = useMemo(() => {
    const d = table.data?.data;
    const keys = d?.keys ?? [];
    const cols: Col[] = [
      {
        key: 'name',
        title: 'Thẻ hội thoại',
        kind: 'text',
        locked: true,
        width: 190,
        render: (r) => (
          <span className="pk-st-tagname">
            <TagIcon size={15} weight="fill" color={color(Number(r.tone ?? 0))} />
            {String(r.name)}
          </span>
        ),
      },
      ...keys.map((k): Col => ({ key: `b${k}`, title: view === 'today' ? `${k}h` : fmtBucket(k).slice(0, 5), kind: 'num', width: 70 })),
      { key: 'net', title: 'Tổng', kind: 'num', width: 80 },
    ];
    const q = search.trim().toLowerCase();
    const list = (d?.rows ?? [])
      .filter((r) => !q || r.name.toLowerCase().includes(q))
      .map((r) => ({ key: String(r.id), name: r.name, tone: r.tone, net: r.net, ...Object.fromEntries(keys.map((k) => [`b${k}`, r.byBucket[k] ?? 0])) }));
    const sum: Record<string, string | number> = { key: 'total', name: 'Tổng', net: list.reduce((s, r) => s + r.net, 0) };
    for (const k of keys) sum[`b${k}`] = list.reduce((s, r) => s + (Number(r[`b${k}` as keyof typeof r]) || 0), 0);
    return { columns: cols, rows: list, total: sum };
  }, [table.data, search, view]);

  return (
    <div className="pk-st-grid">
      <div className="pk-st-row">
        <Card title="Top 5 thẻ đang được gắn nhiều nhất" className="pk-st-col-1" extra={<Legend items={[{ name: 'Gắn', color: '#0b9c69' }, { name: 'Gỡ', color: '#98a2b3' }]} />}>
          <Loadable state={detail} height={200}>
            {(r) => (
              <HBars
                items={r.data.top5.map((l) => ({ label: l.name, value: Math.max(0, l.net), value2: l.detach, text: `${n(l.net)} (gắn ${n(l.attach)}, gỡ ${n(l.detach)})`, color: color(l.tone) }))}
                empty="Chưa có lượt gắn thẻ trong kỳ"
              />
            )}
          </Loadable>
          <div className="pk-st-note">Lượt gắn thực tế = số lần gắn − số lần gỡ. Thẻ hệ thống của bot không tính.</div>
        </Card>
        <Card title="Tỉ lệ các thẻ đang được gắn" className="pk-st-col-1">
          <Loadable state={detail} height={200}>
            {(r) =>
              r.data.share.some((s) => s.share > 0) ? (
                <div className="pk-st-donut-row">
                  <Donut
                    items={r.data.share.map((s) => ({ label: s.name, value: s.share, color: color(s.tone) }))}
                    center={<span className="pk-st-donut-num">{n(r.data.totalNet)}<small>lượt gắn thẻ</small></span>}
                  />
                  <ul className="pk-st-donut-legend">
                    {r.data.share
                      .filter((s) => s.share > 0)
                      .map((s) => (
                        <li key={s.id}>
                          <i style={{ background: color(s.tone) }} />
                          {s.name}
                          <b>{fmtRatio(s.share)}</b>
                        </li>
                      ))}
                  </ul>
                </div>
              ) : (
                <div className="pk-st-chart-empty static">Không có số liệu</div>
              )
            }
          </Loadable>
        </Card>
      </div>
      <DataTable
        title={
          <Tabs
            size="small"
            activeKey={view}
            onChange={(k) => setView(k as 'detail' | 'today')}
            items={[
              { key: 'detail', label: 'Thống kê chi tiết' },
              { key: 'today', label: 'Thống kê ngày hôm nay' },
            ]}
          />
        }
        name={view === 'today' ? 'thong-ke-the-hom-nay' : 'thong-ke-the-hoi-thoai'}
        loading={table.loading}
        columns={columns}
        rows={rows}
        total={total}
        controls={<Input.Search size="small" allowClear placeholder="Tìm kiếm thẻ hội thoại" style={{ width: 200 }} value={search} onChange={(e) => setSearch(e.target.value)} />}
        emptyText="Chưa có lượt gắn hoặc gỡ thẻ trong kỳ"
      />
    </div>
  );
}
