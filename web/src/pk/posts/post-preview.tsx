// Ảnh thu nhỏ và mấy chữ đầu của bài trong danh sách Bài viết. Danh sách chỉ có mã bài (dựng từ bình luận), nên từng dòng hỏi
// nội dung bài qua đường sẵn có của khung chat (/pk/conversation/conversations/:id/post, máy chủ hỏi nền tảng và đệm 30 phút).
// Tải dần, tối đa 4 bài cùng lúc, nhớ kết quả theo bài trong lúc trang còn mở để lật trang, lọc lại không hỏi lần nữa.
import { Article, Newspaper, VideoCamera } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import type { PostItem } from './types';

export interface PostPreview {
  message: string;
  picture: string | null;
  permalink_url: string | null;
  kind: string | null;
}
interface PostRes {
  post: (PostPreview & { post_id: string; created_time: string | null }) | null;
  reason?: string;
}

const MAX_PARALLEL = 4;
/** null = đã hỏi nhưng nền tảng không trả được bài (bài đã xoá, hết quyền…) */
const done = new Map<string, PostPreview | null>();
const pending = new Map<string, Promise<PostPreview | null>>();
const waiting: (() => void)[] = [];
let running = 0;

const keyOf = (p: Pick<PostItem, 'page_id' | 'post_ref'>): string => `${p.page_id}:${p.post_ref}`;

function slot(): Promise<void> {
  if (running < MAX_PARALLEL) {
    running += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => waiting.push(resolve));
}
function release(): void {
  const next = waiting.shift();
  if (next) next();
  else running -= 1;
}

function load(p: PostItem): Promise<PostPreview | null> {
  const key = keyOf(p);
  const hit = pending.get(key);
  if (hit) return hit;
  const job = slot()
    .then(() => api<PostRes>(`/pk/conversation/conversations/${p.sample_conversation_id}/post`))
    .then((r) => (r.post ? { message: r.post.message, picture: r.post.picture, permalink_url: r.post.permalink_url, kind: r.post.kind } : null))
    // Lỗi mạng hay hết quyền xem hội thoại: coi như không có, dòng vẫn hiện mã bài như cũ
    .catch(() => null)
    .then((v) => {
      done.set(key, v);
      pending.delete(key);
      release();
      return v;
    });
  pending.set(key, job);
  return job;
}

/** Nội dung bài của một dòng: undefined khi đang tải, null khi không lấy được. */
export function usePostPreview(p: PostItem): PostPreview | null | undefined {
  const key = keyOf(p);
  const [value, setValue] = useState<PostPreview | null | undefined>(() => done.get(key));
  useEffect(() => {
    const cached = done.get(key);
    if (cached !== undefined) {
      setValue(cached);
      return;
    }
    let alive = true;
    setValue(undefined);
    void load(p).then((v) => alive && setValue(v));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return value;
}

/** Ô ảnh thu nhỏ: ảnh bài nếu có; bài chỉ có chữ thì vẽ mấy chữ đầu; chưa có hoặc không lấy được thì biểu tượng như cũ. */
export function PostThumb({ post: p, preview }: { post: PostItem; preview: PostPreview | null | undefined }) {
  const [bad, setBad] = useState(false);
  const picture = preview?.picture && !bad ? preview.picture : null;
  const words = !picture && preview?.kind === 'status' && preview.message ? preview.message.slice(0, 40) : null;
  return (
    <span className={`pk-po-thumb${picture ? ' has-img' : ''}${words ? ' text' : ''}${preview === undefined ? ' loading' : ''}`}>
      {picture ? (
        <img src={picture} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBad(true)} />
      ) : words ? (
        <span className="words" aria-hidden>{words}</span>
      ) : p.is_video ? (
        <VideoCamera size={22} />
      ) : (
        <Newspaper size={22} />
      )}
      <span className="badge" style={{ background: p.is_video ? '#eb2f96' : '#faad14' }}>
        {p.is_video ? <VideoCamera size={13} weight="fill" /> : <Article size={13} weight="fill" />}
      </span>
    </span>
  );
}
