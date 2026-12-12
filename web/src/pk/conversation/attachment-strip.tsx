// Dải xem trước ảnh, tệp đã chọn trong ô soạn, mỗi cái có nút bỏ.
import { Button } from 'antd';
import { FileText, X } from '@phosphor-icons/react';
import { fmtSize, type PendingFile } from './attachments';

export function AttachmentStrip({ items, onRemove, disabled }: { items: PendingFile[]; onRemove: (key: string) => void; disabled: boolean }) {
  if (items.length === 0) return null;
  return (
    <ul className="pk-attach-strip" aria-label="Ảnh và tệp sẽ gửi">
      {items.map((it) => (
        <li key={it.key} className={`pk-attach${it.isImage ? ' img' : ''}`}>
          {it.preview ? <img src={it.preview} alt={it.file.name} /> : <FileText size={26} aria-hidden />}
          {!it.isImage && (
            <span className="pk-attach-info">
              <span className="pk-clip" title={it.file.name}>{it.file.name}</span>
              <span className="pk-dim">{fmtSize(it.file.size)}</span>
            </span>
          )}
          <Button className="pk-attach-x" size="small" shape="circle" aria-label={`Bỏ ${it.file.name}`} disabled={disabled} onClick={() => onRemove(it.key)} icon={<X size={12} />} />
        </li>
      ))}
    </ul>
  );
}
