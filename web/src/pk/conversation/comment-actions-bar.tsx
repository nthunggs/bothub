// Hàng nút dưới bình luận khách (như Pancake): "Thích" (page thích / bỏ thích bình luận, chỉ Facebook) và "Nhắn riêng" (gửi một tin
// Messenger/Instagram gắn với bình luận, mỗi bình luận một lần trong 7 ngày). Luôn hiện dưới bình luận, không cần rê chuột.
import { App, Button, Input, Popconfirm, Popover, Select, Tooltip } from 'antd';
import { ChatCircleText, Eye, EyeSlash, ThumbsUp, Trash } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { api, errMsg } from '../../api';
import { fillTemplate, type QuickReply } from '../../pages/inbox/quick-reply-utils';
import { commentActionsFor, commentBarPinned, privateReplyMax, privateReplyState } from './comment-actions';
import type { ConvDetailRow, PkMsg } from './types';
import { fillPancakeVars, fmtDateTime } from './utils';

interface Props {
  conv: ConvDetailRow;
  m: PkMsg;
  meName: string;
  quickReplies: QuickReply[];
  onChanged: () => void;
  /** Mở hội thoại Messenger/Instagram của khách */
  onOpenConversation: (id: number) => void;
}

const commentPath = (convId: number, commentId: string, action: string): string => `/inbox/conversations/${convId}/comments/${encodeURIComponent(commentId)}/${action}`;

export function CommentActionsBar({ conv, m, meName, quickReplies, onChanged, onOpenConversation }: Props) {
  const { message } = App.useApp();
  const acts = commentActionsFor(conv, m);
  // Trạng thái tạm sau khi bấm, tới khi tải lại thấy trạng thái thật từ máy chủ
  const [liked, setLiked] = useState<boolean | null>(null);
  const [likeBusy, setLikeBusy] = useState(false);
  const [modBusy, setModBusy] = useState(false);
  // Trạng thái ẩn, xoá hiện ngay khi bấm (không chờ máy chủ và lượt tải lại hội thoại); máy chủ báo lỗi thì trả về như cũ
  const [hiddenLocal, setHiddenLocal] = useState<boolean | null>(null);
  const [deletedLocal, setDeletedLocal] = useState(false);
  useEffect(() => setHiddenLocal(null), [m.comment_hidden]);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Gian tích "Trả lời bình luận khi nhắn riêng": xưng hô cho câu trả lời tự động, chọn sẵn theo giới tính đã lưu hoặc đoán theo tên
  const prc = conv.private_reply_comment ?? null;
  const [gender, setGender] = useState<'male' | 'female' | 'unknown'>(prc?.gender ?? 'unknown');
  useEffect(() => setGender(prc?.gender ?? 'unknown'), [prc?.gender, conv.id]);
  // Tải lại thấy trạng thái thật (người khác vừa bấm, hoặc lần bấm của mình đã ghi): bỏ trạng thái tạm
  useEffect(() => setLiked(null), [m.comment_liked]);
  if (!m.comment_id || (!acts.like && !acts.privateReply && !acts.moderate)) return null;
  const commentId = m.comment_id;
  // Bình luận đã bị xoá khỏi bài: chỉ ghi nhận, không còn thao tác nào
  if (m.comment_deleted || deletedLocal) {
    return <div className="pk-cmt-acts pinned"><span className="pk-cmt-act done"><Trash size={14} /> Đã xoá khỏi bài</span></div>;
  }
  const isHidden = hiddenLocal ?? Boolean(m.comment_hidden);
  const moderate = async (action: 'hide' | 'unhide' | 'delete'): Promise<void> => {
    if (modBusy) return;
    setModBusy(true);
    const before = isHidden;
    if (action === 'delete') setDeletedLocal(true);
    else setHiddenLocal(action === 'hide');
    try {
      if (action === 'delete') await api(`/inbox/conversations/${conv.id}/comments/${encodeURIComponent(commentId)}`, { method: 'DELETE' });
      else await api(commentPath(conv.id, commentId, 'hide'), { method: action === 'hide' ? 'POST' : 'DELETE' });
      onChanged();
    } catch (e) {
      if (action === 'delete') setDeletedLocal(false);
      else setHiddenLocal(before);
      void message.error(errMsg(e));
    } finally {
      setModBusy(false);
    }
  };
  const isLiked = liked ?? Boolean(m.comment_liked);
  const prState = privateReplyState(m);
  const max = privateReplyMax(conv.platform);

  const toggleLike = async (): Promise<void> => {
    if (likeBusy) return;
    const next = !isLiked;
    setLikeBusy(true);
    setLiked(next);
    try {
      await api(commentPath(conv.id, commentId, 'like'), { method: next ? 'POST' : 'DELETE' });
      onChanged();
    } catch (e) {
      setLiked(!next);
      void message.error(errMsg(e));
    } finally {
      setLikeBusy(false);
    }
  };

  const fill = (body: string): string =>
    fillPancakeVars(fillTemplate(body, { ten: conv.customer_name, gian: conv.page_name, toi: meName }), { customer: conv.customer_name, staff: meName, page: conv.page_name });

  const send = async (): Promise<void> => {
    const t = text.trim();
    if (!t || sending) return;
    setSending(true);
    setErr(null);
    try {
      const r = await api<{ ok: boolean; inbox_conversation_id: number | null; comment_reply?: { sent: boolean; note?: string } }>(
        commentPath(conv.id, commentId, 'private-reply'), { method: 'POST', body: prc ? { text: t, gender } : { text: t } });
      setOpen(false);
      setText('');
      const inboxId = r.inbox_conversation_id;
      void message.success({
        content: (
          <span>
            Đã nhắn riêng cho khách{r.comment_reply?.sent ? ' và trả lời bình luận' : ''}
            {inboxId !== null && (
              <Button type="link" size="small" onClick={() => onOpenConversation(inboxId)}>Mở hộp thư</Button>
            )}
          </span>
        ),
        duration: 6,
      });
      if (r.comment_reply && !r.comment_reply.sent) void message.warning(`Tin nhắn riêng đã gửi, nhưng chưa trả lời được bình luận${r.comment_reply.note ? ` (${r.comment_reply.note})` : ''}. Hãy trả lời bình luận bằng tay.`, 8);
      onChanged();
    } catch (e) {
      setErr(errMsg(e));
      onChanged();
    } finally {
      setSending(false);
    }
  };

  const form = (
    <div className="pk-pr-form">
      {quickReplies.length > 0 && (
        <Select
          size="small" showSearch allowClear placeholder="Chọn mẫu trả lời nhanh" value={null} className="pk-pr-quick"
          options={quickReplies.map((q) => ({ value: q.id, label: `/${q.shortcut} · ${q.body.slice(0, 60)}` }))}
          filterOption={(input, o) => String(o?.label ?? '').toLowerCase().includes(input.trim().toLowerCase())}
          onChange={(id: number | null) => {
            const q = quickReplies.find((x) => x.id === id);
            if (q) setText(fill(q.body).slice(0, max));
          }}
        />
      )}
      <Input.TextArea
        autoFocus value={text} onChange={(e) => setText(e.target.value)} maxLength={max} showCount autoSize={{ minRows: 3, maxRows: 8 }}
        placeholder="Nội dung tin nhắn riêng gửi vào Messenger/Instagram của khách"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send();
        }}
      />
      <div className="pk-pr-hint">Meta chỉ cho nhắn riêng một lần cho mỗi bình luận, trong 7 ngày kể từ lúc khách bình luận. Khách trả lời thì tin về hộp thư Messenger/Instagram.</div>
      {prc && (
        <label className="pk-pr-auto">
          <span>Gửi xong trang tự trả lời bình luận này theo mẫu, xưng hô</span>
          <Select
            size="small" value={gender} onChange={setGender} popupMatchSelectWidth={false}
            options={[{ value: 'male', label: prc.male }, { value: 'female', label: prc.female }, { value: 'unknown', label: prc.unknown }]}
          />
        </label>
      )}
      {err && <div className="pk-send-err" role="alert">{err}</div>}
      <div className="pk-pr-actions">
        <Button size="small" onClick={() => setOpen(false)}>Huỷ</Button>
        <Button size="small" type="primary" loading={sending} disabled={!text.trim()} onClick={() => void send()}>Gửi</Button>
      </div>
    </div>
  );

  return (
    <div className={`pk-cmt-acts${open || commentBarPinned({ comment_liked: isLiked, private_replied_at: m.private_replied_at, comment_hidden: isHidden }) ? ' pinned' : ''}`}>
      {isHidden && (
        <Tooltip title="botHub đã ẩn bình luận này trên trang: người bình luận và bạn bè họ vẫn thấy, người khác không thấy">
          <span className="pk-cmt-act done"><EyeSlash size={14} /> Đã ẩn</span>
        </Tooltip>
      )}
      {acts.like && (
        <button type="button" className={`pk-cmt-act${isLiked ? ' on' : ''}`} aria-pressed={isLiked} aria-busy={likeBusy} onClick={() => void toggleLike()} title={isLiked ? 'Bấm để bỏ thích' : 'Page thích bình luận này'}>
          <ThumbsUp size={14} weight={isLiked ? 'fill' : 'regular'} /> {isLiked ? 'Đã thích' : 'Thích'}
        </button>
      )}
      {acts.privateReply && prState === 'sent' && (
        <span className="pk-cmt-act done">
          <ChatCircleText size={14} weight="fill" /> Đã nhắn riêng{m.private_replied_at ? ` · ${fmtDateTime(m.private_replied_at)}` : ''}
          {m.private_reply_conversation_id ? (
            <button type="button" className="pk-cmt-link" onClick={() => onOpenConversation(m.private_reply_conversation_id!)}>Mở hộp thư</button>
          ) : null}
        </span>
      )}
      {acts.privateReply && prState === 'expired' && (
        <Tooltip title="Bình luận đã quá 7 ngày, Meta không cho nhắn riêng nữa">
          <span className="pk-cmt-act" aria-disabled="true"><ChatCircleText size={14} /> Nhắn riêng</span>
        </Tooltip>
      )}
      {acts.privateReply && prState === 'open' && (
        <Popover open={open} onOpenChange={(v) => { setOpen(v); if (v) setErr(null); }} trigger="click" placement="bottomLeft" title="Nhắn riêng cho khách" content={form} destroyOnHidden>
          <button type="button" className="pk-cmt-act" aria-haspopup="dialog" aria-expanded={open}>
            <ChatCircleText size={14} /> Nhắn riêng
          </button>
        </Popover>
      )}
      {/* Kiểm duyệt bình luận: đặt cuối hàng, tách khỏi nhóm trả lời bằng một vạch mảnh; Xoá là thao tác không quay lại được nên có hỏi lại */}
      {acts.moderate && (
        <>
          <span className="pk-cmt-sep" aria-hidden />
          <Tooltip title={isHidden ? 'Cho mọi người thấy lại bình luận này' : conv.channel_kind === 'threads' ? 'Ẩn câu trả lời này dưới bài trên Threads' : 'Ẩn trên bài: người bình luận và bạn bè họ vẫn thấy, người khác không thấy'}>
            <button type="button" className="pk-cmt-act" aria-pressed={isHidden} aria-busy={modBusy} onClick={() => void moderate(isHidden ? 'unhide' : 'hide')}>
              {isHidden ? <Eye size={14} /> : <EyeSlash size={14} />} {isHidden ? 'Hiện lại' : 'Ẩn'}
            </button>
          </Tooltip>
          {acts.remove && (
            <Popconfirm title="Xoá hẳn bình luận này khỏi bài?" description="Không khôi phục được. Tin vẫn giữ trong botHub." okText="Xoá bình luận" okButtonProps={{ danger: true }} cancelText="Không xoá" placement="topLeft" onConfirm={() => void moderate('delete')}>
              <button type="button" className="pk-cmt-act danger" aria-busy={modBusy} disabled={modBusy} aria-label="Xoá bình luận khỏi bài"><Trash size={14} /> Xoá</button>
            </Popconfirm>
          )}
        </>
      )}
    </div>
  );
}
