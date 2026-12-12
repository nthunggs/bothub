// Thử bot: thiết lập lần thử ở trên (bot, gian, loại bot, loại tin), chat như khách bên trái, "Bot đã làm gì" của câu đang chọn
// bên phải (các bước, số đo, nhật ký máy chủ, chép), dưới đó là giỏ và đơn nháp của lần thử. Chạy thử, không gửi cho khách, không ghi đơn.
import { Button, Input, Segmented, Select, Tooltip } from 'antd';
import { ArrowCounterClockwise, CaretLeft, CaretRight, Copy, Image as ImageIcon, Package, PaperPlaneRight, ShieldCheck, ShoppingBag, X } from '@phosphor-icons/react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useApi } from '../../api';
import type { Bot, PagesResponse } from '../../types';
import { BotHead, EmptyPanel, LoadState, useNotify } from './bot-kit';
import { MODE_TEXT, RouteTag, SOURCE_TEXT, TryCart, TryMetrics, TryTrace, seconds, traceText } from './try-trace';
import { TRY_HISTORY_MAX, TRY_SUGGESTED, useTrySession, type TryExtra, type TryLang, type TryMode, type TrySource } from './try-session';
import { readTryImage, type TryImage } from './try-image';
import { TryProductPicker } from './try-product-picker';
import { TrySharedCardPicker } from './try-shared-card-picker';
import './try-bot.css';

export function TryBotPage() {
  const bots = useApi<{ bots: Bot[] }>('/bots');
  const pages = useApi<PagesResponse>('/pages');
  const [botId, setBotId] = useState<number | null>(null);
  const [pageId, setPageId] = useState<number | undefined>(undefined);

  const list = bots.data?.bots ?? [];
  useEffect(() => {
    if (botId === null && list[0]) setBotId(Number(list[0].id));
  }, [list, botId]);

  const allPages = (pages.data?.groups.flatMap((g) => g.pages) ?? []).filter((p) => botId === null || Number(p.bot_id) === botId);
  // Mặc định thử bot mới khi gian đã bật bot tạo đơn, hoặc chưa chọn gian mà bot có nguồn giá Sapo
  const chosenPage = allPages.find((p) => p.id === pageId);
  const chosenBot = list.find((b) => Number(b.id) === botId);
  const orderDefault = chosenPage ? chosenPage.order_bot : chosenBot?.price_source === 'sapo';
  const s = useTrySession({ botId, pageId, orderDefault });
  // Thẻ sản phẩm chỉ thử được khi đã chọn gian sàn có danh sách sản phẩm
  const cardPage = chosenPage && (chosenPage.platform === 'shopee' || chosenPage.platform === 'tiktok_shop') ? { id: chosenPage.id, name: chosenPage.name } : null;
  // Thẻ sản phẩm danh mục Messenger/Instagram thử được khi chưa chọn gian (coi như Facebook) hoặc đã chọn gian Facebook, Instagram
  const metaCardBot = botId !== null && (!chosenPage || chosenPage.platform === 'facebook' || chosenPage.platform === 'instagram') ? botId : null;
  const [sel, setSel] = useState<number | null>(null);
  // Có câu mới hoặc bắt đầu lại: quay về câu mới nhất
  useEffect(() => setSel(null), [s.turns.length]);

  return (
    <>
      <BotHead
        title="Thử bot"
        extra={
          <>
            <span className="pk-try-safe">
              <ShieldCheck size={16} weight="fill" aria-hidden />
              Chạy thử: không gửi cho khách, không ghi đơn
            </span>
            <Button icon={<ArrowCounterClockwise size={16} />} disabled={s.turns.length === 0 || s.busy} onClick={s.reset}>
              Bắt đầu lại
            </Button>
          </>
        }
      />
      <LoadState loading={bots.loading} error={bots.error} onRetry={bots.reload}>
        {list.length === 0 ? (
          <EmptyPanel title="Chưa có bot nào" text="Quản trị tạo bot trong Cài đặt bot, mục Bot và nguồn giá." />
        ) : (
          <div className="pk-try">
            <section className="pk-try-setup" aria-label="Thiết lập lần thử">
              <label className="pk-try-field">
                <span>Bot</span>
                <Select
                  style={{ width: 220 }}
                  aria-label="Chọn bot"
                  value={botId ?? undefined}
                  onChange={(v) => {
                    setBotId(Number(v));
                    setPageId(undefined);
                  }}
                  options={list.map((b) => ({ value: Number(b.id), label: b.name }))}
                />
              </label>
              <label className="pk-try-field">
                <span>Gian</span>
                <Select
                  style={{ width: 260 }}
                  aria-label="Chọn gian"
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  placeholder="Không chọn gian cụ thể"
                  loading={pages.loading}
                  value={pageId}
                  onChange={(v) => setPageId(v === undefined || v === null ? undefined : Number(v))}
                  options={allPages.map((p) => ({ value: p.id, label: p.name }))}
                />
              </label>
              <div className="pk-try-field">
                <span id="pk-try-mode">Bot trả lời</span>
                <Segmented<TryMode>
                  aria-labelledby="pk-try-mode"
                  value={s.mode}
                  onChange={s.setMode}
                  options={[
                    { value: 'order', label: 'Tư vấn và tạo đơn (mới)' },
                    { value: 'classic', label: 'Bot cũ' },
                  ]}
                />
              </div>
              <div className="pk-try-field">
                <span id="pk-try-source">Khách gửi qua</span>
                <Segmented<TrySource>
                  aria-labelledby="pk-try-source"
                  value={s.source}
                  onChange={s.setSource}
                  options={[
                    { value: 'inbox', label: 'Tin nhắn' },
                    { value: 'comment', label: 'Bình luận' },
                  ]}
                />
              </div>
              {s.mode === 'order' && (
                <div className="pk-try-field">
                  <span id="pk-try-lang">Ngôn ngữ trả lời</span>
                  <Segmented<TryLang>
                    aria-labelledby="pk-try-lang"
                    value={s.lang}
                    onChange={s.setLang}
                    options={[
                      { value: 'setting', label: 'Theo Cài đặt' },
                      { value: 'on', label: 'Thử: theo ngôn ngữ khách' },
                      { value: 'off', label: 'Thử: chỉ tiếng Việt' },
                    ]}
                  />
                </div>
              )}
            </section>
            <div className="pk-try-grid">
              <TryChat s={s} sel={sel} setSel={setSel} botReady={botId !== null} cardPage={cardPage} metaCardBot={metaCardBot} />
              <TrySide s={s} sel={sel} setSel={setSel} botName={chosenBot?.name} pageName={chosenPage?.name} />
            </div>
          </div>
        )}
      </LoadState>
    </>
  );
}

type Session = ReturnType<typeof useTrySession>;
/** Câu đang xem ở "Bot đã làm gì": null là câu mới nhất */
interface TurnPick {
  sel: number | null;
  setSel: (i: number | null) => void;
}

function TryChat({ s, sel, setSel, botReady, cardPage, metaCardBot }: { s: Session; botReady: boolean; cardPage: { id: number; name: string } | null; metaCardBot: number | null } & TurnPick) {
  const notify = useNotify();
  const [text, setText] = useState('');
  const [image, setImage] = useState<TryImage | null>(null);
  const [picking, setPicking] = useState(false);
  const [pickingShared, setPickingShared] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const shown = sel ?? s.turns.length - 1;

  useEffect(() => {
    const box = boxRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [s.turns]);

  const send = (msg: string, extra?: TryExtra): void => {
    if ((!msg.trim() && !extra) || s.busy || !botReady) return;
    setText('');
    setImage(null);
    void s.send(msg, extra);
  };
  const sendImage = (): void => send(text, image ? { image } : undefined);
  const attach = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    try {
      setImage(await readTryImage(file));
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Không đọc được ảnh', 'error');
    }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    // Enter gửi, Shift+Enter xuống dòng; đang gõ dấu (bộ gõ tiếng Việt) thì không gửi
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      sendImage();
    }
  };

  return (
    <section className="pk-try-card pk-try-chat-card" aria-label="Hội thoại thử">
      <header className="pk-try-card-head">
        <h3>Hội thoại thử</h3>
        <span className="pk-try-chip">
          {MODE_TEXT[s.mode]} · {SOURCE_TEXT[s.source]}
        </span>
        <span className="pk-try-head-note">Bot nhớ {s.memory}/{TRY_HISTORY_MAX} câu gần nhất</span>
      </header>
      {s.mode === 'order' && s.source === 'comment' && (
        <p className="pk-try-hint">Bình luận: bot chỉ tra cứu và trả lời ngắn, không giỏ, không đơn; khách muốn mua thì bot mời nhắn riêng.</p>
      )}
      <div className="pk-try-chat" ref={boxRef} aria-live="polite">
        {s.turns.length === 0 && (
          <div className="pk-try-chat-empty">
            <strong>{botReady ? 'Gõ như khách hỏi để xem bot trả lời' : 'Chọn bot trước khi thử'}</strong>
            <p>
              {s.mode === 'order'
                ? 'Gõ nhiều câu nối tiếp (vd "lấy 2 hộp" rồi "giao về 12 Tôn Thất Tùng, SĐT …"). Bot tra kho thật; giỏ và đơn nháp chỉ nằm trong lần thử này.'
                : 'Bot cũ trả lời bằng câu mẫu và sổ tay, nhờ AI khi không khớp câu mẫu.'}
            </p>
            <p>Bấm vào câu bot trả lời để xem bot đã làm gì ở câu đó.</p>
          </div>
        )}
        {s.turns.map((t, i) => (
          <div key={i} className="pk-try-turn">
            <div className="pk-try-bubble customer">
              {t.extra?.preview && <img className="pk-try-bubble-img" src={t.extra.preview} alt="Ảnh khách gửi thử" />}
              {t.extra?.cardTitle && (
                <span className="pk-try-bubble-card">
                  <ShoppingBag size={14} aria-hidden /> Thẻ sản phẩm: {t.extra.cardTitle}
                </span>
              )}
              {t.text}
            </div>
            {t.result && (
              <div
                role="button"
                tabIndex={0}
                aria-pressed={shown === i}
                aria-label={`Xem bot đã làm gì ở câu ${i + 1}`}
                className={`pk-try-bubble bot${shown === i ? ' on' : ''}`}
                onClick={() => setSel(i)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSel(i);
                  }
                }}
              >
                <span className="pk-try-bubble-text">{t.result.draft || <em>Bot không soạn câu nào</em>}</span>
                <span className="pk-try-bubble-foot">
                  <RouteTag route={t.result.route} />
                  <span>{seconds(t.result.latencyMs)}</span>
                  {(!t.result.guard.ok || (t.result.check_notes?.length ?? 0) > 0) && <span className="pk-try-flag">Cần kiểm</span>}
                </span>
              </div>
            )}
            {t.error && <div className="pk-try-bubble error">{t.error}</div>}
            {!t.result && !t.error && <div className="pk-try-bubble bot pending">Bot đang soạn…</div>}
          </div>
        ))}
      </div>
      <div className="pk-try-quick" aria-label="Câu hỏi mẫu">
        {TRY_SUGGESTED.map((q) => (
          <button key={q} type="button" className="pk-try-quick-item" disabled={!botReady || s.busy} onClick={() => send(q)}>
            {q}
          </button>
        ))}
      </div>
      <form
        className="pk-try-input"
        onSubmit={(e) => {
          e.preventDefault();
          sendImage();
        }}
      >
        <input ref={fileRef} type="file" accept="image/*" hidden aria-label="Chọn ảnh khách gửi" onChange={(e) => {
          void attach(e.target.files?.[0]);
          e.target.value = '';
        }} />
        <Tooltip title="Thử khi khách gửi ảnh (bot xem ảnh)">
          <Button aria-label="Đính kèm ảnh" icon={<ImageIcon size={16} />} disabled={!botReady || s.busy} onClick={() => fileRef.current?.click()} />
        </Tooltip>
        <Tooltip title={cardPage ? 'Thử khi khách gửi thẻ sản phẩm của sàn' : 'Chọn gian Shopee hoặc TikTok Shop ở trên để thử thẻ sản phẩm'}>
          <Button aria-label="Gửi thẻ sản phẩm" icon={<ShoppingBag size={16} />} disabled={!botReady || s.busy || !cardPage} onClick={() => setPicking(true)} />
        </Tooltip>
        <Tooltip title={metaCardBot !== null ? 'Thử khi khách Messenger, Instagram chỉ gửi thẻ sản phẩm (không kèm chữ)' : 'Chọn gian Facebook hoặc Instagram (hoặc bỏ chọn gian) để thử thẻ sản phẩm Messenger'}>
          <Button aria-label="Gửi thẻ sản phẩm Messenger hoặc Instagram" icon={<Package size={16} />} disabled={!botReady || s.busy || metaCardBot === null} onClick={() => setPickingShared(true)} />
        </Tooltip>
        <Input.TextArea
          value={text}
          maxLength={2000}
          autoSize={{ minRows: 1, maxRows: 4 }}
          placeholder="Nhập câu khách hỏi, Enter để gửi, Shift+Enter xuống dòng"
          aria-label="Câu khách hỏi"
          disabled={!botReady}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
        />
        <Button type="primary" htmlType="submit" loading={s.busy} disabled={!botReady || (!text.trim() && !image)} icon={<PaperPlaneRight size={16} weight="fill" />}>
          Gửi thử
        </Button>
      </form>
      {image && (
        <div className="pk-try-attach">
          <img src={image.preview} alt="Ảnh sẽ gửi thử" />
          <span>Ảnh sẽ gửi cùng câu này (có thể gõ thêm chữ hoặc gửi riêng ảnh)</span>
          <Button size="small" type="text" aria-label="Bỏ ảnh" icon={<X size={14} />} onClick={() => setImage(null)} />
        </div>
      )}
      {pickingShared && metaCardBot !== null && (
        <TrySharedCardPicker
          botId={metaCardBot}
          onClose={() => setPickingShared(false)}
          onPick={(p) => {
            setPickingShared(false);
            send('', { sharedCard: p });
          }}
        />
      )}
      {picking && cardPage && (
        <TryProductPicker
          pageId={cardPage.id}
          pageName={cardPage.name}
          onClose={() => setPicking(false)}
          onPick={(p) => {
            setPicking(false);
            send('', { card: p });
          }}
        />
      )}
    </section>
  );
}

function TrySide({ s, sel, setSel, botName, pageName }: { s: Session; botName?: string; pageName?: string } & TurnPick) {
  const notify = useNotify();
  const n = s.turns.length;
  const idx = sel ?? n - 1;
  const turn = n > 0 ? s.turns[idx] : undefined;
  const r = turn?.result;

  const copy = async (): Promise<void> => {
    if (!turn || !r) return;
    try {
      await navigator.clipboard.writeText(traceText(r, { index: idx, question: turn.text, mode: s.mode, source: s.source, bot: botName, page: pageName }));
      notify('Đã chép các bước của câu này');
    } catch {
      notify('Trình duyệt không cho chép, chọn chữ rồi chép tay', 'error');
    }
  };

  return (
    <aside className="pk-try-side" aria-label="Bot đã làm gì">
      <section className="pk-try-card">
        <header className="pk-try-card-head">
          <h3>Bot đã làm gì</h3>
          <span className="pk-try-head-end">
            {n > 0 && (
              <span className="pk-try-pager">
                <Button size="small" type="text" aria-label="Câu trước" icon={<CaretLeft size={14} />} disabled={idx <= 0} onClick={() => setSel(idx - 1)} />
                <span>Câu {idx + 1}/{n}</span>
                <Button size="small" type="text" aria-label="Câu sau" icon={<CaretRight size={14} />} disabled={idx >= n - 1} onClick={() => setSel(idx + 1 === n - 1 ? null : idx + 1)} />
              </span>
            )}
            <Tooltip title="Chép câu hỏi, câu bot soạn và các bước để gửi người khác xem">
              <Button size="small" icon={<Copy size={14} />} disabled={!r} onClick={() => void copy()}>
                Chép
              </Button>
            </Tooltip>
          </span>
        </header>
        {!turn && <p className="pk-try-empty-note">Gửi một câu thử để xem từng bước: câu mẫu có khớp không, bot gọi công cụ nào, lưới chặn, độ chắc, lý do chuyển nhân viên.</p>}
        {turn && (
          <div className="pk-try-side-body">
            <blockquote className="pk-try-question">
              <span>Khách hỏi</span>
              {turn.text || (turn.extra?.cardTitle ? `Thẻ sản phẩm: ${turn.extra.cardTitle}` : turn.extra?.preview ? '(ảnh khách gửi)' : '')}
              {r?.card_text && <em className="pk-try-question-card">Bot đọc thẻ: {r.card_text}</em>}
            </blockquote>
            {r && (
              <>
                <div className="pk-try-outcome">
                  <RouteTag route={r.route} />
                  <TryMetrics r={r} />
                </div>
                <TryTrace r={r} />
              </>
            )}
            {turn.error && <p className="pk-try-error">{turn.error}</p>}
            {!r && !turn.error && <p className="pk-try-empty-note">Bot đang chạy câu này…</p>}
          </div>
        )}
      </section>
      {s.mode === 'order' && (
        <section className="pk-try-card">
          <header className="pk-try-card-head">
            <h3>Giỏ và đơn nháp</h3>
            <span className="pk-try-head-note">Chỉ trong lần thử, không ghi gì</span>
          </header>
          {s.source === 'comment' ? (
            <p className="pk-try-empty-note">Bình luận không có giỏ và đơn nháp.</p>
          ) : s.summary ? (
            <TryCart summary={s.summary} />
          ) : (
            <p className="pk-try-empty-note">Giỏ trống. Gõ như khách muốn mua (vd "lấy 2 hộp") để bot đặt giỏ.</p>
          )}
        </section>
      )}
    </aside>
  );
}
