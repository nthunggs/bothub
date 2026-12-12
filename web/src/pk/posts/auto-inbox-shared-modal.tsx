// Hộp "Mẫu chung" của gian: nội dung dùng cho mọi bài bật Auto inbox, năm phần (tab).
// Nút Lưu ghi những phần đã đổi qua PUT /api/pk/auto-inbox/:pageId/shared; ảnh tải lên và gỡ có hiệu lực ngay.
import { Info, Plus, Sticker, X } from '@phosphor-icons/react';
import { Alert, App as AntApp, Button, Checkbox, Input, InputNumber, Modal, Select, Skeleton, Tabs } from 'antd';
import { useMemo, useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { CommentStickerPicker, useStickerImages } from '../settings/comment-sticker-picker';
import {
  CARD_TEXT_MAX, CLOSING_LIMITS, CLOSING_VARS, cleanLines, DM_LIMITS, DM_VARS, EMOJI_LIMITS, fmtInt, GREETING_LIMITS, locateError, overBy, perHour, PRONOUN_MAX, REPLY_LIMITS, REPLY_VARS, STICKER_MAX, varLengths, worstCaseLength,
  type AutoImage, type AutoOverview, type ErrorSlot, type Greetings, type Limits, type ReplySet,
} from './auto-inbox-lib';
import { ChatPreview } from './auto-inbox-chat';
import { FieldError, ImageField, LineList, LogTable } from './auto-inbox-parts';
import { useLog } from './auto-inbox-log';

export type SharedTab = 'dm' | 'reply' | 'vars' | 'pace' | 'log';
type TabKey = SharedTab;
const TAB_OF: Record<string, TabKey> = { dm: 'dm', image: 'dm', reply: 'reply', closing: 'vars', greeting: 'vars', emoji: 'vars', pronoun: 'vars', limits: 'pace' };

interface Draft {
  dm: string[];
  greetings: Greetings;
  emojis: string[];
  reply: ReplySet;
  autoLike: boolean;
  limits: Limits;
}

const draftOf = (o: AutoOverview): Draft => ({
  dm: o.shared.dm_templates,
  greetings: o.shared.greetings,
  emojis: o.shared.emojis,
  reply: { enabled: o.reply.enabled, templates: o.reply.templates, closings: o.reply.closings, male: o.reply.male, female: o.reply.female, unknown: o.reply.unknown, stickers: o.reply.stickers },
  autoLike: o.auto_like_comment,
  limits: o.limits,
});

const cleanGreetings = (g: Greetings): Greetings => ({ morning: cleanLines(g.morning), afternoon: cleanLines(g.afternoon), evening: cleanLines(g.evening) });
const cleanReply = (r: ReplySet): ReplySet => ({ ...r, templates: cleanLines(r.templates), closings: cleanLines(r.closings), male: r.male.trim(), female: r.female.trim(), unknown: r.unknown.trim() });
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

interface Props {
  pageId: number | null;
  /** Lời nhắc ngắn hiện đầu hộp (ví dụ khi bật bài mà gian chưa lưu Mẫu chung) */
  notice?: string | null;
  /** Tab mở sẵn (mặc định tab tin nhắn riêng) */
  initialTab?: SharedTab;
  onClose: () => void;
  /** Gọi sau khi lưu xong */
  onSaved: () => void;
}

export function SharedModal({ pageId, notice, initialTab, onClose, onSaved }: Props) {
  const { data, loading, error, reload } = useApi<AutoOverview>(pageId ? `/pk/auto-inbox/${pageId}` : null);
  return (
    <Modal open={pageId !== null} onCancel={onClose} footer={null} width={920} centered destroyOnHidden title="Mẫu chung" className="pk-set-modal pk-ai-modal" classNames={{ mask: 'pk-set-mask' }} styles={{ body: { padding: 0, overflow: 'hidden' } }}>
      {pageId !== null && (error ? <Alert type="error" showIcon message={error} action={<Button size="small" onClick={reload}>Thử lại</Button>} />
        : !data || loading ? <Skeleton active paragraph={{ rows: 8 }} />
        : !data.supported ? <Alert type="info" showIcon message="Chỉ gian Facebook, Instagram nối thẳng Meta mới có Auto inbox." />
        : <SharedEditor key={JSON.stringify(data.shared) + JSON.stringify(data.limits)} pageId={pageId} overview={data} notice={notice ?? null} initialTab={initialTab ?? 'dm'} onClose={onClose} onSaved={onSaved} />)}
    </Modal>
  );
}

function SharedEditor({ pageId, overview, notice, initialTab, onClose, onSaved }: { pageId: number; overview: AutoOverview; notice: string | null; initialTab: SharedTab; onClose: () => void; onSaved: () => void }) {
  const { message } = AntApp.useApp();
  const initial = useMemo(() => draftOf(overview), [overview]);
  const [d, setD] = useState<Draft>(initial);
  const [image, setImage] = useState<AutoImage | null>(overview.shared.image);
  const [tab, setTab] = useState<TabKey>(initialTab);
  const [err, setErr] = useState<ErrorSlot | null>(null);
  const [saving, setSaving] = useState(false);
  const [picking, setPicking] = useState(false);
  const log = useLog(pageId, null, tab === 'log');
  const editable = overview.can_edit;
  const images = useStickerImages(pageId, d.reply.stickers);
  const slot = (s: ErrorSlot['slot']): ErrorSlot | null => (err && err.slot === s ? err : null);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]): void => setD((x) => ({ ...x, [k]: v }));
  const setReply = (patch: Partial<ReplySet>): void => setD((x) => ({ ...x, reply: { ...x.reply, ...patch } }));
  const unsaved = !overview.shared.saved;
  const lens = varLengths({ male: d.reply.male, female: d.reply.female, unknown: d.reply.unknown, closings: d.reply.closings, greetings: d.greetings, emojis: d.emojis });
  const limit = overview.text_limit;
  const over = overBy(d.dm, lens, limit);
  const dirty = unsaved || !same(d, initial);
  const previewVars = { male: d.reply.male, female: d.reply.female, unknown: d.reply.unknown, closings: d.reply.closings, greetings: d.greetings, emojis: d.emojis };
  const usesSticker = d.reply.templates.some((t) => t.includes('#{STICKER}'));

  const save = async (): Promise<void> => {
    const body: Record<string, unknown> = {};
    const dm = cleanLines(d.dm);
    const gr = cleanGreetings(d.greetings);
    const em = cleanLines(d.emojis);
    if (unsaved || !same(dm, cleanLines(initial.dm))) body.dm_templates = dm;
    if (unsaved || !same(gr, cleanGreetings(initial.greetings))) body.greetings = gr;
    if (unsaved || !same(em, cleanLines(initial.emojis))) body.emojis = em;
    const reply = cleanReply(d.reply);
    if (!same(reply, cleanReply(initial.reply))) body.reply = reply;
    if (d.autoLike !== initial.autoLike) body.auto_like_comment = d.autoLike;
    if (!same(d.limits, initial.limits)) body.limits = d.limits;
    if (!Object.keys(body).length) return onClose();
    setSaving(true);
    setErr(null);
    try {
      await api(`/pk/auto-inbox/${pageId}/shared`, { method: 'PUT', body });
      message.success('Đã lưu Mẫu chung');
      onSaved();
    } catch (e) {
      const located = locateError(errMsg(e));
      setErr(located);
      if (located.slot) setTab(TAB_OF[located.slot] ?? tab);
    } finally {
      setSaving(false);
    }
  };

  const closings = (
    <LineList
      items={d.reply.closings} onChange={(v) => setReply({ closings: v })} maxItems={CLOSING_LIMITS.items} maxLength={CLOSING_LIMITS.length} vars={CLOSING_VARS} disabled={!editable}
      placeholder="Ví dụ: Cảm ơn #{GENDER}!" addLabel="Thêm lời kết" error={slot('closing')} rows={2}
    />
  );

  const items = [
    {
      key: 'dm',
      label: 'Tin nhắn riêng',
      children: (
        <div className="pk-ai-cols">
          <div className="pk-ai-pane">
            <div className="pk-set-row-desc">Mỗi bình luận nhận một tin, chọn ngẫu nhiên một mẫu. Bài có thể dùng mẫu chung này hoặc nội dung riêng.</div>
            <LineList
              items={d.dm} onChange={(v) => set('dm', v)} maxItems={DM_LIMITS.items} maxLength={DM_LIMITS.length} minItems={1} vars={DM_VARS} disabled={!editable}
              placeholder="Ví dụ: #{GREETING} #{GENDER}, cửa hàng nhắn riêng để tư vấn cho #{GENDER} ạ." addLabel="Thêm mẫu câu" error={slot('dm')}
              measure={(t) => worstCaseLength(t, lens)} limit={limit} imageLimit={image ? CARD_TEXT_MAX : null}
            />
            <div className="pk-ai-head">Ảnh đính kèm</div>
            <ImageField pageId={pageId} image={image} onChange={setImage} disabled={!editable} error={slot('image')} />
          </div>
          <aside className="pk-ai-side"><ChatPreview pageId={pageId} kind="dm" templates={d.dm} variables={previewVars} image={image} layout="split" /></aside>
        </div>
      ),
    },
    {
      key: 'reply',
      label: 'Trả lời và thích bình luận',
      children: (
        <div className="pk-ai-cols">
          <div className="pk-ai-pane">
          <Checkbox checked={d.reply.enabled} disabled={!editable} onChange={(e) => setReply({ enabled: e.target.checked })}>Áp dụng cả khi nhân viên nhắn riêng bằng tay</Checkbox>
          <div className="pk-set-row-desc">Nhân viên nhắn riêng một bình luận xong thì gian tự trả lời công khai bình luận đó theo các mẫu dưới đây (Facebook, Instagram).</div>
          <Checkbox checked={d.autoLike} disabled={!editable || !overview.can_like} onChange={(e) => set('autoLike', e.target.checked)}>Tự thích bình luận của khách khi nhân viên trả lời</Checkbox>
          {!overview.can_like && <div className="pk-set-row-desc">Instagram không hỗ trợ thích bình luận.</div>}
          <div className="pk-ai-head">Mẫu trả lời bình luận</div>
          <div className="pk-set-row-desc">Mỗi lần chọn ngẫu nhiên một mẫu. Dùng chung cho nhắn tay và các bài bật "Tự trả lời bình luận".</div>
          <LineList
            items={d.reply.templates} onChange={(v) => setReply({ templates: v })} maxItems={REPLY_LIMITS.items} maxLength={REPLY_LIMITS.length} minItems={1} vars={REPLY_VARS} disabled={!editable}
            placeholder="Ví dụ: Dạ #{GENDER} kiểm tra tin nhắn giúp em nha. #{CLOSING}" addLabel="Thêm mẫu câu" error={slot('reply')}
          />
          <div className="pk-ai-head">Lời kết</div>
          <div className="pk-set-row-desc">Thay vào chỗ có biến Lời kết, mỗi lần chọn ngẫu nhiên một câu.</div>
          {closings}
          {overview.platform === 'facebook' && (
            <>
              <div className="pk-ai-head">Nhãn dán</div>
              <div className="pk-set-row-desc">Mẫu có biến Nhãn dán thì kèm ngẫu nhiên một nhãn dán dưới đây (tối đa {STICKER_MAX}); Facebook nhận hình nhãn dán như một ảnh trong câu trả lời.</div>
              <div className="pk-set-stk-chosen">
                {d.reply.stickers.map((s) => (
                  <span key={s.id} className="pk-set-stk-item" title={s.name || undefined}>
                    {images[s.id] ? <img src={images[s.id]} alt={s.name || 'Nhãn dán'} loading="lazy" referrerPolicy="no-referrer" /> : <Sticker size={28} aria-hidden />}
                    <button type="button" aria-label="Gỡ nhãn dán này" disabled={!editable} onClick={() => setReply({ stickers: d.reply.stickers.filter((x) => x.id !== s.id) })}><X size={12} weight="bold" /></button>
                  </span>
                ))}
                {d.reply.stickers.length < STICKER_MAX && <Button size="small" type="dashed" icon={<Plus size={14} />} disabled={!editable} onClick={() => setPicking(true)}>Thêm nhãn dán</Button>}
              </div>
              {d.reply.stickers.length > 0 && !usesSticker && <div className="pk-set-row-desc">Chưa mẫu nào có biến Nhãn dán nên chưa câu trả lời nào kèm nhãn dán.</div>}
              {d.reply.stickers.length === 0 && usesSticker && <div className="pk-set-row-desc">Mẫu có biến Nhãn dán nhưng chưa chọn nhãn dán nào: câu trả lời chỉ có chữ.</div>}
              <CommentStickerPicker pageId={pageId} open={picking} chosen={d.reply.stickers} max={STICKER_MAX} onPick={(s) => setReply({ stickers: [...d.reply.stickers, s] })} onClose={() => setPicking(false)} />
            </>
          )}
          </div>
          <aside className="pk-ai-side"><ChatPreview pageId={pageId} kind="reply" templates={d.reply.templates} variables={previewVars} layout="split" /></aside>
        </div>
      ),
    },
    {
      key: 'vars',
      label: 'Danh sách dùng cho biến',
      children: (
        <div className="pk-ai-pane">
          <div className="pk-ai-head">Xưng hô theo giới tính của khách</div>
          <div className="pk-set-prc-pronouns">
            {([['male', 'Khách nam'], ['female', 'Khách nữ'], ['unknown', 'Chưa rõ']] as const).map(([k, label]) => (
              <label key={k} className="pk-set-prc-pronoun">
                <span>{label}</span>
                <Input value={d.reply[k]} maxLength={PRONOUN_MAX} disabled={!editable} status={slot('pronoun') ? 'error' : undefined} onChange={(e) => setReply({ [k]: e.target.value } as Partial<ReplySet>)} />
              </label>
            ))}
          </div>
          <div className="pk-set-row-desc">Giới tính đoán theo tên khách; tên không đoán được thì dùng chữ ở ô "Chưa rõ".</div>
          <FieldError error={slot('pronoun')} />
          <div className="pk-ai-head">Lời kết</div>
          {closings}
          <div className="pk-ai-head">Lời chào theo buổi</div>
          <div className="pk-set-row-desc">Biến Lời chào chọn theo giờ Việt Nam: sáng 5–11 giờ, chiều 12–17 giờ, còn lại là tối.</div>
          {([['morning', 'Buổi sáng'], ['afternoon', 'Buổi chiều'], ['evening', 'Buổi tối']] as const).map(([k, label]) => (
            <div key={k} className="pk-ai-sub">
              <div className="pk-ai-subhead">{label}</div>
              <LineList
                items={d.greetings[k]} onChange={(v) => set('greetings', { ...d.greetings, [k]: v })} maxItems={GREETING_LIMITS.items} maxLength={GREETING_LIMITS.length} minItems={1} disabled={!editable}
                placeholder="Ví dụ: Chào buổi sáng" addLabel="Thêm lời chào" error={null}
              />
            </div>
          ))}
          <FieldError error={slot('greeting')} />
          <div className="pk-ai-head">Biểu tượng cảm xúc</div>
          <div className="pk-set-row-desc">Biến Biểu tượng chọn ngẫu nhiên một cái trong danh sách (tối đa {EMOJI_LIMITS.items}). Gõ hoặc dán rồi nhấn Enter.</div>
          <Select
            mode="tags" style={{ width: '100%' }} tokenSeparators={[' ', ',']} open={false} value={d.emojis} disabled={!editable} maxTagTextLength={EMOJI_LIMITS.length} status={slot('emoji') ? 'error' : undefined}
            placeholder="😊" onChange={(v: string[]) => set('emojis', v.slice(0, EMOJI_LIMITS.items))}
          />
          <FieldError error={slot('emoji')} />
        </div>
      ),
    },
    {
      key: 'pace',
      label: 'Nhịp gửi',
      children: (
        <div className="pk-ai-pane">
          <div className="pk-ai-set">
            <div className="pk-ai-setcard">
              <div className="pk-ai-setlabel">Giãn cách giữa hai tin</div>
              <div className="pk-ai-setnum">
                <InputNumber min={overview.bounds.gap_seconds.min} max={overview.bounds.gap_seconds.max} precision={0} value={d.limits.gap_seconds} disabled={!editable} aria-label="Giãn cách giữa hai tin (giây)"
                  onChange={(v) => v !== null && set('limits', { ...d.limits, gap_seconds: Math.round(v) })} />
                <span className="pk-ai-unit">giây</span>
              </div>
              <div className="pk-ai-range">Cho phép {overview.bounds.gap_seconds.min}–{overview.bounds.gap_seconds.max} giây, tối đa khoảng {fmtInt(perHour(d.limits.gap_seconds))} tin mỗi giờ.</div>
            </div>
            <div className="pk-ai-setcard">
              <div className="pk-ai-setlabel">Trần mỗi ngày</div>
              <div className="pk-ai-setnum">
                <InputNumber min={overview.bounds.daily_cap.min} max={overview.bounds.daily_cap.max} precision={0} step={100} formatter={(v) => fmtInt(Number(v ?? 0))} parser={(v) => Number((v ?? '').replace(/\D/g, ''))} value={d.limits.daily_cap} disabled={!editable} aria-label="Trần mỗi ngày (tin)"
                  onChange={(v) => v !== null && set('limits', { ...d.limits, daily_cap: Math.round(v) })} />
                <span className="pk-ai-unit">tin mỗi ngày</span>
              </div>
              <div className="pk-ai-range">Cho phép {fmtInt(overview.bounds.daily_cap.min)}–{fmtInt(overview.bounds.daily_cap.max)} tin.</div>
            </div>
          </div>
          <div className="pk-set-row-desc">Quá trần thì bình luận chưa nhắn được giữ lại và nhắn tiếp từ 00:00 hôm sau, miễn còn trong 7 ngày kể từ lúc khách bình luận.</div>
          <FieldError error={slot('limits')} />
        </div>
      ),
    },
    {
      key: 'log',
      label: 'Nhật ký',
      children: <LogTable rows={log.rows ?? overview.recent} loading={log.loading} onReload={log.reload} showPost />,
    },
  ];

  return (
    <div className="pk-ai-shared-modal">
      <div className="pk-ai-tabs">
        {notice && <div className="pk-ai-notice line"><Info size={16} weight="fill" />{notice}</div>}
        {!editable && <div className="pk-ai-notice line"><Info size={16} weight="fill" />Chỉ Trưởng nhóm CS trở lên sửa được Mẫu chung.</div>}
        {unsaved && editable && !notice && <div className="pk-ai-notice line"><Info size={16} weight="fill" />Gian chưa lưu Mẫu chung. Đây là nội dung gợi ý, sửa theo ý rồi bấm Lưu.</div>}
        <Tabs activeKey={tab} onChange={(k) => setTab(k as TabKey)} items={items} />
        {err && err.slot === null && <Alert className="pk-ai-notice" type="error" showIcon message={err.text} />}
      </div>
      <div className="pk-ai-foot">
        {over > 0 && <span className="pk-ai-error" role="alert">Có mẫu tin nhắn riêng vượt giới hạn {fmtInt(limit)} ký tự ({fmtInt(over)} ký tự)</span>}
        <Button onClick={onClose}>Đóng</Button>
        <Button type="primary" loading={saving} disabled={!editable || !dirty || over > 0} onClick={() => void save()}>Lưu</Button>
      </div>
    </div>
  );
}
