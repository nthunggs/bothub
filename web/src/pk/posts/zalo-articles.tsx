// Bài viết của Zalo OA trong màn Bài viết: chỉ đọc (tiêu đề, ảnh bìa, lượt xem, lượt chia sẻ, trạng thái, liên kết).
// Zalo không có API đọc hay trả lời bình luận của bài viết OA nên ở đây không có các thao tác bình luận như Facebook;
// chỉ có bật, tắt bình luận của cả bài (Quản trị): máy chủ nhờ cầu nối đọc bài rồi gửi lại nguyên nội dung với bình luận mới.
// Chỉ hiện khi phạm vi đang xem có gian Zalo OA; mỗi gian một bảng, lật trang hỏi lại máy chủ (máy chủ đệm 5 phút).
import { ArrowSquareOut, Article, ChatCircle, Eye, ShareNetwork, VideoCamera } from '@phosphor-icons/react';
import { Alert, Button, Modal, Popconfirm, Segmented, Skeleton, Switch, Table, Tag, Tooltip, message } from 'antd';
import { useEffect, useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { PlatformLogo } from '../../pages/inbox/platform';
import { fmtPostTime } from './posts-lib';

interface ZaloArticle {
  id: string;
  type: 'normal' | 'video';
  title: string;
  status: 'show' | 'hide';
  views: number;
  shares: number;
  created_at: string | null;
  updated_at: string | null;
  thumb: string | null;
  url: string | null;
}
interface ZaloPage {
  page_id: number;
  page_name: string;
  articles: ZaloArticle[];
  total: number;
  /** Người đang xem được bật, tắt bình luận của bài (Quản trị của gian) */
  can_set_comment: boolean;
  /** Lý do không lấy được bài (thiếu quyền, cầu nối chưa cập nhật…); null khi lấy được */
  reason: string | null;
}
interface Resp { pages: ZaloPage[] }

// Zalo trả tối đa 10 bài mỗi lần gọi (lỗi -201 "maximum limit is 10")
const PAGE_SIZE = 10;
const fmtNum = (n: number): string => n.toLocaleString('vi-VN');

function Thumb({ a }: { a: ZaloArticle }) {
  const [bad, setBad] = useState(false);
  return (
    <span className={`pk-po-thumb${a.thumb && !bad ? ' has-img' : ''}`}>
      {a.thumb && !bad ? <img src={a.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBad(true)} /> : a.type === 'video' ? <VideoCamera size={22} /> : <Article size={22} />}
    </span>
  );
}

interface ArticleInfo {
  article: { id: string; type: 'normal' | 'video'; title: string; comment: 'show' | 'hide'; editable: boolean; blocked: string | null } | null;
  reason: string | null;
}

/** Hộp bật, tắt bình luận của một bài: hỏi Zalo trạng thái hiện tại, đổi thì xác nhận trước vì Zalo nhận lại cả bài. */
function CommentModal({ pageId, article: a, canSet, onClose }: { pageId: number; article: ZaloArticle; canSet: boolean; onClose: () => void }) {
  const info = useApi<ArticleInfo>(`/pk/posts/zalo-article?page_id=${pageId}&id=${encodeURIComponent(a.id)}`);
  const [busy, setBusy] = useState(false);
  const cur = info.data?.article ?? null;
  const on = cur?.comment === 'show';
  const set = (next: boolean): void => {
    setBusy(true);
    api<{ changed: boolean }>('/pk/posts/zalo-article/comment', { method: 'POST', body: { page_id: pageId, id: a.id, comment: next ? 'show' : 'hide' } })
      .then((r) => {
        message.success(r.changed ? `Đã ${next ? 'bật' : 'tắt'} bình luận của bài. Zalo cần ít phút để cập nhật` : 'Bài đã ở đúng trạng thái này');
        // Zalo xử lý nền: chờ một nhịp rồi hỏi lại trạng thái thật
        window.setTimeout(info.reload, 2500);
      })
      .catch((e: unknown) => message.error(errMsg(e)))
      .finally(() => setBusy(false));
  };
  const lock = !canSet ? 'Chỉ Quản trị bật, tắt được bình luận' : cur && !cur.editable ? cur.blocked ?? 'Bài này không đổi qua API được' : null;
  return (
    <Modal open centered title="Bình luận của bài viết" onCancel={onClose} footer={<Button onClick={onClose}>Đóng</Button>} destroyOnClose>
      <p style={{ marginTop: 0, fontWeight: 500 }}>{a.title || `Bài ${a.id}`}</p>
      {info.loading && !info.data ? <Skeleton active title={false} paragraph={{ rows: 2 }} /> : null}
      {info.error ? <Alert type="error" showIcon message={info.error} /> : null}
      {info.data && !cur ? <Alert type="warning" showIcon message={`Chưa đọc được bài: ${info.data.reason ?? 'không rõ lý do'}.`} /> : null}
      {cur ? (
        <>
          <div className="pk-po-zalo-switch">
            <Popconfirm
              disabled={!!lock || busy}
              title={on ? 'Tắt bình luận của bài này?' : 'Bật bình luận của bài này?'}
              description={<div style={{ maxWidth: 320 }}>Zalo không có lệnh đổi riêng bình luận. botHub đọc bài rồi gửi lại nguyên nội dung, chỉ đổi bình luận. Lần đầu nên thử trên một bài ít quan trọng và mở bài kiểm lại.</div>}
              okText={on ? 'Tắt bình luận' : 'Bật bình luận'}
              cancelText="Thôi"
              onConfirm={() => set(!on)}
            >
              <Switch checked={on} loading={busy} disabled={!!lock} aria-label="Cho phép bình luận ở bài này" />
            </Popconfirm>
            <span>{on ? 'Đang cho bình luận' : 'Đang tắt bình luận'}</span>
          </div>
          {lock ? <Alert type="info" showIcon style={{ marginTop: 12 }} message={`Không đổi được ở đây: ${lock}.${cur.editable ? '' : ' Đổi trong OA Manager của Zalo.'}`} /> : null}
          <p className="pk-po-ref" style={{ margin: '12px 0 0' }}>Zalo không cho đọc, trả lời, ẩn hay xoá từng bình luận qua API; chỉ bật hoặc tắt bình luận của cả bài.</p>
        </>
      ) : null}
    </Modal>
  );
}

/** Bảng bài viết của một gian Zalo OA. Trang đầu lấy từ lời gọi chung; lật trang, đổi loại thì hỏi riêng gian này. */
function PageArticles({ first, type }: { first: ZaloPage; type: 'normal' | 'video' }) {
  const [page, setPage] = useState(1);
  const [commentOf, setCommentOf] = useState<ZaloArticle | null>(null);
  const more = useApi<Resp>(page > 1 ? `/pk/posts/zalo-articles?page_ids=${first.page_id}&type=${type}&limit=${PAGE_SIZE}&offset=${(page - 1) * PAGE_SIZE}` : null);
  const cur = page > 1 ? more.data?.pages[0] ?? null : first;
  const reason = cur?.reason ?? (page > 1 ? more.error : null);
  return (
    <div className="pk-po-zalo-page">
      <div className="pk-po-zalo-head">
        <PlatformLogo platform="zalo_oa" size={22} />
        <b>{first.page_name}</b>
        {first.reason ? null : <span className="pk-po-ref">{fmtNum(first.total)} {type === 'video' ? 'video' : 'bài viết'}</span>}
      </div>
      {reason ? <Alert type="warning" showIcon style={{ margin: '0 16px 12px' }} message={`Chưa lấy được bài viết: ${reason}.`} /> : null}
      {!first.reason ? (
        <Table<ZaloArticle>
          tableLayout="fixed"
          rowKey="id"
          loading={page > 1 && more.loading}
          dataSource={cur?.articles ?? []}
          locale={{ emptyText: type === 'video' ? 'OA chưa có video nào' : 'OA chưa có bài viết nào' }}
          pagination={{ current: page, pageSize: PAGE_SIZE, total: first.total, showSizeChanger: false, hideOnSinglePage: true, onChange: setPage }}
          columns={[
            {
              title: 'Nội dung bài viết',
              key: 'content',
              render: (_: unknown, a) => (
                <div className="pk-po-cell">
                  <Thumb a={a} />
                  <div className="pk-po-text">
                    <div className="pk-po-title" title={a.title}>
                      {a.title || <span className="ref">Bài chưa có tiêu đề</span>}
                      {a.status === 'hide' ? <Tag className="pk-po-flag">Đang ẩn</Tag> : null}
                    </div>
                    <div className="pk-po-time">{a.created_at ? fmtPostTime(a.created_at) : 'Chưa rõ ngày đăng'}<span className="pk-po-ref"> · Mã {a.id}</span></div>
                    <div className="pk-po-stats">
                      <Tooltip title="Lượt xem"><span><Eye size={16} />{fmtNum(a.views)}</span></Tooltip>
                      <Tooltip title="Lượt chia sẻ"><span><ShareNetwork size={16} />{fmtNum(a.shares)}</span></Tooltip>
                      {a.type === 'normal' ? <Tooltip title="Xem, bật hoặc tắt bình luận của bài"><Button type="text" icon={<ChatCircle size={16} />} onClick={() => setCommentOf(a)}>Bình luận</Button></Tooltip> : null}
                      {a.url ? (
                        <Tooltip title="Xem bài trên Zalo"><Button type="text" aria-label="Xem bài trên Zalo" icon={<ArrowSquareOut size={16} />} href={a.url} target="_blank" rel="noopener noreferrer" /></Tooltip>
                      ) : null}
                    </div>
                  </div>
                </div>
              ),
            },
            { title: 'Cập nhật', key: 'updated', width: 190, render: (_: unknown, a) => <span className="pk-po-time">{a.updated_at ? fmtPostTime(a.updated_at) : ''}</span> },
          ]}
        />
      ) : null}
      {commentOf ? <CommentModal pageId={first.page_id} article={commentOf} canSet={first.can_set_comment} onClose={() => setCommentOf(null)} /> : null}
    </div>
  );
}

/** Khối bài viết Zalo OA của các gian đang xem. `onlyZalo` báo cho màn Bài viết khi mọi gian đang xem đều là Zalo OA. */
export function ZaloArticlesPanel({ pageIds, onlyZalo }: { pageIds: number[]; onlyZalo: (all: boolean) => void }) {
  const [type, setType] = useState<'normal' | 'video'>('normal');
  const { data, error } = useApi<Resp>(pageIds.length ? `/pk/posts/zalo-articles?page_ids=${pageIds.join(',')}&type=${type}&limit=${PAGE_SIZE}` : null);
  const pages = data?.pages ?? [];
  // Mọi gian đang xem đều là Zalo OA: màn Bài viết ẩn bảng bài có bình luận (Zalo OA không có bình luận để quản lý)
  const all = pages.length > 0 && pages.length === pageIds.length;
  useEffect(() => onlyZalo(all), [all, onlyZalo]);
  if (error) return <Alert style={{ margin: 12 }} type="error" showIcon message={`Không tải được bài viết Zalo OA: ${error}`} />;
  if (!pages.length) return null;
  return (
    <div className="pk-po-zalo">
      <div className="pk-po-zalo-bar">
        <span className="pk-po-zalo-title">Bài viết Zalo OA</span>
        <Segmented size="small" aria-label="Loại nội dung" value={type} onChange={(v) => setType(v as 'normal' | 'video')} options={[{ value: 'normal', label: 'Bài viết' }, { value: 'video', label: 'Video' }]} />
        <span className="pk-po-ref">Zalo không cho đọc hay trả lời từng bình luận của bài viết OA qua API; chỉ bật, tắt được bình luận của cả bài.</span>
      </div>
      {pages.map((p) => <PageArticles key={`${p.page_id}:${type}`} first={p} type={type} />)}
    </div>
  );
}
