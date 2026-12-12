// Bài viết: danh sách bài có bình luận, lọc, sắp xếp, chủ đề, ẩn/bỏ qua bình luận, tải xuống.
import { ArrowClockwise, ArrowRight, ArrowSquareOut, CalendarBlank, ChatCircle, Check, Copy, DotsThree, MagnifyingGlass, Phone, Plus, Stack, Export, ChatsCircle } from '@phosphor-icons/react';
import { Alert, App as AntApp, Button, ConfigProvider, DatePicker, Dropdown, Input, Popover, Select, Table, Tag, Tooltip, message } from 'antd';
import type { MenuProps } from 'antd';
import { useEffect, useMemo, useState } from 'react';
import { api, ApiError, errMsg, useApi } from '../../api';
import type { PagesResponse } from '../../types';
import { PlatformLogo } from '../../pages/inbox/platform';
import { usePageScope } from '../page-scope';
import { pkPageTheme } from '../theme';
import { AutoInboxCell, hasAutoInbox } from './auto-inbox-cell';
import { PostModal } from './auto-inbox-post-modal';
import { SharedModal, type SharedTab } from './auto-inbox-shared-modal';
import { CommentsModal } from './comments-modal';
import { PostFiltersPanel } from './post-filters';
import { downloadPostCsv } from './posts-api';
import { bulkVisibilityText, fmtDateTime, fmtPostTime, listQuery, PAGE_SIZE, UNSUPPORTED, type BulkVisibilityResult } from './posts-lib';
import { PostThumb, usePostPreview } from './post-preview';
import './posts.css';
import { ZaloArticlesPanel } from './zalo-articles';
import type { HiddenMode, PostFilters, PostItem, PostsResponse } from './types';

const INITIAL: PostFilters = { q: '', type: 'all', flag: null, sort: 'latest', topics: [], from: null, to: null, autoInbox: false };
const NEED_SHARED = 'Gian chưa có Mẫu chung. Soạn và lưu ở đây, bài vừa chọn sẽ được bật.';
const HIDE_NOTE = 'Áp dụng cho bình luận mới của bài từ bây giờ (Facebook, Instagram). Bình luận đã có thì dùng "Ẩn các bình luận đã có".';

function TopicCell({ post, topics, onSave }: { post: PostItem; topics: string[]; onSave: (topic: string | null) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  return (
    <span onClick={(e) => e.stopPropagation()}>
      {post.topic ? <Tag color="blue">{post.topic}</Tag> : null}
      <Popover
        open={open}
        onOpenChange={(v) => post.can_write && setOpen(v)}
        trigger="click"
        title="Chủ đề của bài"
        content={
          <Select
            autoFocus
            showSearch
            allowClear
            style={{ width: 220 }}
            placeholder="Chọn hoặc gõ chủ đề mới"
            value={post.topic ?? undefined}
            options={topics.map((t) => ({ value: t, label: t }))}
            onSelect={(v: string) => void onSave(v).then(() => setOpen(false))}
            onClear={() => void onSave(null).then(() => setOpen(false))}
            filterOption={(input, opt) => String(opt?.value ?? '').toLowerCase().includes(input.toLowerCase())}
            // Gõ chủ đề mới rồi Enter
            onInputKeyDown={(e) => {
              const v = (e.target as HTMLInputElement).value.trim();
              if (e.key === 'Enter' && v && !topics.includes(v)) void onSave(v.slice(0, 40)).then(() => setOpen(false));
            }}
          />
        }
      >
        <Tooltip title={post.can_write ? 'Gắn chủ đề' : 'Chỉ Trưởng nhóm CS trở lên gắn được chủ đề'}>
          <Button className="pk-po-plus" disabled={!post.can_write} aria-label="Gắn chủ đề" icon={<Plus size={16} />} />
        </Tooltip>
      </Popover>
    </span>
  );
}

/** Ô "Nội dung bài viết": ảnh thu nhỏ, dòng đầu là chữ của bài (chưa lấy được thì mã bài), ngày, số bình luận, liên kết. */
function PostCell({ post: p, onCopy }: { post: PostItem; onCopy: (ref: string) => Promise<void> }) {
  const preview = usePostPreview(p);
  const text = preview?.message.trim().replace(/\s+/g, ' ') ?? '';
  const url = preview?.permalink_url ?? p.url;
  return (
    <div className="pk-po-cell">
      <PostThumb post={p} preview={preview} />
      <div className="pk-po-text">
        <div className="pk-po-title" title={text || undefined}>
          {text ? text : <>{p.is_video ? 'Video' : 'Bài viết'} <span className="ref">{p.post_ref}</span></>}
          {p.ignored ? <Tag className="pk-po-flag">Bỏ qua bình luận</Tag> : null}
          {p.hidden_comments !== 'none' ? <Tag className="pk-po-flag">{p.hidden_comments === 'all' ? 'Ẩn bình luận' : 'Ẩn bình luận có SĐT'}</Tag> : null}
        </div>
        <div className="pk-po-time" title={`Bình luận gần nhất ${fmtDateTime(p.last_at)}`}>
          {fmtPostTime(p.first_at)}
          {text ? <span className="pk-po-ref"> · {p.is_video ? 'Video' : 'Bài viết'} {p.post_ref}</span> : null}
        </div>
        <div className="pk-po-stats" onClick={(e) => e.stopPropagation()}>
          <Tooltip title="Bình luận"><span><ChatCircle size={16} />{p.comment_count}</span></Tooltip>
          <Tooltip title="Bình luận có số điện thoại"><span><Phone size={16} />{p.phone_count}</span></Tooltip>
          <Tooltip title="Sao chép ID"><Button type="text" icon={<Copy size={16} />} onClick={() => void onCopy(p.post_ref)}>Sao chép ID</Button></Tooltip>
          {url ? (
            <Tooltip title="Xem bài trên nền tảng"><Button type="text" aria-label="Xem bài trên nền tảng" icon={<ArrowSquareOut size={16} />} href={url} target="_blank" rel="noopener noreferrer" /></Tooltip>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function PostsPage() {
  const scope = usePageScope();
  const [filters, setFilters] = useState<PostFilters>(INITIAL);
  const [searchText, setSearchText] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<PostItem | null>(null);
  // Auto inbox: hộp Mẫu chung (kèm lời nhắc và bài chờ bật), bánh răng của một bài, bài đang đổi công tắc
  const [shared, setShared] = useState<{ pageId: number; notice: string | null; enable: PostItem | null; tab?: SharedTab } | null>(null);
  const [sharedVersion, setSharedVersion] = useState(0);
  const [gear, setGear] = useState<PostItem | null>(null);
  const [toggling, setToggling] = useState<string | null>(null);
  const pages = useApi<PagesResponse>('/pages');
  const autoPages = useMemo(
    () => (pages.data?.groups ?? []).flatMap((g) => g.pages).filter((pg) => scope.ids.includes(pg.id) && pg.channel_kind === 'meta' && hasAutoInbox(pg.platform)),
    [pages.data, scope.ids],
  );

  useEffect(() => {
    const t = setTimeout(() => setFilters((f) => (f.q === searchText ? f : { ...f, q: searchText })), 300);
    return () => clearTimeout(t);
  }, [searchText]);
  const change = (patch: Partial<PostFilters>): void => {
    setFilters((f) => ({ ...f, ...patch }));
    setPage(1);
  };

  const path = scope.ids.length ? listQuery(scope.ids, filters, (page - 1) * PAGE_SIZE) : null;
  const { data, loading, error, reload } = useApi<PostsResponse>(path);
  // Phạm vi chỉ gồm gian Zalo OA: ẩn bảng bài có bình luận, chỉ còn bảng bài viết Zalo OA
  const [onlyZalo, setOnlyZalo] = useState(false);
  // Bài đang mở bánh răng, lấy bản mới nhất từ danh sách để công tắc ở đầu hộp theo kịp sau khi bật tắt
  const gearLive = useMemo(() => (gear ? data?.items.find((x) => x.page_id === gear.page_id && x.post_ref === gear.post_ref) ?? gear : null), [gear, data]);
  const topicNames = useMemo(() => (data?.topics ?? []).map((t) => t.topic), [data]);

  const patch = async (p: PostItem, body: { topic?: string | null; ignored?: boolean; hidden_comments?: HiddenMode }, note?: string): Promise<void> => {
    try {
      await api('/pk/posts', { method: 'PATCH', body: { page_id: p.page_id, ref: p.post_ref, ...body } });
      if (note) message.info(note);
      reload();
    } catch (e) {
      message.error(errMsg(e));
    }
  };

  /** Ẩn hoặc hiện ngay các bình luận khách đã có của bài (mỗi lượt tối đa 200 bình luận). */
  const visibility = async (p: PostItem, action: 'hide' | 'show'): Promise<void> => {
    const hide = message.loading(action === 'hide' ? 'Đang ẩn bình luận…' : 'Đang hiện lại bình luận…', 0);
    try {
      const r = await api<BulkVisibilityResult>(`/pk/settings/${p.page_id}/tools/comment-visibility`, { method: 'POST', body: { post_ref: p.post_ref, action } });
      message.info(bulkVisibilityText(action, r));
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      hide();
    }
  };

  /** Bật hoặc tắt Auto inbox của một bài. Gian chưa lưu Mẫu chung (409) thì mở hộp Mẫu chung kèm lời nhắc, lưu xong bật tiếp bài này. */
  const toggleAuto = async (p: PostItem, on: boolean): Promise<void> => {
    const key = `${p.page_id}:${p.post_ref}`;
    setToggling(key);
    try {
      await api(`/pk/auto-inbox/${p.page_id}/posts/${p.post_ref}/enabled`, { method: 'PUT', body: { enabled: on } });
      message.success(on ? 'Đã bật Auto inbox cho bài' : 'Đã tắt Auto inbox của bài');
      reload();
    } catch (e) {
      if (on && e instanceof ApiError && e.status === 409) setShared({ pageId: p.page_id, notice: NEED_SHARED, enable: p });
      else message.error(errMsg(e));
    } finally {
      setToggling(null);
    }
  };

  const sharedSaved = (): void => {
    const next = shared?.enable ?? null;
    setShared(null);
    setSharedVersion((v) => v + 1);
    if (next) void toggleAuto(next, true);
    else reload();
  };

  const openShared = (): void => {
    if (autoPages.length === 1) setShared({ pageId: autoPages[0]!.id, notice: null, enable: null });
  };

  const download = async (p: PostItem, kind: 'phones' | 'comments'): Promise<void> => {
    try {
      await downloadPostCsv(p.page_id, p.post_ref, kind);
    } catch (e) {
      message.error(errMsg(e));
    }
  };

  const menu = (p: PostItem): MenuProps => {
    const noWrite = p.can_write ? undefined : 'Chỉ Trưởng nhóm CS trở lên đổi được';
    const check = (on: boolean) => (on ? <Check size={14} /> : <span style={{ width: 14, display: 'inline-block' }} />);
    return {
      items: [
        { key: 'ignore', icon: check(p.ignored), disabled: !p.can_write, title: noWrite, label: 'Bỏ qua bình luận', onClick: () => void patch(p, { ignored: !p.ignored }) },
        { key: 'hide-all', icon: check(p.hidden_comments === 'all'), disabled: !p.can_write, title: noWrite ?? HIDE_NOTE, label: 'Ẩn tất cả bình luận', onClick: () => void patch(p, { hidden_comments: p.hidden_comments === 'all' ? 'none' : 'all' }, HIDE_NOTE) },
        { key: 'hide-phone', icon: check(p.hidden_comments === 'phone'), disabled: !p.can_write, title: noWrite ?? HIDE_NOTE, label: 'Ẩn bình luận có số điện thoại', onClick: () => void patch(p, { hidden_comments: p.hidden_comments === 'phone' ? 'none' : 'phone' }, HIDE_NOTE) },
        ...(p.platform === 'facebook' || p.platform === 'instagram'
          ? [
              { key: 'hide-now', icon: check(false), disabled: !p.can_write, title: noWrite, label: 'Ẩn các bình luận đã có', onClick: () => void visibility(p, 'hide') },
              { key: 'show-now', icon: check(false), disabled: !p.can_write, title: noWrite, label: 'Hiện lại bình luận đã ẩn', onClick: () => void visibility(p, 'show') },
            ]
          : []),
        { type: 'divider' as const },
        { key: 'phones', disabled: !p.can_export_phones, title: p.can_export_phones ? undefined : 'Chỉ Quản trị tải xuống được số điện thoại', label: 'Tải xuống số điện thoại', onClick: () => void download(p, 'phones') },
        { key: 'comments', disabled: !p.can_export_comments, title: p.can_export_comments ? undefined : 'Chỉ Trưởng nhóm CS trở lên tải xuống được bình luận', label: 'Tải xuống bình luận', onClick: () => void download(p, 'comments') },
      ],
    };
  };

  const copyId = async (ref: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(ref);
      message.success('Đã sao chép ID');
    } catch {
      message.error('Không sao chép được, hãy chép tay');
    }
  };

  // <AntApp> cấp message, modal cho các hộp con dùng AntApp.useApp() (hộp bánh răng, hộp Mẫu chung); thiếu nó thì message.success không tồn tại
  return (
    <ConfigProvider theme={pkPageTheme}>
    <AntApp component={false}>
    <div className="pk-po">
      <div className="pk-po-wrap">
      <div className="pk-po-bar">
        <h1>Quản lý bài viết</h1>
        <div className="pk-po-bar-row">
          <Input className="pk-po-search" allowClear placeholder="Tìm kiếm bài viết" prefix={<MagnifyingGlass size={20} />} value={searchText} onChange={(e) => setSearchText(e.target.value)} />
          <span className="sp" />
          {autoPages.length > 1 ? (
            <Dropdown trigger={['click']} menu={{ items: autoPages.map((pg) => ({ key: String(pg.id), label: pg.name, onClick: () => setShared({ pageId: pg.id, notice: null, enable: null }) })) }}>
              <Button className="pk-ai-barbtn" icon={<ChatsCircle size={18} />}>Mẫu chung</Button>
            </Dropdown>
          ) : (
            <Tooltip title={autoPages.length ? undefined : 'Chọn một gian Facebook hoặc Instagram để soạn Mẫu chung'}>
              <span><Button className="pk-ai-barbtn" icon={<ChatsCircle size={18} />} disabled={!autoPages.length} onClick={openShared}>Mẫu chung</Button></span>
            </Tooltip>
          )}
          <Button className="pk-ai-barbtn" type={filters.autoInbox ? 'primary' : 'default'} aria-pressed={filters.autoInbox} onClick={() => change({ autoInbox: !filters.autoInbox })}>
            Đang bật Auto inbox<span className="pk-ai-count-tag">{data?.auto_inbox_on ?? 0}</span>
          </Button>
          <Tooltip title={`Gộp bài viết: ${UNSUPPORTED}`}><span><Button className="pk-po-ibtn" disabled aria-label="Gộp bài viết" icon={<Stack size={18} />} /></span></Tooltip>
          <Tooltip title={`Xuất file: ${UNSUPPORTED}. Tải từng bài ở menu …`}><span><Button className="pk-po-ibtn" disabled aria-label="Xuất file" icon={<Export size={18} />} /></span></Tooltip>
          <Tooltip title="Làm mới"><Button className="pk-po-ibtn" aria-label="Làm mới" icon={<ArrowClockwise size={18} className={loading ? 'pk-spin' : undefined} />} onClick={reload} /></Tooltip>
          <DatePicker.RangePicker
            className="pk-po-range"
            placeholder={['Ngày bắt đầu', 'Ngày kết thúc']}
            allowClear
            format="DD/MM/YYYY"
            prefix={<CalendarBlank size={20} />}
            suffixIcon={null}
            separator={<ArrowRight size={16} color="#344054" />}
            onChange={(v) => change({ from: v?.[0]?.format('YYYY-MM-DD') ?? null, to: v?.[1]?.format('YYYY-MM-DD') ?? null })}
          />
        </div>
      </div>
      <div className="pk-po-cols">
      <PostFiltersPanel value={filters} topics={data?.topics ?? []} onChange={change} />
      <section className="pk-po-main">
        <div className="pk-po-table">
          <ZaloArticlesPanel pageIds={scope.ids} onlyZalo={setOnlyZalo} />
          {error && !onlyZalo ? <Alert style={{ margin: 12 }} type="error" showIcon message={error} action={<Button size="small" onClick={reload}>Thử lại</Button>} /> : null}
          {/* Bố cục cố định: cột nội dung nhận phần còn lại, chữ bài dài bị cắt bằng dấu … chứ không đẩy các cột khác ra ngoài */}
          {onlyZalo ? null : (
          <Table<PostItem>
            tableLayout="fixed"
            rowKey={(p) => `${p.page_id}:${p.post_ref}`}
            loading={loading}
            dataSource={data?.items ?? []}
            locale={{ emptyText: 'Chưa có bài viết nào có bình luận' }}
            onRow={(p) => ({ onClick: () => setOpen(p) })}
            pagination={{ current: page, pageSize: PAGE_SIZE, total: data?.total ?? 0, showSizeChanger: false, hideOnSinglePage: true, onChange: setPage }}
            columns={[
              {
                title: 'Nội dung bài viết',
                key: 'content',
                render: (_: unknown, p) => <PostCell post={p} onCopy={copyId} />,
              },
              {
                title: 'Chủ đề',
                key: 'topic',
                width: 101,
                align: 'center',
                render: (_: unknown, p) => <TopicCell post={p} topics={topicNames} onSave={(topic) => patch(p, { topic })} />,
              },
              {
                title: 'Auto inbox',
                key: 'auto-inbox',
                width: 130,
                align: 'center',
                render: (_: unknown, p) => (
                  <AutoInboxCell post={p} onGear={() => setGear(p)} />
                ),
              },
              {
                title: 'Người tạo',
                key: 'owner',
                width: 141,
                render: (_: unknown, p) => (
                  <span className="pk-po-owner" title={p.page_name}>
                    <PlatformLogo platform={p.platform} size={24} />
                    <span>{p.page_name}</span>
                  </span>
                ),
              },
              {
                title: 'Thao tác',
                key: 'act',
                width: 110,
                align: 'center',
                render: (_: unknown, p) => (
                  <span onClick={(e) => e.stopPropagation()}>
                    <Dropdown menu={menu(p)} trigger={['click']} placement="bottomRight">
                      <Button className="pk-po-more" type="text" aria-label="Thao tác" icon={<DotsThree size={20} weight="bold" />} />
                    </Dropdown>
                  </span>
                ),
              },
            ]}
          />
          )}
        </div>
      </section>
      </div>
      </div>
      <CommentsModal post={open} onClose={() => setOpen(null)} />
      <SharedModal pageId={shared?.pageId ?? null} notice={shared?.notice} initialTab={shared?.tab} onClose={() => setShared(null)} onSaved={sharedSaved} />
      <PostModal
        post={gearLive} busy={gearLive !== null && toggling === `${gearLive.page_id}:${gearLive.post_ref}`} onToggle={(p, on) => void toggleAuto(p, on)}
        onClose={() => setGear(null)} onSaved={reload} onOpenShared={(pageId, tab) => setShared({ pageId, notice: null, enable: null, tab })} sharedVersion={sharedVersion}
      />
    </div>
    </AntApp>
    </ConfigProvider>
  );
}
