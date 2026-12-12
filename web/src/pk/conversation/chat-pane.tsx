// Khung chat: đầu khung 74px (tên, "<ai> đã xem • giờ", 4 nút), vùng tin, dải thẻ một chạm, thẻ nháp của bot, ô soạn.
import { App, Alert, Button, Dropdown, Input, Popover, Switch, Tooltip } from 'antd';
import {
  CaretDown, CheckCircle, ClockCounterClockwise, EnvelopeSimpleOpen, Info, Megaphone, Robot, Star, UserPlus,
} from '@phosphor-icons/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, errMsg } from '../../api';
import { PlatformLogo, shopCode } from '../../pages/inbox/platform';
import { quickRepliesForPlatform, type QuickReply } from '../../pages/inbox/quick-reply-utils';
import { MAX_FILES, releasePending, sendWithFiles, toPending, type PendingFile } from './attachments';
import { isMarketplaceChat, prepareForMarketplace } from './marketplace-files';
import { prepareForZaloOa } from './zalo-oa-files';
import { Composer, fillQuickReply } from './composer';
import { useTranslator } from './use-translator';
import { Bubble } from './message-view';
import { CommentActionsBar } from './comment-actions-bar';
import { GoogleReviewCard } from './google-review-card';
import { AiAssistBar } from './ai-draft';
import { CommentPostCard, type PostFilter } from './comment-post-card';
import { repeatsPreviousCard } from './card-format';
import type { ComposerInsert } from './product-format';
import { ReplyWindowNote } from './reply-window-note';
import type { ConvDetailResponse, ConvRow, PkLabel, PkMsg, PkPrefs, StaffItem } from './types';
import { UserAvatar } from '../user-avatar';
import { CustomerAvatar } from './customer-avatar';
import { CustomerProfileLink } from './customer-profile-link';
import { avatarOf, dayLabel, dayOf, fmtHm, labelColor, STATUS_TEXT } from './utils';
import { noticeText, placeNotices, type ConvNotice } from './notices';

// Khoá chống gửi trùng theo từng hội thoại: giữ nguyên khi gửi lại, đổi sau khi tin đã được ghi nhận.
const sendKeys = new Map<number, string>();
const keyFor = (id: number): string => {
  let k = sendKeys.get(id);
  if (!k) {
    k = crypto.randomUUID();
    sendKeys.set(id, k);
  }
  return k;
};

interface Props {
  detail: ConvDetailResponse;
  me: { id: number; name: string };
  prefs: PkPrefs;
  labels: PkLabel[];
  quickReplies: QuickReply[];
  /** Chữ gõ dở của hội thoại này (giữ riêng từng hội thoại) */
  text: string;
  onText: (t: string) => void;
  onChanged: () => void;
  onPick: (id: number) => void;
  /** Bỏ chọn hội thoại (sau khi đánh dấu chưa đọc) */
  onDeselect: () => void;
  onEmptyEnterTwice: () => void;
  /** Cho cột phải chèn link sản phẩm vào ô soạn */
  insertRef?: React.MutableRefObject<ComposerInsert | null>;
  /** Lọc danh sách hội thoại theo bài viết của bình luận đang mở */
  postFilter?: PostFilter;
}

function AssignPopover({ detail, busy, run }: { detail: ConvDetailResponse; busy: boolean; run: (path: string, ok: string, body?: unknown) => Promise<void> }) {
  const c = detail.conversation;
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [data, setData] = useState<{ staff: StaffItem[]; me: number; holder: number | null; can_assign: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setErr(null);
    api<NonNullable<typeof data>>(`/pk/conversation/conversations/${c.id}/staff`).then(setData).catch((e: unknown) => setErr(errMsg(e)));
  }, [open, c.id]);
  const list = (data?.staff ?? []).filter((s) => s.display_name.toLowerCase().includes(search.trim().toLowerCase()));
  const close = (): void => setOpen(false);
  const closed = c.status === 'closed';
  const content = (
    <div className="pk-assign">
      <Input size="small" allowClear placeholder="Tìm kiếm nhân viên" value={search} onChange={(e) => setSearch(e.target.value)} />
      {err && <div className="pk-send-err">{err}</div>}
      {!data && !err && <div className="pk-dim">Đang tải…</div>}
      <div className="pk-assign-list">
        {data && !closed && c.status !== 'bot' && (data.can_assign || c.assignee_user_id === data.me) && (
          <button type="button" disabled={busy} onClick={() => { close(); void run('to-bot', 'Đã giao lại bot'); }}>
            <span className="pk-ava sm bot"><Robot size={14} /></span> Giao lại bot
          </button>
        )}
        {data && !closed && c.assignee_user_id === null && (
          <button type="button" disabled={busy} onClick={() => { close(); void run('take', 'Đã nhận xử lý'); }}>
            <span className="pk-ava sm" style={{ background: avatarOf('Tôi').bg }}>T</span> Nhận xử lý (tôi)
          </button>
        )}
        {data && !closed && c.assignee_user_id !== null && c.status === 'staff' && (c.assignee_user_id === data.me || data.can_assign) && (
          <button type="button" disabled={busy} onClick={() => { close(); void run('release', 'Đã nhả lại, hội thoại chờ nhân viên khác nhận'); }}>
            <span className="pk-ava sm" style={{ background: '#bfbfbf' }}>–</span> Bỏ phân công
          </button>
        )}
        {data && list.map((s) => {
          const isHolder = data.holder === s.id;
          const canPick = !closed && (data.can_assign || (s.id === data.me && c.assignee_user_id === null));
          return (
            <Tooltip key={s.id} title={canPick || isHolder ? '' : closed ? 'Hội thoại đã xong, mở lại rồi mới giao' : 'Chỉ Trưởng nhóm CS trở lên giao việc cho người khác'}>
              <button
                type="button" disabled={busy || !canPick || isHolder}
                onClick={() => {
                  close();
                  if (s.id === data.me && c.assignee_user_id === null) void run('take', 'Đã nhận xử lý');
                  else void run('assign', `Đã giao cho ${s.display_name}`, { user_id: s.id });
                }}
              >
                <UserAvatar userId={s.id} name={s.display_name} size={22} badge={10} />
                <span className="pk-clip">{s.display_name}{s.id === data.me ? ' (tôi)' : ''}</span>
                {isHolder && <CheckCircle size={16} weight="fill" color="#1aa05a" />}
              </button>
            </Tooltip>
          );
        })}
        {data && list.length === 0 && <div className="pk-dim">Không có nhân viên nào khớp.</div>}
      </div>
    </div>
  );
  return (
    <Popover open={open} onOpenChange={setOpen} trigger="click" placement="bottomRight" arrow={false} content={content}>
      <Tooltip title="Phân công nhân viên"><Button className="pk-act wide" aria-label="Phân công nhân viên"><UserPlus size={20} /><CaretDown size={10} weight="bold" /></Button></Tooltip>
    </Popover>
  );
}

function SiblingsPopover({ convId, onPick }: { convId: number; onPick: (id: number) => void }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<ConvRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setRows(null);
    setErr(null);
    api<{ conversations: ConvRow[] }>(`/pk/conversation/conversations/${convId}/siblings`).then((r) => setRows(r.conversations)).catch((e: unknown) => setErr(errMsg(e)));
  }, [open, convId]);
  const content = (
    <div className="pk-siblings">
      {err && <div className="pk-send-err">{err}</div>}
      {!rows && !err && <div className="pk-dim">Đang tải…</div>}
      {rows?.length === 0 && <div className="pk-dim">Khách này chưa có hội thoại nào khác.</div>}
      {rows?.map((r) => (
        <button key={r.id} type="button" onClick={() => { setOpen(false); onPick(r.id); }}>
          <PlatformLogo platform={r.platform} size={18} />
          <span className="pk-sib-main"><strong className="pk-clip">{r.page_name}</strong><span className="pk-clip pk-dim">{r.last_preview ?? ''}</span></span>
          <span className="pk-dim">{STATUS_TEXT[r.status]}</span>
        </button>
      ))}
    </div>
  );
  return (
    <Popover open={open} onOpenChange={setOpen} trigger="click" placement="bottomRight" arrow={false} content={content} title="Tất cả hội thoại của người dùng này">
      <Tooltip title="Tất cả hội thoại của người dùng này"><Button className="pk-act" aria-label="Tất cả hội thoại của người dùng này" icon={<ClockCounterClockwise size={20} />} /></Tooltip>
    </Popover>
  );
}

export function ChatPane({ detail, me: meUser, prefs, labels, quickReplies, text, onText, onChanged, onPick, onDeselect, onEmptyEnterTwice, insertRef, postFilter }: Props) {
  const { message, modal } = App.useApp();
  const { conversation: c, draft } = detail;
  const [busy, setBusy] = useState(false);
  const [sendErr, setSendErr] = useState<string | null>(null);
  // Chỗ đặt hai nút AI ở đầu khung chat; phần trợ lý soạn và thẻ đánh giá Google vẽ nút vào đây
  const [aiSlot, setAiSlot] = useState<HTMLElement | null>(null);
  const [files, setFiles] = useState<PendingFile[]>([]);
  const filesRef = useRef<PendingFile[]>([]);
  filesRef.current = files;
  const [older, setOlder] = useState<PkMsg[]>([]);
  const [hasMore, setHasMore] = useState(detail.has_more);
  // Tin cũ hơn nữa trên Meta (Messenger, Instagram): còn tải được cho tới khi máy chủ báo hết
  const [platformMore, setPlatformMore] = useState(true);
  const [loadingPlatform, setLoadingPlatform] = useState(false);
  const [draftMode, setDraftMode] = useState(false);
  const [pendingTags, setPendingTags] = useState<Set<number>>(new Set());
  const scrollRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const lastKey = useRef('');
  const jumping = useRef(false);
  const prefilled = useRef<number | null>(null);
  // Tin đang gửi hiện ngay trong khung chat (như Pancake), xếp hàng gửi lần lượt; có tin thật từ máy chủ thì bỏ bản tạm
  const [outbox, setOutbox] = useState<(PkMsg & { convId: number })[]>([]);
  const queue = useRef<Promise<void>>(Promise.resolve());

  // Đổi hội thoại: bỏ tin cũ đã nối, lỗi gửi cũ, ảnh và tệp chưa gửi
  useEffect(() => {
    releasePending(filesRef.current);
    setFiles([]);
    setOlder([]);
    setHasMore(detail.has_more);
    setPlatformMore(true);
    setSendErr(null);
    setDraftMode(false);
    prefilled.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.id]);

  useEffect(() => () => releasePending(filesRef.current), []);

  const addFiles = (incoming: File[]): void => {
    // Zalo OA có giới hạn riêng (ảnh jpg, png tối đa 1 MB): thu nhỏ ảnh, chặn tệp sai loại trước khi đưa vào ô soạn
    if (c.platform === 'zalo_oa') {
      void Promise.all(incoming.map((f) => prepareForZaloOa(f))).then((prepared) => {
        const ready: File[] = [];
        for (const p of prepared) {
          if (p.ok) ready.push(p.file);
          else void message.error(p.error);
        }
        if (prepared.some((p) => p.ok && p.shrunk)) void message.info('Đã thu nhỏ ảnh cho vừa giới hạn 1 MB của Zalo');
        addPrepared(ready);
      });
      return;
    }
    // Gian sàn chỉ gửi được ảnh; ảnh sàn không nhận (Shopee: webp, gif) thì đổi sang jpg trước khi đưa vào ô soạn
    if (isMarketplaceChat(c.platform)) {
      const platform = c.platform;
      void Promise.all(incoming.map((f) => prepareForMarketplace(platform, f))).then((prepared) => {
        const ready: File[] = [];
        for (const p of prepared) {
          if (p.ok) ready.push(p.file);
          else void message.error(p.error);
        }
        if (prepared.some((p) => p.ok && p.converted)) void message.info('Đã đổi ảnh sang jpg vì sàn không nhận định dạng gốc');
        addPrepared(ready);
      });
      return;
    }
    addPrepared(incoming);
  };
  const addPrepared = (incoming: File[]): void => {
    const room = MAX_FILES - filesRef.current.length;
    const kept: PendingFile[] = [];
    for (const raw of incoming) {
      const r = toPending(raw);
      if (!r.ok) void message.error(r.error);
      else if (kept.length >= room) {
        releasePending([r.item]);
        void message.error(`Gửi tối đa ${MAX_FILES} ảnh, tệp mỗi lần`);
        break;
      } else kept.push(r.item);
    }
    if (kept.length) setFiles((cur) => [...cur, ...kept]);
  };
  const removeFile = (key: string): void =>
    setFiles((cur) => {
      releasePending(cur.filter((f) => f.key === key));
      return cur.filter((f) => f.key !== key);
    });

  // Translate: người đang bật mở hội thoại (hoặc có tin khách mới khi đang mở) thì dịch các tin khách chưa có bản dịch; bản dịch lưu vào tin, mọi người dùng chung
  const tr = useTranslator();
  const translateOn = tr.state?.on === true;
  const lastCustomerId = [...detail.messages].reverse().find((m) => m.sender === 'customer')?.id ?? 0;
  useEffect(() => {
    if (!translateOn || lastCustomerId === 0) return;
    let alive = true;
    api<{ items: { id: number }[] }>(`/pk/conversation/conversations/${c.id}/translate`, { method: 'POST' })
      .then((r) => { if (alive && r.items.length) onChanged(); })
      .catch(() => undefined);
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [translateOn, c.id, lastCustomerId]);
  // Nháp bot bằng tiếng nước ngoài: người bật Translate thấy bản dịch tiếng Việt để duyệt
  const [draftVi, setDraftVi] = useState<{ id: number; text: string } | null>(null);
  useEffect(() => {
    setDraftVi(null);
    if (!translateOn || c.status !== 'draft' || !draft?.id || !draft.draft_text) return;
    if (draft.draft_vi) {
      setDraftVi({ id: draft.id, text: draft.draft_vi });
      return;
    }
    let alive = true;
    api<{ draft_vi: string | null }>(`/pk/conversation/conversations/${c.id}/translate-draft`, { method: 'POST' })
      .then((r) => { if (alive && r.draft_vi) setDraftVi({ id: draft.id, text: r.draft_vi }); })
      .catch(() => undefined);
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [translateOn, c.id, c.status, draft?.id, draft?.draft_text]);

  const lastId = detail.messages[detail.messages.length - 1]?.id ?? 0;
  // Bản tạm trùng với tin thật máy chủ đã trả (cùng chữ, tin nhân viên, không sớm hơn lúc bấm gửi quá 1 phút): ẩn bản tạm và bỏ khỏi hàng
  const landed = (m: PkMsg): boolean =>
    detail.messages.some((x) => x.sender === 'staff' && (x.text ?? '') === (m.text ?? '') && Date.parse(x.at) >= Date.parse(m.at) - 60_000);
  const shown = outbox.filter((m) => m.convId === c.id && !landed(m));
  useEffect(() => {
    setOutbox((cur) => (cur.some((m) => m.convId === c.id && m.send_status !== 'sending' && landed(m)) ? cur.filter((m) => !(m.convId === c.id && m.send_status !== 'sending' && landed(m))) : cur));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastId, outbox]);
  const all = [...older, ...detail.messages, ...shown];
  const pendingCount = outbox.length;
  const notices = detail.notices ?? [];
  const noticeAt = placeNotices(all, notices, hasMore);
  const lastNoticeId = notices[notices.length - 1]?.id ?? 0;
  const noticeRows = (list: ConvNotice[] | undefined) => list?.map((n) => (
    <div key={`n${n.id}`} className="pk-notice" role="note"><span><Robot size={15} weight="fill" className="pk-notice-ico" aria-hidden />{noticeText(n)} · {fmtHm(n.at)}</span></div>
  ));
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const key = String(c.id);
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
    if (lastKey.current !== key || nearBottom) endRef.current?.scrollIntoView({ block: 'end' });
    lastKey.current = key;
  }, [c.id, lastId, pendingCount, lastNoticeId]);

  // Nháp của bot đổ sẵn vào ô soạn một lần cho mỗi nháp, nếu ô đang trống
  useEffect(() => {
    if (c.status === 'draft' && draft?.draft_text && prefilled.current !== draft.id && text === '') {
      prefilled.current = draft.id;
      onText(draft.draft_text);
      setDraftMode(true);
    }
  }, [c.status, draft?.id, draft?.draft_text, text, onText]);
  useEffect(() => {
    if (text === '' && draftMode && prefilled.current !== null) setDraftMode(false);
  }, [text, draftMode]);

  /** Đổ nháp AI vào ô soạn. Ô đang có chữ khác thì hỏi trước, không xoá chữ nhân viên đang gõ. */
  const fillComposer = (t: string): void => {
    if (text.trim() === '' || text.trim() === t.trim()) {
      onText(t);
      return;
    }
    modal.confirm({
      title: 'Thay chữ đang soạn bằng nháp AI?', content: 'Chữ bạn đang gõ trong ô soạn sẽ được thay bằng câu AI soạn.',
      okText: 'Thay bằng nháp AI', cancelText: 'Giữ chữ đang soạn', onOk: () => onText(t),
    });
  };

  /** Nối thêm các tin cũ hơn đã có trong hộp thư; giữ nguyên vị trí cuộn quanh tin đang xem */
  const loadOlder = (): Promise<void> => {
    const first = all[0];
    if (!first) return Promise.resolve();
    const el = scrollRef.current;
    const before = el ? el.scrollHeight - el.scrollTop : 0;
    return api<{ messages: PkMsg[]; has_more: boolean }>(`/pk/conversation/conversations/${c.id}/messages?before=${first.id}`)
      .then((r) => {
        setOlder((cur) => [...r.messages, ...cur]);
        setHasMore(r.has_more);
        requestAnimationFrame(() => {
          if (el) el.scrollTop = el.scrollHeight - before;
        });
      })
      .catch((e: unknown) => void message.error(errMsg(e)));
  };
  /** Cuộn tới một tin đang có trong khung và nháy viền để nhân viên thấy ngay; tin chưa nạp thì trả false. */
  const showMessage = (messageId: number): boolean => {
    const row = scrollRef.current?.querySelector<HTMLElement>(`[data-msg-id="${messageId}"]`);
    if (!row) return false;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    row.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
    row.classList.remove('pk-msg-flash');
    void row.offsetWidth; // cho trình duyệt chạy lại hiệu ứng khi bấm liên tiếp
    row.classList.add('pk-msg-flash');
    window.setTimeout(() => row.classList.remove('pk-msg-flash'), 2200);
    return true;
  };
  /** Bấm khối trích: nhảy lên tin gốc. Tin gốc nằm trước phần đã nạp thì nạp dần các trang cũ hơn (tối đa 20 trang) rồi mới cuộn. */
  const jumpToMessage = async (messageId: number): Promise<void> => {
    if (showMessage(messageId) || jumping.current) return;
    let firstId = all[0]?.id;
    let more = hasMore;
    if (!firstId || firstId < 0 || !more) {
      void message.info('Không tìm thấy tin gốc trong hội thoại này');
      return;
    }
    jumping.current = true;
    try {
      for (let page = 0; page < 20 && more; page++) {
        const r = await api<{ messages: PkMsg[]; has_more: boolean }>(`/pk/conversation/conversations/${c.id}/messages?before=${firstId}`);
        if (!r.messages.length) break;
        setOlder((cur) => [...r.messages, ...cur]);
        setHasMore(r.has_more);
        more = r.has_more;
        firstId = r.messages[0]!.id;
        if (r.messages.some((x) => x.id === messageId)) break;
      }
      // Chờ khung vẽ xong các tin vừa nạp rồi mới cuộn
      await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      if (!showMessage(messageId)) void message.info('Tin gốc quá cũ, chưa tìm thấy trong các tin đã tải');
    } catch (e) {
      void message.error(errMsg(e));
    } finally {
      jumping.current = false;
    }
  };
  /** Messenger, Instagram: hộp thư chỉ có tin từ lúc kết nối page; hết tin trong hộp thư thì tải thêm từ Meta rồi nối vào khung */
  const platformOlder = c.channel_kind === 'meta' && (c.platform === 'facebook' || c.platform === 'instagram') && c.source === 'inbox';
  const loadFromPlatform = async (): Promise<void> => {
    if (loadingPlatform) return;
    setLoadingPlatform(true);
    try {
      const r = await api<{ added: number; has_more: boolean }>(`/pk/conversation/conversations/${c.id}/load-older`, { method: 'POST' });
      setPlatformMore(r.has_more);
      if (r.added > 0) {
        void message.success(`Đã tải thêm ${r.added} tin`);
        await loadOlder();
      } else void message.info('Không còn tin cũ hơn');
    } catch (e) {
      void message.error(errMsg(e));
    } finally {
      setLoadingPlatform(false);
    }
  };

  /** WhatsApp quét mã: hết tin cũ trong hộp thư thì nhờ điện thoại gửi thêm (tối đa 50 tin cũ hơn tin cũ nhất đang có), rồi nối vào khung */
  const qrOlder = c.channel_kind === 'whatsapp_qr' && c.source === 'inbox';
  const loadFromQr = async (): Promise<void> => {
    if (loadingPlatform) return;
    setLoadingPlatform(true);
    try {
      await api(`/pk/conversation/conversations/${c.id}/qr-pull`, { method: 'POST', body: {} });
      let res: { state: string; text: string; count?: number } = { state: 'running', text: '' };
      for (let i = 0; i < 90 && (res.state === 'running' || res.state === 'idle'); i++) {
        await new Promise((r) => window.setTimeout(r, 2000));
        res = await api<{ state: string; text: string; count?: number }>(`/pk/conversation/conversations/${c.id}/qr-pull`);
      }
      if (res.state === 'running') void message.warning('Điện thoại trả chậm, tin sẽ tự hiện khi về tới.');
      else void message[res.count ? 'success' : 'info'](res.text);
      if (res.count) {
        // Tin về hộp thư qua hàng chờ, đợi vài giây rồi nối vào khung
        await new Promise((r) => window.setTimeout(r, 4000));
        setHasMore(true);
        await loadOlder();
      }
    } catch (e) {
      void message.error(errMsg(e));
    } finally {
      setLoadingPlatform(false);
    }
  };

  const run = useCallback(
    async (path: string, ok: string, body?: unknown): Promise<void> => {
      setBusy(true);
      try {
        await api(`/inbox/conversations/${c.id}/${path}`, { method: 'POST', ...(body !== undefined ? { body } : {}) });
        void message.success(ok);
        onChanged();
      } catch (e) {
        void message.error(errMsg(e));
        // Người khác vừa đổi hội thoại: tải lại để thấy ai đang giữ
        if (e instanceof ApiError && e.status === 409) onChanged();
      } finally {
        setBusy(false);
      }
    },
    [c.id, message, onChanged],
  );

  const patchOutbox = (id: number, patch: Partial<PkMsg> | null): void =>
    setOutbox((cur) => (patch === null ? cur.filter((m) => m.id !== id) : cur.map((m) => (m.id === id ? { ...m, ...patch } : m))));

  /** Gửi: tin hiện ngay với dấu "đang gửi", ô soạn trống ngay để gõ tin tiếp; các tin gửi lần lượt theo thứ tự bấm. */
  const send = (body: string, after?: () => Promise<void>): void => {
    const t = body.trim();
    const attached = filesRef.current;
    if (!t && attached.length === 0) return;
    const convId = c.id;
    const approve = draftMode && c.status === 'draft';
    const localId = -Date.now() - Math.floor(Math.random() * 1000);
    setOutbox((cur) => [
      ...cur,
      {
        convId, id: localId, sender: 'staff', text: t || null, at: new Date().toISOString(), send_status: 'sending', send_error: null, staff_name: meUser.name,
        attachments: attached.length ? attached.map((f) => ({ type: f.isImage ? 'image' : 'file', name: f.file.name, url: f.preview ?? undefined })) : null,
      },
    ]);
    setSendErr(null);
    setFiles([]);
    onText('');
    setDraftMode(false);
    // Mẫu trả lời nhanh (chèn nguyên, hoặc đã sửa mà nội dung trùng mẫu): Translate không dịch
    const flat = (x: string): string => x.replace(/\s+/g, ' ').trim();
    const isTemplate = t !== '' && platformReplies.some((r) => flat(fillQuickReply(r.body, c, meUser.name)) === flat(t));
    queue.current = queue.current.then(async () => {
      let restored = false;
      try {
        // Chữ máy chủ gửi thật có thể khác chữ gõ (tự sửa câu chữ, chữ ký): bản tạm lấy theo chữ đó để ghép được với tin thật và tự ẩn
        const sentText = attached.length
          ? await sendWithFiles(convId, { text: t, approve, clientKey: keyFor(convId), files: attached.map((f) => f.file), isTemplate })
          : (await api<{ text?: string }>(`/inbox/conversations/${convId}/reply`, { method: 'POST', body: { text: t, approve_draft: approve, client_key: keyFor(convId), is_template: isTemplate } })).text ?? null;
        sendKeys.delete(convId);
        patchOutbox(localId, { send_status: 'sent', ...(sentText !== null ? { text: sentText || null } : {}) });
        // Việc gửi kèm (thẻ sản phẩm của mẫu) chỉ chạy khi tin chữ đã gửi được, nối ngay sau trong hàng đợi
        if (after) await after();
      } catch (e) {
        const msg = errMsg(e);
        setSendErr(msg);
        if (e instanceof ApiError && e.status === 409 && (e.extra.code === 'held' || e.extra.code === 'busy' || e.extra.code === 'translate_failed')) {
          // Chưa gửi (người khác đang giữ, đang tải tệp khác, hoặc chưa dịch được): bỏ bản tạm, trả chữ và tệp về ô soạn nếu ô đang trống
          patchOutbox(localId, null);
          onText(t);
          if (attached.length) {
            restored = true;
            setFiles(attached);
          }
          return;
        }
        // Các lỗi còn lại: máy chủ đã ghi tin (lỗi kênh, chưa rõ khách nhận chưa); bản tạm báo lỗi tới khi tải lại thấy dòng thật
        if (e instanceof ApiError && (e.status === 409 || e.status === 502)) sendKeys.delete(convId);
        patchOutbox(localId, { send_status: 'failed', send_error: msg });
        setTimeout(() => patchOutbox(localId, null), 4000);
      } finally {
        // Ảnh xem trước còn dùng ở bản tạm tới khi tải lại: thu hồi sau vài giây; trả về ô soạn thì giữ
        if (!restored && attached.length) setTimeout(() => releasePending(attached), 8000);
        onChanged();
      }
    });
  };

  const toggleTag = async (l: PkLabel): Promise<void> => {
    if (pendingTags.has(l.id)) return;
    const on = !c.labels.some((x) => x.id === l.id);
    setPendingTags((s) => new Set(s).add(l.id));
    try {
      // Cài đặt "Gắn nhiều thẻ" tắt: gắn thẻ mới thì gỡ thẻ đang có
      if (on && !prefs.multi_label) for (const other of c.labels) await api(`/pk/conversation/conversations/${c.id}/labels/${other.id}`, { method: 'PUT', body: { on: false } });
      await api(`/pk/conversation/conversations/${c.id}/labels/${l.id}`, { method: 'PUT', body: { on } });
      onChanged();
    } catch (e) {
      void message.error(errMsg(e));
      onChanged();
    } finally {
      setPendingTags((s) => {
        const n = new Set(s);
        n.delete(l.id);
        return n;
      });
    }
  };

  const flag = async (path: string, on: boolean, ok: string, body: Record<string, unknown> = {}): Promise<void> => {
    try {
      await api(`/pk/conversation/conversations/${c.id}/${path}`, { method: 'PUT', body: { on, ...body } });
      void message.success(ok);
      onChanged();
    } catch (e) {
      void message.error(errMsg(e));
    }
  };

  const markUnread = async (): Promise<void> => {
    try {
      await api(`/pk/conversation/conversations/${c.id}/unread`, { method: 'POST' });
      onDeselect();
      onChanged();
    } catch (e) {
      void message.error(errMsg(e));
    }
  };

  const lead = detail.role !== 'agent';
  const holderId = c.assignee_user_id;
  const mine = holderId === meUser.id;
  const heldByOther = holderId !== null && !mine && c.status !== 'bot';
  const closed = c.status === 'closed';
  const code = shopCode(c.platform, c.page_name, c.page_code);
  const viewedBy = c.last_viewer ? (c.last_viewer === meUser.name ? 'Bạn' : c.last_viewer) : null;

  const menuItems = [
    { key: 'state', label: <span className="pk-dim">Trạng thái: {STATUS_TEXT[c.status]}{c.assignee ? ` · ${c.assignee}` : ''}</span>, disabled: true },
    ...(!closed && holderId === null ? [{ key: 'take', label: 'Nhận xử lý', onClick: () => void run('take', 'Đã nhận xử lý') }] : []),
    ...(!closed && heldByOther && lead ? [{ key: 'retake', label: 'Nhận lại', onClick: () => void run('take', 'Đã nhận lại hội thoại') }] : []),
    ...(c.status === 'staff' && mine ? [{ key: 'release', label: 'Nhả lại', onClick: () => void run('release', 'Đã nhả lại, hội thoại chờ nhân viên khác nhận') }] : []),
    ...(!closed && c.status !== 'bot' && (mine || lead) ? [{ key: 'tobot', label: 'Giao lại bot', onClick: () => void run('to-bot', 'Đã giao lại bot') }] : []),
    ...(!closed && (mine || lead) && !prefs.conversation_tasks ? [{ key: 'close', label: 'Xong', onClick: () => void run('close', 'Đã xong hội thoại này') }] : []),
    ...(closed && (mine || lead) ? [{ key: 'reopen', label: 'Mở lại', onClick: () => void run('reopen', 'Đã mở lại') }] : []),
    ...(c.needs_check ? [{ key: 'checked', label: 'Đã kiểm tay', onClick: () => void run('checked', 'Đã ghi nhận kiểm tay') }] : []),
    { type: 'divider' as const },
    { key: 'star', label: c.starred ? 'Bỏ đánh dấu sao' : 'Đánh dấu sao', onClick: () => void flag('star', !c.starred, c.starred ? 'Đã bỏ sao' : 'Đã đánh dấu sao') },
    { key: 'spam', label: c.spam_reported_at ? 'Bỏ báo cáo spam' : 'Báo cáo spam', onClick: () => void flag('spam', !c.spam_reported_at, c.spam_reported_at ? 'Đã bỏ báo cáo spam' : 'Đã báo cáo spam') },
    {
      key: 'block', danger: !c.blocked_at, label: c.blocked_at ? 'Bỏ chặn khách hàng' : 'Chặn khách hàng',
      onClick: () => {
        if (c.blocked_at) void flag('block', false, 'Đã bỏ chặn');
        else modal.confirm({ title: 'Chặn khách hàng này?', content: 'Hệ thống chỉ ghi dấu đã chặn ở hộp thư, chưa chặn trên nền tảng.', okText: 'Chặn', cancelText: 'Không', onOk: () => flag('block', true, 'Đã chặn khách hàng') });
      },
    },
  ];

  const platformReplies = quickRepliesForPlatform(quickReplies, c.platform);
  let prevDay = '';
  return (
    <section className="pk-chat" aria-label="Khung chat">
      <header className="pk-chat-head">
        <CustomerProfileLink conv={c}><CustomerAvatar name={c.customer_name} src={c.customer_avatar_url} size="lg" /></CustomerProfileLink>
        <div className="pk-chat-who">
          <div className="pk-chat-name">
            <CustomerProfileLink conv={c} className="pk-clip"><span className="pk-chat-name-text pk-clip">{c.customer_name ?? 'Khách chưa rõ tên'}</span></CustomerProfileLink>
            {c.status !== 'bot' && <span className={`pk-chip pk-chip-state${c.status === 'closed' ? ' done' : ''}`}>{STATUS_TEXT[c.status]}</span>}
          </div>
          <div className="pk-chat-seen pk-clip">{viewedBy ? `${viewedBy} đã xem • ${fmtHm(c.last_viewed_at)}` : 'Chưa có người xem'}</div>
          <div className="pk-chat-icons">
            <Tooltip title={c.starred ? 'Bỏ đánh dấu sao' : 'Đánh dấu sao'}>
              <button type="button" className="pk-mini" aria-label="Đánh dấu sao" aria-pressed={c.starred} onClick={() => void flag('star', !c.starred, c.starred ? 'Đã bỏ sao' : 'Đã đánh dấu sao')}>
                <Star size={14} weight={c.starred ? 'fill' : 'bold'} color={c.starred ? '#faad14' : undefined} />
              </button>
            </Tooltip>
            <Tooltip title={`${code} · ${c.page_name}`}><span className="pk-mini"><PlatformLogo platform={c.platform} size={14} /></span></Tooltip>
            <span className="pk-mono pk-dim">{code}</span>
          </div>
        </div>
        <div className="pk-chat-actions">
          {/* Hai nút AI (soạn trả lời, dùng nháp) do trợ lý soạn hoặc thẻ đánh giá Google vẽ vào đây */}
          <span className="pk-ai-slot" ref={setAiSlot} />
          {prefs.conversation_tasks && !closed && (mine || lead) && (
            <Button size="small" icon={<CheckCircle size={16} />} disabled={busy} onClick={() => void run('close', 'Đã xong hội thoại này')}>Xong</Button>
          )}
          {prefs.conversation_tasks && closed && (mine || lead) && <Button size="small" disabled={busy} onClick={() => void run('reopen', 'Đã mở lại')}>Mở lại</Button>}
          {tr.state?.enabled && (
            <Tooltip title={tr.error ?? 'Dịch tin khách sang tiếng Việt và dịch câu bạn gõ sang ngôn ngữ của khách rồi gửi luôn. Chỉ áp dụng cho tài khoản của bạn, ở mọi hội thoại.'}>
              <label className={`pk-translate-sw${translateOn ? ' on' : ''}`}>
                <Switch size="small" checked={translateOn} loading={tr.busy} onChange={(v) => void tr.setOn(v)} aria-label="Translate" />
                <span>Translate</span>
              </label>
            </Tooltip>
          )}
          <AssignPopover detail={detail} busy={busy} run={run} />
          <SiblingsPopover convId={c.id} onPick={onPick} />
          <Tooltip title="Đánh dấu chưa đọc"><Button className="pk-act" aria-label="Đánh dấu chưa đọc" icon={<EnvelopeSimpleOpen size={20} />} onClick={() => void markUnread()} /></Tooltip>
          <Dropdown menu={{ items: menuItems }} trigger={['click']} placement="bottomRight">
            <Tooltip title="Thông tin hội thoại"><Button className="pk-act" aria-label="Thông tin hội thoại" icon={<Info size={20} />} /></Tooltip>
          </Dropdown>
        </div>
      </header>

      {c.needs_check && (
        <Alert className="pk-banner" type="warning" showIcon banner message={`Cần kiểm tay xem khách đã nhận chưa. ${c.needs_check_note ?? 'Gửi mà không rõ kết quả, bot không tự gửi lại.'}`}
          action={<Button size="small" disabled={busy} onClick={() => void run('checked', 'Đã ghi nhận kiểm tay')}>Đã kiểm</Button>} />
      )}
      {c.status === 'staff' && holderId === null && (
        <Alert className="pk-banner" type="info" banner showIcon={false} message={`Chờ nhân viên nhận. ${c.bot_takes_next ? 'Bot sẽ trả lời tin tiếp theo của khách, trừ khi nhân viên trả lời trước.' : 'Bot không trả lời khách này cho tới khi giao lại bot.'}${c.handoff_note ? ` Lý do: ${c.handoff_note}.` : ''}`} />
      )}
      {c.blocked_at && <Alert className="pk-banner" type="error" banner showIcon={false} message={`Đã đánh dấu chặn khách này${c.block_reason ? `: ${c.block_reason}` : ''}. Chưa chặn trên nền tảng.`} />}

      {/* Khách bấm quảng cáo rồi nhắn tin: thẻ có ảnh và chữ của bài quảng cáo (không chỉ mã số); nguồn quảng cáo kiểu khác thì giữ dải một dòng */}
      {c.source !== 'comment' && c.source_ref?.type === 'ad' && <CommentPostCard key={`ad${c.id}`} convId={c.id} />}
      {(c.source === 'comment' || c.source_ref?.type !== 'ad') && (c.source_ref?.type === 'ad' || c.meta?.ad_id !== undefined) && (
        <div className="pk-adbar" role="note">
          <Megaphone size={14} weight="fill" aria-hidden />
          <span className="pk-clip">Khách đến từ quảng cáo{c.source_ref?.title ?? c.ad_title ? `: ${c.source_ref?.title ?? c.ad_title}` : ''}</span>
        </div>
      )}
      {c.source === 'comment' && c.platform !== 'google' && <CommentPostCard key={c.id} convId={c.id} filter={postFilter} postId={typeof c.meta?.post_id === 'string' ? c.meta.post_id : typeof c.meta?.video_id === 'string' ? c.meta.video_id : null} />}
      {c.platform === 'google' && <GoogleReviewCard key={c.id} slot={aiSlot} convId={c.id} version={`${c.last_message_at ?? ''}|${c.status}`} onUseText={fillComposer} onError={(m) => void message.error(m)} />}
      {c.platform !== 'google' && !heldByOther && (
        <AiAssistBar key={`ai${c.id}`} slot={aiSlot} convId={c.id} version={`${c.last_message_at ?? ''}|${c.status}`} botDraftText={c.status === 'draft' ? (draft?.draft_text ?? null) : null} onUseText={fillComposer} onError={(m) => void message.error(m)} />
      )}
      <div className="pk-msgs" ref={scrollRef}>
        {hasMore && <div className="pk-older"><Button size="small" type="link" onClick={() => void loadOlder()}>Tải tin cũ hơn</Button></div>}
        {!hasMore && qrOlder && <div className="pk-older"><Button size="small" type="link" loading={loadingPlatform} onClick={() => void loadFromQr()}>Tải tin cũ hơn</Button></div>}
        {!hasMore && platformOlder && platformMore && <div className="pk-older"><Button size="small" type="link" loading={loadingPlatform} onClick={() => void loadFromPlatform()}>Tải tin cũ hơn</Button></div>}
        {all.length === 0 && notices.length === 0 && <div className="pk-dim pk-center">Chưa có tin nhắn.</div>}
        {noticeRows(noticeAt.get(-1))}
        {all.map((m, i) => {
          const d = dayOf(m.at);
          const sep = d !== prevDay;
          prevDay = d;
          // Ảnh khách chỉ hiện ở tin đầu của mỗi chuỗi tin khách liền nhau
          const groupStart = sep || i === 0 || all[i - 1]!.sender !== 'customer';
          return (
            <div key={m.id} data-msg-id={m.id}>
              {sep && <div className="pk-day"><span>{dayLabel(m.at)}</span></div>}
              <Bubble
                convId={c.id} m={m} onQuoteJump={(id) => void jumpToMessage(id)} hideCard={repeatsPreviousCard(m, all[i - 1])} ava={m.sender === 'customer' && groupStart ? { name: c.customer_name, src: c.customer_avatar_url } : null}
                footer={c.source === 'comment' && c.platform !== 'google' && m.comment_id ? (
                  <CommentActionsBar conv={c} m={m} meName={meUser.name} quickReplies={platformReplies} onChanged={onChanged} onOpenConversation={onPick} />
                ) : undefined}
              />
              {noticeRows(noticeAt.get(i))}
            </div>
          );
        })}
        <div ref={endRef} />
      </div>

      <div className="pk-tagbar" role="group" aria-label="Gắn thẻ một chạm" style={{ gridTemplateColumns: `repeat(${Math.max(1, Math.min(labels.length, 6))}, minmax(0, 1fr))` }}>
        {labels.map((l) => {
          const on = c.labels.some((x) => x.id === l.id);
          return (
            <button
              key={l.id} type="button" className={`pk-tagcell${on ? ' on' : ''}`} aria-pressed={on} disabled={pendingTags.has(l.id)} onClick={() => void toggleTag(l)} title={`${on ? 'Gỡ thẻ' : 'Gắn thẻ'} ${l.name}${l.description ? `: ${l.description}` : ''}`}
              style={{ background: on ? labelColor(l) : `color-mix(in srgb, ${labelColor(l)} 40%, transparent)` }}
            >
              <span className="pk-clip">{l.name}</span>
            </button>
          );
        })}
        {labels.length === 0 && <span className="pk-dim pk-tag-empty">Chưa có thẻ nào. Trưởng nhóm CS thêm thẻ ở Cài đặt, Thẻ hội thoại.</span>}
      </div>

      {c.status === 'draft' && draft?.draft_text && !heldByOther && (
        <Alert
          className="pk-draft" type="info" showIcon={false} banner
          message={<span>Nháp của bot, chờ duyệt{draft.confidence ? ` · độ chắc ${({ high: 'cao', medium: 'vừa', low: 'thấp' } as const)[draft.confidence]}` : ''}{draft.platform_rule_note ? ` · Luật sàn: ${draft.platform_rule_note}` : ''}</span>}
          action={
            <span className="pk-draft-actions">
              <Button size="small" type="primary" disabled={busy || (text.trim() === '' && files.length === 0)} onClick={() => void send(text)}>Gửi</Button>
              <Button size="small" disabled={busy} onClick={() => { setDraftMode(false); onText(''); void run('discard-draft', 'Đã bỏ nháp, bạn đang xử lý'); }}>Bỏ nháp</Button>
            </span>
          }
        />
      )}

      {draftVi && c.status === 'draft' && !heldByOther && <div className="pk-msg-trans pk-draft-trans" title="Bản dịch tiếng Việt của nháp bot">Bản dịch: {draftVi.text}</div>}
      <ReplyWindowNote conv={c} />
      <Composer
        conv={c} meName={meUser.name} text={text} onText={onText} quickReplies={platformReplies} suggestOnSlash={prefs.suggest_on_slash} sendOnPick={prefs.send_on_pick} busy={busy}
        lockedBy={heldByOther ? (c.assignee ?? 'Một nhân viên') : null} canTakeOver={lead} onTakeOver={() => void run('take', 'Đã nhận lại hội thoại')}
        sendError={sendErr} onSend={(t, after) => send(t, after)} files={files} onAddFiles={addFiles} onRemoveFile={removeFile} onEmptyEnterTwice={onEmptyEnterTwice} insertRef={insertRef} onProductsSent={onChanged}
      />
    </section>
  );
}

