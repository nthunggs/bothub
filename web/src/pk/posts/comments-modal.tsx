// Hộp bình luận của một bài: tìm, lọc bình luận có SĐT, bấm một bình luận để mở hội thoại tương ứng.
import { ArrowSquareOut, MagnifyingGlass, Phone, Printer, Receipt, Tray, X } from '@phosphor-icons/react';
import { Alert, Button, Input, Modal, Spin, Tooltip } from 'antd';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errMsg } from '../../api';
import { fmtDateTime, UNSUPPORTED } from './posts-lib';
import type { CommentsResponse, PostComment, PostItem } from './types';

const SIZE = 50;

export function CommentsModal({ post, onClose }: { post: PostItem | null; onClose: () => void }) {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [phoneOnly, setPhoneOnly] = useState(false);
  const [items, setItems] = useState<PostComment[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 300);
    return () => clearTimeout(t);
  }, [q]);

  const load = async (offset: number): Promise<void> => {
    if (!post) return;
    setLoading(true);
    try {
      const p = new URLSearchParams({ page_id: String(post.page_id), ref: post.post_ref, limit: String(SIZE), offset: String(offset) });
      if (debounced.trim()) p.set('q', debounced.trim());
      if (phoneOnly) p.set('phone', '1');
      const r = await api<CommentsResponse>(`/pk/posts/comments?${p.toString()}`);
      setItems((cur) => (offset === 0 ? r.items : [...cur, ...r.items]));
      setTotal(r.total);
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setItems([]);
    setTotal(0);
    if (post) void load(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [post?.page_id, post?.post_ref, debounced, phoneOnly]);

  useEffect(() => {
    if (!post) {
      setQ('');
      setDebounced('');
      setPhoneOnly(false);
    }
  }, [post]);

  return (
    <Modal
      open={post !== null}
      onCancel={onClose}
      footer={null}
      width="calc(100vw - 128px)"
      style={{ top: 30, paddingBottom: 0 }}
      destroyOnClose
      className="pk-po-cm-modal"
      classNames={{ mask: 'pk-po-mask' }}
      closeIcon={<X size={20} />}
      title="Tất cả bình luận của bài đăng này"
    >
      <div className="pk-po-cm-label">Bình luận</div>
      <div className="pk-po-cm-bar">
        <Input className="pk-po-search" allowClear placeholder="Tìm kiếm bình luận" prefix={<MagnifyingGlass size={20} />} value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="sp" />
        <Tooltip title={UNSUPPORTED}><span><Button type="primary" disabled icon={<Printer size={20} />}>Tự động in</Button></span></Tooltip>
        <Tooltip title="Xem bài viết">
          <span><Button className="pk-po-ibtn" aria-label="Xem bài viết" disabled={!post?.url} icon={<ArrowSquareOut size={18} />} href={post?.url ?? undefined} target="_blank" rel="noopener noreferrer" /></span>
        </Tooltip>
        <Tooltip title="Lọc có số điện thoại">
          <Button className="pk-po-ibtn" aria-label="Lọc có số điện thoại" aria-pressed={phoneOnly} type={phoneOnly ? 'primary' : 'default'} icon={<Phone size={18} />} onClick={() => setPhoneOnly((v) => !v)} />
        </Tooltip>
        <Tooltip title={`In tất cả các tập tin: ${UNSUPPORTED}`}><span><Button className="pk-po-ibtn" aria-label="In tất cả các tập tin" disabled icon={<Printer size={18} />} /></span></Tooltip>
        <Tooltip title={`Xem danh sách đơn hàng: ${UNSUPPORTED}`}><span><Button className="pk-po-ibtn" aria-label="Xem danh sách đơn hàng" disabled icon={<Receipt size={18} />} /></span></Tooltip>
      </div>
      {error ? <Alert type="error" showIcon message={error} action={<Button size="small" onClick={() => void load(0)}>Thử lại</Button>} /> : null}
      <div className="pk-po-cm-list">
        {items.map((c) => (
          <div
            key={c.id}
            role="button"
            tabIndex={0}
            className="pk-po-cm"
            title="Mở hội thoại"
            onClick={() => post && navigate(`/p/${post.page_id}?c=${c.conversation_id}`)}
            onKeyDown={(e) => e.key === 'Enter' && post && navigate(`/p/${post.page_id}?c=${c.conversation_id}`)}
          >
            <span className="av">{(c.customer_name?.trim()[0] ?? '?').toUpperCase()}</span>
            <div>
              <div className="pk-po-who">{c.customer_name || 'Khách'}<span className="pk-po-at">{fmtDateTime(c.at)}</span></div>
              {c.phones.length ? <div>{c.phones.map((ph) => <span key={ph} className="ph"><Phone size={12} weight="fill" />{ph}</span>)}</div> : null}
              <div className="tx">{c.text}</div>
            </div>
          </div>
        ))}
        {loading ? <div style={{ textAlign: 'center', padding: 12 }}><Spin /></div> : null}
        {!loading && !items.length && !error ? <div className="pk-po-cm-empty"><Tray size={48} color="#98a2b3" />Trống</div> : null}
        {!loading && items.length < total ? (
          <div style={{ textAlign: 'center' }}>
            <Button onClick={() => void load(items.length)}>Xem thêm ({total - items.length})</Button>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
