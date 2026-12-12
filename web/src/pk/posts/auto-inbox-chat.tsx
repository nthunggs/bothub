// Xem trước câu sẽ gửi dạng bong bóng chat (máy chủ dựng bằng POST /api/pk/auto-inbox/:pageId/preview, không gửi gì, không ghi gì).
import { ArrowClockwise } from '@phosphor-icons/react';
import { Button, Spin, Tooltip } from 'antd';
import { useEffect, useState } from 'react';
import { api, ApiError, errMsg } from '../../api';
import { cleanLines, pickBubbles, type AutoImage, type Greetings, type PreviewSamples } from './auto-inbox-lib';
import './auto-inbox.css';

interface Props {
  pageId: number;
  kind: 'dm' | 'reply';
  /** Mẫu đang soạn; để trống thì máy chủ dùng mẫu đã lưu (của bài nếu có postRef) */
  templates?: string[];
  postRef?: string;
  variables: { male?: string; female?: string; unknown?: string; closings?: string[]; greetings?: Greetings; emojis?: string[] };
  /** Ảnh đính kèm tin nhắn riêng, hiện trong bong bóng */
  image?: AutoImage | null;
  /** 'mixed': vài bong bóng xen kẽ nam nữ (hộp của bài). 'split': hai nhóm có nhãn, dùng cho cột xem trước bên phải */
  layout: 'mixed' | 'split';
  /** Số bong bóng tối đa ở bố cục 'mixed' */
  max?: number;
  /** Bỏ khung và tiêu đề: để nhúng vào khung có sẵn */
  bare?: boolean;
}

const WHO_LABEL = { male: 'Khách nam', female: 'Khách nữ' } as const;

function Bubble({ text, image, who }: { text: string; image?: AutoImage | null; who?: 'male' | 'female' }) {
  return (
    <div className="pk-ai-bubble-row">
      {who && <span className={`pk-ai-who ${who}`}>{WHO_LABEL[who]}</span>}
      <div className="pk-ai-bubble">
        {image && <img src={image.url} alt="" className="pk-ai-bubble-img" />}
        <span className="pk-ai-bubble-text">{text}</span>
      </div>
    </div>
  );
}

export function ChatPreview({ pageId, kind, templates, postRef, variables, image, layout, max = 3, bare }: Props) {
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<{ samples: PreviewSamples | null; error: string | null; loading: boolean }>({ samples: null, error: null, loading: false });
  const lines = templates ? cleanLines(templates) : undefined;
  const body = JSON.stringify({
    kind,
    ...(lines ? { templates: lines } : {}),
    ...(postRef ? { post_ref: postRef } : {}),
    variables: {
      ...(variables.male?.trim() ? { male: variables.male.trim() } : {}),
      ...(variables.female?.trim() ? { female: variables.female.trim() } : {}),
      ...(variables.unknown?.trim() ? { unknown: variables.unknown.trim() } : {}),
      ...(variables.closings ? { closings: cleanLines(variables.closings) } : {}),
      ...(variables.greetings ? { greetings: { morning: cleanLines(variables.greetings.morning), afternoon: cleanLines(variables.greetings.afternoon), evening: cleanLines(variables.greetings.evening) } } : {}),
      ...(variables.emojis ? { emojis: cleanLines(variables.emojis) } : {}),
    },
    count: 2,
    n: nonce,
  });
  const empty = lines !== undefined && lines.length === 0;
  useEffect(() => {
    if (empty) return;
    let alive = true;
    setState((s) => ({ ...s, loading: true }));
    // Gõ xong khoảng nửa giây thì mới hỏi máy chủ
    const t = setTimeout(() => {
      const { n: _n, ...payload } = JSON.parse(body) as Record<string, unknown>;
      api<PreviewSamples>(`/pk/auto-inbox/${pageId}/preview`, { method: 'POST', body: payload })
        .then((r) => alive && setState({ samples: r, error: null, loading: false }))
        .catch((e: unknown) => alive && setState({ samples: null, error: e instanceof ApiError ? e.message : errMsg(e), loading: false }));
    }, 500);
    return () => { alive = false; clearTimeout(t); };
  }, [pageId, body, empty]);

  const s = state.samples;
  const content = empty ? <div className="pk-ai-muted">Chưa có mẫu để xem trước.</div>
    : state.error ? <div className="pk-ai-muted bad">{state.error}</div>
    : !s ? <Spin size="small" />
    : layout === 'mixed' ? <div className="pk-ai-chat">{pickBubbles(s, max).map((b, i) => <Bubble key={i} who={b.who} text={b.text} image={image} />)}</div>
    : (
      <div className="pk-ai-chat">
        {(['male', 'female'] as const).map((who) => (
          <div key={who} className="pk-ai-chat-group">
            <div className="pk-ai-chat-label">{WHO_LABEL[who]}</div>
            {s[who].slice(0, 2).map((t, i) => <Bubble key={i} text={t} image={image} />)}
          </div>
        ))}
      </div>
    );

  const refresh = (
    <Tooltip title="Xem câu khác">
      <Button type="text" size="small" aria-label="Xem câu khác" disabled={empty} icon={<ArrowClockwise size={16} className={state.loading ? 'pk-spin' : undefined} />} onClick={() => setNonce((n) => n + 1)} />
    </Tooltip>
  );
  if (bare) return <div className="pk-ai-chatbox bare">{content}<div className="pk-ai-chat-refresh">{refresh}</div></div>;
  return (
    <div className={`pk-ai-chatbox ${layout}`}>
      <div className="pk-ai-chatbox-head"><span>Xem trước</span>{refresh}</div>
      {content}
    </div>
  );
}
