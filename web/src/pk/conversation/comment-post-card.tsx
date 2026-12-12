// Thẻ bài viết ghim trên đầu khung chat: bài được bình luận (hội thoại bình luận Facebook/Instagram/TikTok) hoặc bài của quảng cáo khách bấm rồi nhắn tin.
// Ảnh nhỏ, chữ bài (2 dòng, bấm để mở rộng), ngày đăng, liên kết "Xem bài viết". Nhân viên cần thấy bài mới trả lời đúng được.
// Máy chủ hỏi nền tảng và đệm; không lấy được thì một dòng mờ nói lý do. Ảnh đi qua máy chủ bot (CSP chỉ cho nạp từ chính nó). Thẻ thấp, không đẩy ô soạn ra khỏi màn hình.
// Hội thoại bình luận có nút lọc: danh sách bên trái chỉ còn các bình luận của cùng bài viết này.
import { Skeleton, Tooltip } from 'antd';
import { Funnel, Image as ImageIcon, Megaphone, TextAa } from '@phosphor-icons/react';
import { useState } from 'react';
import { useApi } from '../../api';
import { fmtDateTime } from './utils';

interface PostRes {
  post: { post_id: string; message: string; created_time: string | null; permalink_url: string | null; picture: string | null; kind: string | null } | null;
  /** Hội thoại tin nhắn của khách bấm quảng cáo: mã và tên quảng cáo */
  ad?: { id: string; title: string | null };
  reason?: string;
}

/** Lọc danh sách hội thoại theo bài viết đang xem */
export interface PostFilter {
  /** Mã bài đang lọc (null = không lọc theo bài) */
  active: string | null;
  onToggle: (postId: string) => void;
}

const KIND_TEXT: Record<string, string> = { photo: 'Ảnh', video: 'Video', link: 'Liên kết', status: 'Bài chữ' };

/** Nút lọc danh sách theo bài viết (hình phễu); đang lọc thì tô đậm, bấm lại để bỏ lọc */
function FilterButton({ filter, postId }: { filter: PostFilter; postId: string }) {
  const on = filter.active === postId;
  return (
    <Tooltip title={on ? 'Bỏ lọc theo bài viết này' : 'Lọc các hội thoại theo bài viết này'}>
      <button type="button" className={`pk-post-filter${on ? ' on' : ''}`} aria-pressed={on} aria-label="Lọc các hội thoại theo bài viết này" onClick={() => filter.onToggle(postId)}>
        <Funnel size={14} weight={on ? 'fill' : 'regular'} />
      </button>
    </Tooltip>
  );
}

export function CommentPostCard({ convId, filter, postId }: { convId: number; filter?: PostFilter; /** Mã bài của hội thoại bình luận: không đọc được bài vẫn lọc được theo bài */ postId?: string | null }) {
  const { data, loading, error } = useApi<PostRes>(`/pk/conversation/conversations/${convId}/post`);
  const [open, setOpen] = useState(false);
  const [imgBad, setImgBad] = useState(false);
  if (loading && !data) return <div className="pk-post pk-post-skel" aria-busy><Skeleton active title={false} paragraph={{ rows: 2, width: ['40%', '80%'] }} /></div>;
  const lone = filter && postId ? <FilterButton filter={filter} postId={postId} /> : null;
  if (error || !data) return <div className="pk-post pk-post-none" role="note">Không lấy được nội dung bài viết{lone}</div>;
  const p = data.post;
  if (!p) return <div className="pk-post pk-post-none" role="note">Không lấy được nội dung bài viết{data.reason ? `: ${data.reason}` : ''}{lone}</div>;
  const ad = data.ad;
  return (
    <div className={`pk-post${ad ? ' pk-post-ad' : ''}`} role="note" aria-label={ad ? 'Quảng cáo khách đã bấm' : 'Bài viết của bình luận'}>
      {/* Bài chỉ có chữ (chữ trên nền màu của Facebook cũng vậy): Meta không trả ảnh hay màu nền, nên ô nhỏ tự vẽ lại mấy chữ đầu của bài trên nền màu */}
      <span className={`pk-post-thumb${!p.picture && p.kind === 'status' ? ' text' : ''}`} title={!p.picture && p.kind === 'status' ? 'Bài chỉ có chữ (Facebook không có ảnh cho loại bài này); ô này vẽ lại mấy chữ đầu của bài' : undefined}>
        {p.picture && !imgBad
          ? <img src={p.picture} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setImgBad(true)} />
          : p.kind === 'status' ? (p.message ? <span className="pk-post-thumb-words" aria-hidden>{p.message.slice(0, 60)}</span> : <><TextAa size={20} aria-hidden /><small>Bài chữ</small></>) : <ImageIcon size={22} aria-hidden />}
      </span>
      <span className="pk-post-main">
        {ad && (
          <span className="pk-post-adline"><Megaphone size={14} weight="fill" aria-hidden /> <span className="pk-clip">Khách đến từ quảng cáo{ad.title ? `: ${ad.title}` : ''}</span></span>
        )}
        {(p.message || !ad) && (
          <button type="button" className={`pk-post-text${open ? ' open' : ''}`} onClick={() => setOpen(!open)} title={open ? 'Thu gọn' : 'Bấm để xem đủ'}>
            {p.message || <span className="pk-dim">Bài không có chữ{p.kind ? ` (${KIND_TEXT[p.kind] ?? p.kind})` : ''}</span>}
          </button>
        )}
        <span className="pk-post-meta pk-dim">
          {ad ? `Mã quảng cáo ${ad.id}` : p.created_time ? `Đăng ${fmtDateTime(p.created_time)}` : 'Bài viết'}
          {ad && p.created_time && <> · Đăng {fmtDateTime(p.created_time)}</>}
          {p.permalink_url && <> · <a href={p.permalink_url} target="_blank" rel="noopener noreferrer">Xem bài viết</a></>}
          {!ad && filter && (postId ?? p.post_id) && <FilterButton filter={filter} postId={postId ?? p.post_id} />}
        </span>
      </span>
    </div>
  );
}
