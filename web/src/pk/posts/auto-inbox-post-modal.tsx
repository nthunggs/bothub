// Bánh răng của một bài: đầu hộp cho biết đang cài cho bài nào (kèm công tắc Auto inbox của chính bài đó), rồi bốn khối:
// tin nhắn riêng (Mẫu chung hay nội dung riêng, có xem trước bong bóng chat), gửi cho ai, việc làm kèm, và chân hộp có nhật ký.
// Nút Lưu ghi cấu hình qua PUT /api/pk/auto-inbox/:pageId/posts/:postRef; công tắc bật tắt ghi ngay qua đường bật tắt nhanh của dòng bài.
import { ArrowSquareOut, ChatCircle, ChatCircleText, EyeSlash, Funnel, Heart, Lightning, Newspaper, ArrowBendUpLeft } from '@phosphor-icons/react';
import { Alert, App as AntApp, Button, Checkbox, Modal, Segmented, Select, Skeleton, Switch, Tooltip } from 'antd';
import { useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { api, ApiError, errMsg, useApi } from '../../api';
import {
  CARD_TEXT_MAX, cleanLines, DM_LIMITS, DM_VARS, fmtInt, KEYWORD_MAX, locateError, logLabel, MAX_KEYWORDS, overBy, pickedCount, postHeadline, replySummary, sharedSummary, togglePick, varLengths, worstCaseLength,
  type AutoImage, type AutoOverview, type ErrorSlot, type PostAuto,
} from './auto-inbox-lib';
import { ChatPreview } from './auto-inbox-chat';
import type { SharedTab } from './auto-inbox-shared-modal';
import { useLog } from './auto-inbox-log';
import { FieldError, ImageField, LineList, LogTable } from './auto-inbox-parts';
import { PostThumb, usePostPreview } from './post-preview';
import type { PostItem } from './types';

interface Draft {
  use_shared_dm: boolean;
  dm_templates: string[];
  match_all: boolean;
  keywords: string[];
  match_accents: boolean;
  once_per_customer: boolean;
  hide_comment: boolean;
  auto_like: boolean;
  auto_reply: boolean;
  /** Mẫu trả lời được chọn riêng cho bài; rỗng = ngẫu nhiên cả bộ mẫu của gian */
  reply_templates: string[];
}

const draftOf = (p: PostAuto): Draft => ({
  use_shared_dm: p.use_shared_dm,
  dm_templates: p.dm_templates.length ? p.dm_templates : [''],
  match_all: p.match_all,
  keywords: p.keywords,
  match_accents: p.match_accents,
  once_per_customer: p.once_per_customer,
  hide_comment: p.hide_comment,
  auto_like: p.auto_like,
  auto_reply: p.auto_reply,
  reply_templates: p.reply_templates,
});

/** Ngày giờ ngắn gọn cho dòng phụ của đầu hộp: 10/12/2026 15:30 */
const fmtShort = (iso: string): string => {
  const d = new Date(iso);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

const PLATFORM_LABEL: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram' };

interface Props {
  post: PostItem | null;
  /** Công tắc của bài đang đổi (chờ máy chủ trả lời) */
  busy: boolean;
  /** Bật tắt Auto inbox của bài: cùng hàm với công tắc ở dòng bài (kể cả trường hợp 409 chưa có Mẫu chung) */
  onToggle: (post: PostItem, on: boolean) => void;
  onClose: () => void;
  onSaved: () => void;
  /** Mở hộp Mẫu chung của gian, có thể mở sẵn một tab */
  onOpenShared: (pageId: number, tab?: SharedTab) => void;
  /** Tăng mỗi lần Mẫu chung được lưu, để hộp nạp lại mẫu mà không mất phần đang sửa */
  sharedVersion: number;
}

/** Việc của công tắc ở đầu hộp, do phần soạn đăng ký: bật thì ghi cấu hình đang soạn rồi bật bài */
type ToggleRef = MutableRefObject<((on: boolean) => void) | null>;

export function PostModal({ post, busy, onToggle, onClose, onSaved, onOpenShared, sharedVersion }: Props) {
  const toggleRef: ToggleRef = useRef(null);
  const [working, setWorking] = useState(false);
  // Trạng thái bật vừa đổi trong hộp: hiện ngay trên công tắc, không chờ danh sách bài tải lại
  const [override, setOverride] = useState<{ key: string; on: boolean } | null>(null);
  const key = post ? `${post.page_id}:${post.post_ref}` : '';
  const live = post && override && override.key === key ? { ...post, auto_inbox_enabled: override.on } : post;
  return (
    <Modal open={post !== null} onCancel={onClose} footer={null} width={720} centered destroyOnHidden title={null} className="pk-set-modal pk-ai-modal pk-ai-postmodal" classNames={{ mask: 'pk-set-mask' }} styles={{ body: { padding: 0, overflow: 'hidden' } }}>
      {post && (
        <>
          <PostHeader post={live ?? post} busy={busy || working} onToggle={(on) => (toggleRef.current ? toggleRef.current(on) : onToggle(post, on))} />
          <Loader key={`${post.page_id}:${post.post_ref}`} post={post} onClose={onClose} onSaved={onSaved} onOpenShared={onOpenShared} sharedVersion={sharedVersion} toggleRef={toggleRef} setWorking={setWorking} setOn={(on) => setOverride({ key, on })} />
        </>
      )}
    </Modal>
  );
}

/** Đầu hộp: ảnh và dòng đầu của bài, nền tảng · giờ đăng · số bình luận · liên kết, và công tắc Auto inbox của chính bài này. */
function PostHeader({ post: p, busy, onToggle }: { post: PostItem; busy: boolean; onToggle: (on: boolean) => void }) {
  const preview = usePostPreview(p);
  const url = preview?.permalink_url ?? p.url;
  const why = p.can_write ? undefined : 'Chỉ Trưởng nhóm CS trở lên bật, sửa được';
  return (
    <div className="pk-ai-postbar">
      <span className="pk-ai-headthumb"><PostThumb post={p} preview={preview} /></span>
      <div className="pk-ai-posttext">
        <div className="pk-ai-posttitle" title={preview?.message.trim() || undefined}>{postHeadline(preview?.message, p.is_video, p.post_ref)}</div>
        <div className="pk-ai-postmeta">
          <span>{PLATFORM_LABEL[p.platform] ?? p.platform}</span>
          <span>{fmtShort(p.first_at)}</span>
          <span className="pk-ai-postcmt"><ChatCircle size={15} />{fmtInt(p.comment_count)} bình luận</span>
          {url && <a href={url} target="_blank" rel="noopener noreferrer">Xem bài <ArrowSquareOut size={13} /></a>}
        </div>
      </div>
      <Tooltip title={why}>
        <label className="pk-ai-master">
          <span>Auto inbox</span>
          <Switch className="pk-ai-onoff" checked={p.auto_inbox_enabled} loading={busy} disabled={!p.can_write} checkedChildren="ON" unCheckedChildren="OFF" aria-label="Auto inbox của bài này" onChange={onToggle} />
        </label>
      </Tooltip>
    </div>
  );
}

interface ToggleWiring {
  toggleRef: ToggleRef;
  setWorking: (v: boolean) => void;
  /** Báo công tắc ở đầu hộp trạng thái vừa được máy chủ nhận */
  setOn: (on: boolean) => void;
}

function Loader({ post, onClose, onSaved, onOpenShared, sharedVersion, toggleRef, setWorking, setOn }: { post: PostItem } & Pick<Props, 'onClose' | 'onSaved' | 'onOpenShared' | 'sharedVersion'> & ToggleWiring) {
  const cfg = useApi<PostAuto>(`/pk/auto-inbox/${post.page_id}/posts/${post.post_ref}`);
  const ov = useApi<AutoOverview>(`/pk/auto-inbox/${post.page_id}`);
  // Mẫu chung vừa được lưu ở hộp bên cạnh: nạp lại tổng quan của gian, giữ nguyên phần đang sửa của bài
  const seen = useRef(sharedVersion);
  const reloadOverview = ov.reload;
  useEffect(() => {
    if (seen.current === sharedVersion) return;
    seen.current = sharedVersion;
    reloadOverview();
  }, [sharedVersion, reloadOverview]);
  const error = cfg.error ?? ov.error;
  if (error) return <div className="pk-ai-body"><Alert type="error" showIcon message={error} action={<Button size="small" onClick={() => { cfg.reload(); ov.reload(); }}>Thử lại</Button>} /></div>;
  if (!cfg.data || !ov.data) return <div className="pk-ai-body"><Skeleton active paragraph={{ rows: 8 }} /></div>;
  if (!ov.data.supported) return <div className="pk-ai-body"><Alert type="info" showIcon message="Chỉ gian Facebook, Instagram nối thẳng Meta mới có Auto inbox." /></div>;
  return <PostEditor post={post} cfg={cfg.data} overview={ov.data} onClose={onClose} onSaved={onSaved} onOpenShared={onOpenShared} toggleRef={toggleRef} setWorking={setWorking} setOn={setOn} onPersisted={cfg.reload} />;
}

function Block({ icon, title, aside, children }: { icon: ReactNode; title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="pk-ai-block">
      <div className="pk-ai-blockhead">
        <h3>{icon}{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** Một dòng của khối "Làm kèm": biểu tượng, nhãn (và chú thích), ô tích bên phải. */
function ExtraRow({ icon, label, note, checked, disabled, onChange, children }: { icon: ReactNode; label: string; note?: ReactNode; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void; children?: ReactNode }) {
  return (
    <div className={`pk-ai-extra${disabled ? ' off' : ''}`}>
      <span className="pk-ai-extra-ico">{icon}</span>
      <div className="pk-ai-extra-main">
        <div className="pk-ai-extra-label">{label}{note}</div>
        {children}
      </div>
      <Checkbox checked={checked} disabled={disabled} aria-label={label} onChange={(e) => onChange(e.target.checked)} />
    </div>
  );
}

function PostEditor({ post, cfg, overview, onClose, onSaved, onOpenShared, toggleRef, setWorking, setOn, onPersisted }: { post: PostItem; cfg: PostAuto; overview: AutoOverview; onPersisted: () => void } & Pick<Props, 'onClose' | 'onSaved' | 'onOpenShared'> & ToggleWiring) {
  const { message } = AntApp.useApp();
  const initial = useMemo(() => draftOf(cfg), [cfg]);
  const [d, setD] = useState<Draft>(initial);
  const [image, setImage] = useState<AutoImage | null>(cfg.image);
  const [err, setErr] = useState<ErrorSlot | null>(null);
  const [saving, setSaving] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [needShared, setNeedShared] = useState(false);
  const log = useLog(post.page_id, post.post_ref, logOpen);
  const logRef = useRef<HTMLDivElement>(null);
  // Bảng nằm cuối vùng cuộn: mở ra thì cuộn vào tầm nhìn
  useEffect(() => {
    if (logOpen) logRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [logOpen]);
  const editable = cfg.can_edit;
  const set = <K extends keyof Draft>(k: K, v: Draft[K]): void => setD((x) => ({ ...x, [k]: v }));
  const slot = (...s: ErrorSlot['slot'][]): ErrorSlot | null => (err && err.slot !== null && s.includes(err.slot) ? err : null);
  const dirty = JSON.stringify(d) !== JSON.stringify(initial);
  const variables = { male: overview.reply.male, female: overview.reply.female, unknown: overview.reply.unknown, closings: overview.reply.closings, greetings: overview.shared.greetings, emojis: overview.shared.emojis };
  const lens = varLengths(variables);
  const over = d.use_shared_dm ? 0 : overBy(d.dm_templates, lens, overview.text_limit);
  // Các mẫu trả lời để tích chọn: bộ mẫu của gian, cộng mẫu đã chọn từ trước mà bộ mẫu không còn
  const replyOptions = [...new Set([...overview.reply.templates, ...cfg.reply_templates])];
  const picked = pickedCount(d.reply_templates, replyOptions);
  const sharedCount = overview.shared.dm_templates.length;

  /** Kiểm rồi ghi cấu hình đang soạn của bài; trả true khi đã ghi (lỗi thì hiện cạnh ô sai) */
  const persist = async (): Promise<boolean> => {
    const keywords = cleanLines(d.keywords);
    const own = cleanLines(d.dm_templates);
    if (!d.match_all && !keywords.length) { setErr({ slot: 'keywords', index: null, text: 'Cần ít nhất một từ khoá, hoặc chọn "Mọi bình luận"' }); return false; }
    if (!d.use_shared_dm && !own.length) { setErr({ slot: 'dm', index: null, text: 'Cần ít nhất một mẫu tin nhắn riêng, hoặc chọn dùng Mẫu chung' }); return false; }
    setSaving(true);
    setErr(null);
    try {
      await api(`/pk/auto-inbox/${post.page_id}/posts/${post.post_ref}`, {
        method: 'PUT',
        body: {
          use_shared_dm: d.use_shared_dm, dm_templates: d.use_shared_dm ? [] : own, match_all: d.match_all, keywords: d.match_all ? [] : keywords, match_accents: d.match_accents,
          once_per_customer: d.once_per_customer, hide_comment: d.hide_comment, auto_like: d.auto_like, auto_reply: d.auto_reply, reply_templates: d.auto_reply ? d.reply_templates : [],
        },
      });
      return true;
    } catch (e) {
      // 409: bài đang bật mà dùng Mẫu chung chưa lưu; nói thẳng thay vì lỗi chung
      setErr(e instanceof ApiError && e.status === 409 ? { slot: null, index: null, text: 'Gian chưa lưu Mẫu chung. Lưu Mẫu chung, hoặc chọn nội dung riêng cho bài này.' } : locateError(errMsg(e)));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const save = async (): Promise<void> => {
    if (!(await persist())) return;
    message.success('Đã lưu cấu hình của bài');
    onSaved();
    onClose();
  };

  // Công tắc ở đầu hộp. Tắt: tắt ngay. Bật: ghi cấu hình đang soạn trong hộp rồi bật bài theo đúng cấu hình đó;
  // còn thiếu gì (chưa có Mẫu chung, chưa có mẫu riêng, chưa có từ khoá) thì nhắc ngay tại chỗ, không chuyển sang hộp khác.
  const toggle = async (on: boolean): Promise<void> => {
    const enabledUrl = `/pk/auto-inbox/${post.page_id}/posts/${post.post_ref}/enabled`;
    if (!on) {
      setWorking(true);
      try {
        await api(enabledUrl, { method: 'PUT', body: { enabled: false } });
        setOn(false);
        message.success('Đã tắt Auto inbox của bài');
        onSaved();
      } catch (e) {
        setErr({ slot: null, index: null, text: errMsg(e) });
      } finally {
        setWorking(false);
      }
      return;
    }
    if (d.use_shared_dm && !overview.shared.saved) return setNeedShared(true);
    setNeedShared(false);
    setWorking(true);
    try {
      if (!(await persist())) return;
      await api(enabledUrl, { method: 'PUT', body: { enabled: true } });
      setOn(true);
      message.success('Đã bật Auto inbox cho bài');
      onPersisted();
      onSaved();
    } catch (e) {
      setErr({ slot: null, index: null, text: e instanceof ApiError && e.status === 409 ? 'Gian chưa lưu Mẫu chung. Soạn Mẫu chung, hoặc chọn "Riêng cho bài này" rồi gạt lại.' : errMsg(e) });
    } finally {
      setWorking(false);
    }
  };
  useEffect(() => {
    toggleRef.current = (on) => void toggle(on);
    return () => {
      toggleRef.current = null;
    };
  });

  const sharedBranch = (
    <div className="pk-ai-shared">
      {overview.shared.saved ? (
        <>
          <div className="pk-ai-shared-note">{sharedSummary(sharedCount)}</div>
          <ChatPreview pageId={post.page_id} kind="dm" templates={overview.shared.dm_templates} variables={variables} image={overview.shared.image} layout="mixed" max={3} bare />
        </>
      ) : (
        <div className="pk-ai-shared-empty">
          <span>Gian chưa lưu Mẫu chung, khách chưa có câu để nhận.</span>
          {editable && <Button type="primary" onClick={() => onOpenShared(post.page_id)}>Soạn Mẫu chung</Button>}
        </div>
      )}
      {needShared && !overview.shared.saved && <div className="pk-ai-error" role="alert">Chưa bật được: soạn Mẫu chung, hoặc chọn "Riêng cho bài này" và soạn câu, rồi gạt lại.</div>}
      {overview.shared.saved && <div className="pk-ai-shared-link"><Button type="link" size="small" onClick={() => onOpenShared(post.page_id)}>{editable ? 'Sửa Mẫu chung' : 'Xem Mẫu chung'}</Button></div>}
    </div>
  );

  return (
    <div className="pk-ai-body">
      {!editable && <Alert type="info" showIcon message="Chỉ Trưởng nhóm CS trở lên sửa được Auto inbox." />}

      <Block
        icon={<ChatCircleText size={18} weight="duotone" />} title="Tin nhắn riêng"
        aside={(
          <Segmented
            value={d.use_shared_dm ? 'shared' : 'own'} disabled={!editable}
            options={[{ label: 'Mẫu chung', value: 'shared' }, { label: 'Riêng cho bài này', value: 'own' }]}
            onChange={(v) => set('use_shared_dm', v === 'shared')}
          />
        )}
      >
        {d.use_shared_dm ? sharedBranch : (
          <>
            <LineList
              items={d.dm_templates} onChange={(v) => set('dm_templates', v)} maxItems={DM_LIMITS.items} maxLength={DM_LIMITS.length} minItems={1} vars={DM_VARS} disabled={!editable}
              placeholder="Ví dụ: #{GREETING} #{GENDER}, cửa hàng nhắn riêng để tư vấn cho #{GENDER} ạ." addLabel="Thêm mẫu câu" error={slot('dm')}
              measure={(t) => worstCaseLength(t, lens)} limit={overview.text_limit} imageLimit={image ? CARD_TEXT_MAX : null}
            />
            <ImageField pageId={post.page_id} postRef={post.post_ref} image={image} onChange={setImage} disabled={!editable} error={slot('image')} />
            <ChatPreview pageId={post.page_id} kind="dm" templates={d.dm_templates} variables={variables} image={image} layout="mixed" max={3} />
          </>
        )}
      </Block>

      <Block icon={<Funnel size={18} weight="duotone" />} title="Gửi cho" aside={(
        <Segmented
          value={d.match_all ? 'all' : 'kw'} disabled={!editable}
          options={[{ label: 'Mọi bình luận', value: 'all' }, { label: 'Có từ khoá', value: 'kw' }]}
          onChange={(v) => set('match_all', v === 'all')}
        />
      )}>
        {!d.match_all && (
          <>
            <Select
              mode="tags" style={{ width: '100%' }} tokenSeparators={[',']} open={false} value={d.keywords} disabled={!editable} status={slot('keywords') ? 'error' : undefined}
              placeholder="Gõ từ khoá rồi nhấn Enter" maxTagTextLength={KEYWORD_MAX} onChange={(v: string[]) => set('keywords', v.slice(0, MAX_KEYWORDS))}
            />
            <Checkbox checked={d.match_accents} disabled={!editable} onChange={(e) => set('match_accents', e.target.checked)}>Khớp đúng dấu (mặc định không phân biệt dấu)</Checkbox>
          </>
        )}
        <FieldError error={slot('keywords')} />
        <Checkbox checked={d.once_per_customer} disabled={!editable} onChange={(e) => set('once_per_customer', e.target.checked)}>Mỗi khách chỉ nhắn một lần trên bài này</Checkbox>
      </Block>

      <Block icon={<Lightning size={18} weight="duotone" />} title="Làm kèm sau khi nhắn riêng">
        <div className="pk-ai-extras">
          <ExtraRow icon={<Heart size={18} />} label="Thích bình luận của khách" checked={d.auto_like} disabled={!editable || !overview.can_like} onChange={(v) => set('auto_like', v)}>
            {!overview.can_like && <div className="pk-ai-extra-note">Instagram không hỗ trợ thích bình luận.</div>}
          </ExtraRow>
          <ExtraRow
            icon={<ArrowBendUpLeft size={18} />} label="Trả lời bình luận" checked={d.auto_reply} disabled={!editable} onChange={(v) => set('auto_reply', v)}
            note={<span className="pk-ai-extra-sub"> · {replySummary(picked, replyOptions.length)}</span>}
          >
            {d.auto_reply && (
              <div className="pk-ai-extra-note">
                Lời kết, xưng hô và nhãn dán lấy từ Mẫu chung.{' '}
                <Button type="link" size="small" disabled={!editable} onClick={() => setPicking(true)}>Chọn mẫu</Button>
              </div>
            )}
            <FieldError error={slot('reply', 'post_reply')} />
          </ExtraRow>
          <ExtraRow icon={<EyeSlash size={18} />} label="Ẩn bình luận của khách" checked={d.hide_comment} disabled={!editable} onChange={(v) => set('hide_comment', v)} />
        </div>
      </Block>

      {logOpen && (
        <div className="pk-ai-logpanel" ref={logRef}>
          <LogTable rows={log.rows ?? []} loading={log.loading} onReload={log.reload} />
        </div>
      )}
      {err && !err.slot && <Alert type="error" showIcon message={err.text} />}
      {over > 0 && <div className="pk-ai-error" role="alert">Có mẫu vượt giới hạn {fmtInt(overview.text_limit)} ký tự ({fmtInt(over)} ký tự)</div>}

      <div className="pk-ai-foot sticky">
        <button type="button" className="pk-ai-logbtn" aria-expanded={logOpen} onClick={() => setLogOpen((v) => !v)}>
          <Newspaper size={16} />{logLabel(cfg.pending, logOpen)}
        </button>
        <span className="grow" />
        <Button onClick={onClose}>Đóng</Button>
        <Button type="primary" loading={saving} disabled={!editable || !dirty || over > 0} onClick={() => void save()}>Lưu</Button>
      </div>

      <Modal open={picking} onCancel={() => setPicking(false)} title="Chọn mẫu trả lời cho bài này" width={560} centered destroyOnHidden className="pk-set-modal" classNames={{ mask: 'pk-set-mask' }}
        footer={(
          <div className="pk-ai-pickfoot">
            <Button disabled={!d.reply_templates.length} onClick={() => set('reply_templates', [])}>Dùng cả bộ mẫu</Button>
            <Button type="primary" onClick={() => setPicking(false)}>Xong</Button>
          </div>
        )}
      >
        <div className="pk-ai-pickhelp">Không chọn mẫu nào thì mỗi bình luận nhận ngẫu nhiên một mẫu trong cả bộ ({replyOptions.length} mẫu). Chọn vài mẫu thì chỉ bốc trong các mẫu đó.{editable && <> Thêm, sửa hay xoá mẫu: <Button type="link" size="small" className="pk-ai-picklink" onClick={() => { setPicking(false); onOpenShared(post.page_id, 'reply'); }}>Sửa bộ mẫu</Button></>}</div>
        <div className="pk-ai-picks">
          {replyOptions.map((t) => (
            <Checkbox key={t} checked={d.reply_templates.includes(t)} disabled={!editable} onChange={(e) => set('reply_templates', togglePick(d.reply_templates, replyOptions, t, e.target.checked))}>{t}</Checkbox>
          ))}
        </div>
      </Modal>
    </div>
  );
}
