// Màn hội thoại kiểu Pancake: dải lọc 52px | danh sách 399px | khung chat | cột phải. Chỉ máy tính (từ 1280px).
import { App as AntApp, Result, Spin } from 'antd';
import { Chats } from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, useApi } from '../../api';
import { useUser } from '../../auth';
import { useInboxAlerts } from '../../pages/inbox/alerts';
import type { QuickReply } from '../../pages/inbox/quick-reply-utils';
import { useLive } from '../../pages/inbox/use-live';
import type { Summary } from '../../pages/inbox/types';
import { usePageScope } from '../page-scope';
import { ChatPane } from './chat-pane';
import { ColResizer, useColWidths } from './col-resizer';
import { ConvList } from './conv-list';
import { EMPTY_FILTERS, toQuery, type Filters } from './filters';
import { FilterRail } from './filter-rail';
import { InfoPanel } from './info-panel';
import { OrderBuilder } from './order-builder';
import type { ComposerInsert, InsertResult } from './product-format';
import { DEFAULT_PREFS, type ConvDetailResponse, type PkLabel, type PkPrefs } from './types';
import { useConvList } from './use-conv-list';
import './conversation.css';

const HEARTBEAT_MS = 30_000;

function Page() {
  const { message } = AntApp.useApp();
  const user = useUser();
  const scope = usePageScope();
  const [sp, setSp] = useSearchParams();
  const selected = Number(sp.get('c')) > 0 ? Number(sp.get('c')) : null;
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [texts, setTexts] = useState<Record<number, string>>({});
  // Màn tạo đơn kiểu Sapo Social đang mở cho hội thoại này (danh sách hội thoại thu lại, chat thu hẹp)
  const [builderFor, setBuilderFor] = useState<number | null>(null);
  // Vừa đóng màn tạo đơn của hội thoại này: cột phải mở sẵn tab đơn (nơi có gợi ý bán thêm sau khi duyệt)
  const [builderClosedFor, setBuilderClosedFor] = useState<number | null>(null);

  const idsCsv = scope.ids.join(',');
  const pageQuery = idsCsv ? `?page_ids=${idsCsv}` : '';
  const prefsRes = useApi<{ prefs: PkPrefs }>(idsCsv ? `/pk/conversation/prefs${pageQuery}` : null);
  const prefs = prefsRes.data?.prefs ?? DEFAULT_PREFS;
  const labelsRes = useApi<{ labels: PkLabel[] }>('/pk/conversation/labels');
  const labels = labelsRes.data?.labels ?? [];
  const qrRes = useApi<{ items: QuickReply[] }>('/inbox/quick-replies');

  // Điều kiện lọc nhiều thẻ lấy theo cài đặt của gian, lần đầu có cài đặt
  const tagModeSet = useRef(false);
  useEffect(() => {
    if (!prefsRes.data || tagModeSet.current) return;
    tagModeSet.current = true;
    if (prefs.label_filter_mode === 'and') setFilters((f) => ({ ...f, tagMode: 'and' }));
  }, [prefsRes.data, prefs.label_filter_mode]);

  const qs = useMemo(() => toQuery(filters, scope.ids, { unreadFirst: prefs.push_unread_top }).toString(), [filters, scope.ids, prefs.push_unread_top]);
  const list = useConvList(qs);

  const pick = useCallback(
    (id: number | null): void => {
      const next = new URLSearchParams(sp);
      if (id === null) next.delete('c');
      else next.set('c', String(id));
      setSp(next);
    },
    [sp, setSp],
  );

  const detail = useLive<ConvDetailResponse>(selected ? `/pk/conversation/conversations/${selected}` : null);
  const reloadAll = useCallback(() => {
    detail.reload();
    list.reload();
  }, [detail, list]);

  // Mở hội thoại: đã đọc cho riêng mình, ghi "đang xem"; có tin khách mới khi đang mở thì đọc tiếp
  const conv = detail.data?.conversation ?? null;
  // Dòng của hội thoại đang mở trên danh sách luôn khớp với hội thoại đang mở (kể cả khi dòng nằm ở trang đã nối)
  const patchRow = list.patch;
  useEffect(() => {
    if (conv) patchRow(conv);
  }, [conv, patchRow]);
  const acked = useRef<{ id: number; at: string | null } | null>(null);
  useEffect(() => {
    if (!conv || selected !== conv.id) return;
    const prev = acked.current;
    if (prev && prev.id === conv.id && prev.at === conv.last_customer_at) return;
    acked.current = { id: conv.id, at: conv.last_customer_at };
    api(`/pk/conversation/conversations/${conv.id}/open`, { method: 'POST' }).then(() => list.reload()).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conv?.id, conv?.last_customer_at, selected]);
  useEffect(() => {
    if (selected === null) acked.current = null;
  }, [selected]);
  useEffect(() => {
    if (!selected) return;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') api(`/pk/conversation/conversations/${selected}/view`, { method: 'POST' }).catch(() => undefined);
    }, HEARTBEAT_MS);
    return () => clearInterval(t);
  }, [selected]);

  useEffect(() => setBuilderFor((b) => (b === selected ? b : null)), [selected]);

  // Hội thoại không còn thấy được (ra ngoài phạm vi hoặc đã xoá): bỏ chọn
  useEffect(() => {
    if (selected && detail.error && /Không thấy/.test(detail.error)) pick(null);
  }, [selected, detail.error, pick]);

  // Âm báo, thông báo máy tính theo cài đặt của gian
  const summary = useLive<Summary>('/inbox/summary', { background: true });
  const alerts = useInboxAlerts(summary.data?.last_customer_message_id, summary.data?.unread_total, summary.data?.latest, (id) => pick(id));
  useEffect(() => {
    if (prefsRes.data && prefs.notify_sound === 'off' && !alerts.muted && localStorage.getItem('inbox_sound_muted') === null) alerts.toggleMute();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefsRes.data, prefs.notify_sound]);
  useEffect(() => {
    if (!prefsRes.data || !prefs.notify_browser || typeof Notification === 'undefined') return;
    if (localStorage.getItem('inbox_notify') !== null || Notification.permission !== 'default') return;
    // Trình duyệt chỉ cho hỏi quyền sau một lần bấm
    const ask = (): void => void alerts.toggleNotify();
    window.addEventListener('pointerdown', ask, { once: true });
    return () => window.removeEventListener('pointerdown', ask);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefsRes.data, prefs.notify_browser]);

  const nextUnread = useCallback((): void => {
    if (prefs.enter_twice_next_unread !== 'enter_twice') return;
    const next = list.rows.find((r) => r.unread > 0 && r.id !== selected);
    if (next) pick(next.id);
    else void message.info('Không còn hội thoại chưa đọc');
  }, [prefs.enter_twice_next_unread, list.rows, selected, pick, message]);

  // Ô soạn đang mở đăng ký hàm chèn; tab Sản phẩm ở cột phải gọi qua đây
  const insertRef = useRef<ComposerInsert | null>(null);
  const insertToComposer = useCallback((snippet: string): InsertResult => insertRef.current?.(snippet) ?? 'no_composer', []);

  // Nút lọc trên thẻ bài viết: danh sách chỉ còn bình luận của bài đó; bấm lại thì bỏ lọc
  const postFilter = useMemo(() => ({
    active: filters.source === 'post' && filters.sourceIds.length === 1 ? filters.sourceIds[0]! : null,
    onToggle: (postId: string): void => setFilters((f) => (f.source === 'post' && f.sourceIds.length === 1 && f.sourceIds[0] === postId
      ? { ...f, source: null, sourceIds: [] }
      : { ...f, q: '', kind: 'comment', comment: f.comment ?? 'all', source: 'post', sourceIds: [postId], sourceMode: 'or' })),
  }), [filters.source, filters.sourceIds]);

  const setText = useCallback((t: string): void => {
    if (selected !== null) setTexts((p) => ({ ...p, [selected]: t }));
  }, [selected]);

  const cols = useColWidths(user.id);

  if (scope.ids.length === 0) {
    return <div className="pk-conv"><Result status="404" title="Chưa chọn gian" subTitle="Chọn gian ở Bảng điều khiển để xem hội thoại." /></div>;
  }

  const builderOpen = builderFor !== null && builderFor === selected && !!detail.data;
  // Độ rộng cột do từng người tự kéo (nhớ trong trình duyệt); chưa kéo thì dùng mặc định của giao diện
  const px = (v: number | undefined): string | undefined => (v === undefined ? undefined : `${v}px`);
  const colStyle = { '--pk-list-w': px(cols.widths.list), '--pk-info-w': px(cols.widths.info), '--pk-ob-chat-w': px(cols.widths.obChat) } as React.CSSProperties;

  return (
    <div className={`pk-conv${builderOpen ? ' pk-conv--builder' : ''}`} style={colStyle}>
      <FilterRail
        filters={filters} onChange={setFilters} total={list.total} pageQuery={pageQuery}
        muted={alerts.muted} onToggleMute={alerts.toggleMute} notifyOn={alerts.notify === 'on'}
        onToggleNotify={() => void alerts.toggleNotify().then((s) => message.info(s === 'on' ? 'Đã bật thông báo máy tính' : s === 'blocked' ? 'Trình duyệt đang chặn thông báo, mở khoá ở cài đặt trình duyệt' : s === 'unsupported' ? 'Trình duyệt không hỗ trợ thông báo' : 'Đã tắt thông báo máy tính'))}
      />
      <ConvList
        rows={list.rows} loading={list.loading} error={list.error} loadingMore={list.loadingMore} loadMore={list.loadMore} onReload={list.reload}
        selected={selected} onPick={pick} filters={filters} onFilters={setFilters} labels={labels} merged={scope.merged} me={user.id}
        showAssignee={prefs.show_assignee} showViewer={prefs.show_viewer} fullTagName={prefs.full_label_name}
      />
      {!builderOpen && <ColResizer col="list" side="left" label="Độ rộng danh sách hội thoại" onChange={(v) => cols.set('list', v)} />}
      <div className="pk-chat-col">
        {selected === null && (
          <>
            <div className="pk-chat-blank-head" />
            <div className="pk-chat-empty"><Chats size={24} weight="fill" aria-hidden /> Xin chọn 1 hội thoại từ danh sách bên trái</div>
          </>
        )}
        {selected !== null && !detail.data && !detail.error && <div className="pk-chat-empty"><Spin /></div>}
        {selected !== null && !detail.data && detail.error && <div className="pk-chat-empty"><Result status="warning" title={detail.error} /></div>}
        {selected !== null && detail.data && (
          <ChatPane
            key={selected} detail={detail.data} me={{ id: user.id, name: user.display_name }} prefs={prefs} labels={labels} quickReplies={qrRes.data?.items ?? []}
            text={texts[selected] ?? ''} onText={setText} onChanged={reloadAll} onPick={pick} onDeselect={() => pick(null)} onEmptyEnterTwice={nextUnread} insertRef={insertRef} postFilter={postFilter}
          />
        )}
      </div>
      {builderOpen
        ? <ColResizer col="obChat" side="left" label="Độ rộng khung chat khi tạo đơn" onChange={(v) => cols.set('obChat', v)} />
        : <ColResizer col="info" side="right" label="Độ rộng cột thông tin" onChange={(v) => cols.set('info', v)} />}
      {builderOpen && detail.data ? (
        <OrderBuilder key={selected} conv={detail.data.conversation} onChanged={reloadAll} onClose={() => { setBuilderClosedFor(selected); setBuilderFor(null); }} />
      ) : (
        <InfoPanel
          conv={detail.data?.conversation ?? null} onChanged={reloadAll} onInsert={insertToComposer} onErased={() => { pick(null); list.reload(); }}
          onOpenBuilder={() => setBuilderFor(selected)} startTab={builderClosedFor !== null && builderClosedFor === selected ? 'order' : undefined}
        />
      )}
    </div>
  );
}

export function ConversationPage() {
  return (
    <AntApp className="pk-conv-app">
      <Page />
    </AntApp>
  );
}
