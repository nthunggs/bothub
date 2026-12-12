// Cài đặt > Công cụ > Tự sửa câu chữ: công tắc theo gian, ô thử một câu (không gửi gì cho khách), và danh sách từ gõ tắt
// dùng chung cho mọi gian (chỉ Quản trị sửa). Quy tắc sửa nằm ở máy chủ (src/inbox/text-fix.ts), màn này chỉ hỏi máy chủ.
import { App as AntApp, Button, Card, Input, Switch } from 'antd';
import { ArrowRight, Plus, TextAa, Trash } from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { Group } from './option-row';
import { pageApi, useSettings } from './settings-context';

interface FixWord {
  from: string;
  to: string;
}
interface TextFixInfo {
  words: FixWord[];
  custom: boolean;
  can_edit_words: boolean;
}

const MAX_WORDS = 200;

export function TextFixCard() {
  const { pageId, bundle, save, can } = useSettings();
  const { message } = AntApp.useApp();
  const info = useApi<TextFixInfo>(pageApi(pageId, '/text-fix'));
  const saved = info.data?.words;
  const canWords = info.data?.can_edit_words ?? false;
  const [words, setWords] = useState<FixWord[]>([]);
  const [saving, setSaving] = useState(false);
  const [sample, setSample] = useState('dạ bên em ko còn sp này ạ');
  const [result, setResult] = useState<string | null>(null);
  useEffect(() => {
    if (saved) setWords(saved);
  }, [saved]);

  // Dòng trống hẳn thì bỏ; dòng điền dở vẫn giữ để máy chủ báo lỗi khi lưu
  const clean = useMemo(() => words.map((w) => ({ from: w.from.trim(), to: w.to.trim() })).filter((w) => w.from || w.to), [words]);
  const dirty = saved !== undefined && JSON.stringify(clean) !== JSON.stringify(saved);
  const previewKey = JSON.stringify(clean.filter((w) => w.from && w.to));

  // Thử câu với danh sách đang hiện trên màn hình (kể cả chưa lưu), chờ ngừng gõ rồi mới hỏi máy chủ
  useEffect(() => {
    if (!sample.trim()) {
      setResult(null);
      return;
    }
    const t = setTimeout(() => {
      api<{ text: string }>(pageApi(pageId, '/text-fix/preview'), { method: 'POST', body: { text: sample, words: JSON.parse(previewKey) as FixWord[] } })
        .then((r) => setResult(r.text))
        .catch(() => setResult(null));
    }, 300);
    return () => clearTimeout(t);
  }, [sample, previewKey, pageId]);

  const setWord = (i: number, patch: Partial<FixWord>): void => setWords((cur) => cur.map((w, j) => (j === i ? { ...w, ...patch } : w)));
  const saveWords = async (): Promise<void> => {
    setSaving(true);
    try {
      await api(pageApi(pageId, '/text-fix/words'), { method: 'PUT', body: { words: clean } });
      void message.success('Đã lưu danh sách từ gõ tắt cho mọi gian');
      info.reload();
    } catch (e) {
      void message.error(errMsg(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="pk-set-card" title="Tự sửa câu chữ" variant="borderless">
      <Group
        icon={<TextAa size={20} />}
        title="Tự sửa khi nhân viên bấm gửi"
        desc="Viết hoa chữ đầu câu, thêm dấu chấm cuối tin, đổi từ gõ tắt theo danh sách bên dưới. Không sửa link, số điện thoại, mã đơn, và tin của bot."
        control={<Switch checked={bundle.values.text_fix} disabled={!can('text_fix')} onChange={(v) => void save({ text_fix: v }, v ? 'Đã bật tự sửa câu chữ cho gian này' : 'Đã tắt tự sửa câu chữ cho gian này')} />}
        note="Bật riêng từng gian. Khách nhận câu đã sửa; nhân viên thấy câu đã sửa trong hội thoại sau khi gửi."
      />
      <div className="pk-set-row-desc" style={{ marginTop: 12 }}>Thử một câu (không gửi cho ai, thử được cả khi công tắc đang tắt):</div>
      <Input value={sample} maxLength={300} placeholder="Gõ như nhân viên hay gõ" onChange={(e) => setSample(e.target.value)} style={{ marginTop: 4 }} />
      <div className="pk-set-hr pk-fix-result" aria-live="polite">{result ?? ' '}</div>

      <div className="pk-set-row-desc" style={{ marginTop: 16 }}>
        Từ gõ tắt, dùng chung cho mọi gian{info.data && !info.data.custom ? ' (đang dùng danh sách ban đầu)' : ''}. Chỉ đổi khi từ đứng riêng, không phân biệt hoa thường.
        {!canWords && info.data ? ' Chỉ Quản trị sửa được.' : ''}
      </div>
      {info.error && <div className="pk-set-row-desc" style={{ color: '#b42318' }}>{info.error}</div>}
      <div className="pk-fix-words">
        {words.map((w, i) => (
          // Dòng không có mã riêng; thứ tự chỉ đổi khi xoá nên dùng vị trí làm khoá
          <div className="pk-fix-word" key={i}>
            <Input value={w.from} maxLength={20} disabled={!canWords} placeholder="ko" aria-label="Từ gõ tắt" onChange={(e) => setWord(i, { from: e.target.value })} />
            <ArrowRight size={14} className="pk-fix-arrow" aria-hidden />
            <Input value={w.to} maxLength={60} disabled={!canWords} placeholder="không" aria-label="Chữ thay vào" onChange={(e) => setWord(i, { to: e.target.value })} />
            <Button type="text" disabled={!canWords} aria-label={`Xoá từ ${w.from || 'này'}`} icon={<Trash size={16} />} onClick={() => setWords((cur) => cur.filter((_, j) => j !== i))} />
          </div>
        ))}
      </div>
      <div className="pk-fix-actions">
        <Button icon={<Plus size={14} />} disabled={!canWords || words.length >= MAX_WORDS} onClick={() => setWords((cur) => [...cur, { from: '', to: '' }])}>Thêm từ</Button>
        <Button type="primary" disabled={!canWords || !dirty} loading={saving} onClick={() => void saveWords()}>Lưu danh sách</Button>
      </div>
    </Card>
  );
}
