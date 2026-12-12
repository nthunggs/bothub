// Thẻ gợi ý ở tab đơn, hiện sau khi đơn đã duyệt (Facebook, Instagram, Zalo): tối đa 2 sản phẩm gợi ý (upsell, cross-sell) và 1 CTKM đang chạy.
// - "Chèn lời mời" chỉ đưa câu vào ô soạn tin để nhân viên đọc, sửa rồi tự gửi; thẻ không tự gửi gì cho khách.
// - "Thêm vào đơn": đơn đã tạo trên Sapo không sửa được từ đây, nên nút lập một đơn nháp mới của cùng khách, cùng kho, có sẵn sản phẩm đó,
//   rồi mở màn tạo đơn để nhân viên xem lại và bấm tạo. Khách đổi sang sản phẩm gợi ý (upsell) thì đơn cũ huỷ trên Sapo.
// - Lần bấm được ghi lại: khách mua sản phẩm này sau đó (đơn mới, hoặc thêm vào đơn cũ trên Sapo) thì doanh số tính cho người đã bấm
//   (Thống kê › Up AOV); quy tắc đầy đủ mở ở biểu tượng chữ i trên thẻ.
// Không có gợi ý nào thì không vẽ thẻ. Đơn đã duyệt rồi mà mở lại hội thoại vẫn thấy thẻ (trong 7 ngày).
import { App, Button, Popover } from 'antd';
import { Check, Gift, Info } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { MAX_REPLY } from './composer';
import { vnd } from './money';
import { Thumb } from './order-thumb';
import type { Draft } from './order-types';
import type { InsertResult } from './product-format';
import { UpAovRules } from '../up-aov-rules';

export interface UpsellItem {
  variant_id: string;
  title: string;
  image_url: string | null;
  price_vnd: number;
  kind: 'upsell' | 'cross_sell';
  pitch: string;
}

export interface UpsellPromo {
  id: number;
  name: string;
  pitch: string;
  offer: string;
  /** 'YYYY-MM-DD' */
  date_to: string;
}

export interface UpsellRes {
  order_id: number | null;
  items: UpsellItem[];
  promo: UpsellPromo | null;
}

const KIND_TEXT: Record<UpsellItem['kind'], string> = { upsell: 'Upsell', cross_sell: 'Cross-sell' };
const INSERT_MSG: Record<Exclude<InsertResult, 'ok'>, string> = {
  locked: 'Người khác đang giữ hội thoại này, chưa chèn được câu mời',
  too_long: `Chèn câu này thì tin dài quá ${MAX_REPLY.toLocaleString('vi-VN')} ký tự. Rút bớt nội dung rồi chèn lại.`,
  no_composer: 'Chưa mở ô trả lời của hội thoại này',
};

/** '2026-12-31' → '31/12/2026' */
export const dayMonthYear = (iso: string): string => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** Ghi chú của đơn nháp lập từ nút "Thêm vào đơn": để kho biết gói chung với đơn trước */
export const addOnNote = (orderName: string | null): string => (orderName ? `Đơn thêm của ${orderName}` : 'Đơn thêm sau khi tư vấn');

interface Props {
  convId: number;
  /** Đơn đã duyệt mà thẻ hiện cho */
  order: Draft;
  /** Người xem lập được đơn ở gian này: có thì hiện "Thêm vào đơn" */
  canCreate: boolean;
  /** Tên kho của đơn (để nói rõ gợi ý còn hàng ở kho nào); không biết thì bỏ dòng này */
  locationName: string | null;
  onInsert: (snippet: string) => InsertResult;
  /** Sau khi lập đơn nháp mới: tải lại tab đơn và mở màn tạo đơn */
  onDraftMade: () => void;
}

export function UpsellCard({ convId, order, canCreate, locationName, onInsert, onDraftMade }: Props) {
  const { message } = App.useApp();
  const conv = `/pk/conversation/conversations/${convId}`;
  // Đổi đơn (duyệt đơn mới) thì tải lại; lỗi hay không có gợi ý thì không hiện gì, không làm phiền nhân viên
  const { data } = useApi<UpsellRes>(`${conv}/upsell?d=${order.id}`);
  const items = data?.items ?? [];
  const promo = data?.promo ?? null;
  const orderId = data?.order_id ?? null;
  const shownFor = useRef<number | null>(null);
  const [inserted, setInserted] = useState<ReadonlySet<string>>(new Set());
  const [adding, setAdding] = useState<string | null>(null);

  useEffect(() => setInserted(new Set()), [orderId]);

  const log = (body: Record<string, unknown>): void => {
    api(`${conv}/upsell/events`, { method: 'POST', body: { draft_order_id: orderId, ...body } }).catch(() => undefined);
  };

  // Ghi một lần "thẻ hiện" cho mỗi đơn; lỗi ghi số liệu không ảnh hưởng nhân viên
  useEffect(() => {
    if (orderId === null || (!items.length && !promo) || shownFor.current === orderId) return;
    shownFor.current = orderId;
    log({ kind: 'shown', variant_ids: items.map((i) => i.variant_id) });
  }, [orderId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (orderId === null || (!items.length && !promo)) return null;

  const insert = (key: string, pitch: string, what: Record<string, unknown>): void => {
    const r = onInsert(pitch);
    if (r !== 'ok') {
      void message.error(INSERT_MSG[r]);
      return;
    }
    setInserted((s) => new Set(s).add(key));
    void message.success('Đã chèn lời mời vào ô soạn. Bạn đọc lại rồi bấm gửi.');
    log({ kind: 'insert', ...what });
  };

  /** Lập đơn nháp mới của cùng khách, cùng kho, có sẵn sản phẩm gợi ý, rồi mở màn tạo đơn */
  const addToOrder = async (i: UpsellItem): Promise<void> => {
    if (adding) return;
    setAdding(i.variant_id);
    try {
      const made = await api<{ created: boolean; draft: Draft }>(`${conv}/order`, { method: 'POST', body: order.location_id ? { location_id: order.location_id } : {} });
      const d = made.draft;
      if (d.lines.some((l) => l.variant_id === i.variant_id)) {
        void message.info('Sản phẩm này đã có trong đơn nháp đang mở');
      } else {
        try {
          await api(`${conv}/order/${d.id}`, {
            method: 'PUT',
            body: {
              customer_name: d.customer_name ?? order.customer_name ?? '', customer_phone: d.customer_phone ?? order.customer_phone ?? '',
              address: d.address ?? order.address ?? '', note: d.note ?? addOnNote(order.sapo_order_name),
              lines: [...d.lines.map((l) => ({ variant_id: l.variant_id, qty: l.qty })), { variant_id: i.variant_id, qty: 1 }],
            },
          });
          log({ kind: 'add', variant_id: i.variant_id });
          const oldOrder = order.sapo_order_name ? `đơn cũ ${order.sapo_order_name}` : 'đơn cũ';
          void message.success(i.kind === 'upsell'
            ? `Đã lập đơn nháp có ${i.title}. Khách đổi sang sản phẩm này thì nhớ huỷ ${oldOrder} trên Sapo.`
            : `Đã lập đơn nháp có ${i.title}. Xem lại rồi bấm tạo đơn.`, i.kind === 'upsell' ? 8 : 4);
        } catch (e) {
          void message.warning(`Đã lập đơn nháp nhưng chưa thêm được sản phẩm (${errMsg(e)}). Tìm sản phẩm trong màn tạo đơn.`, 8);
        }
      }
      onDraftMade();
    } catch (e) {
      void message.error(errMsg(e));
    } finally {
      setAdding(null);
    }
  };

  const insertBtn = (key: string, pitch: string, onClick: () => void) => (inserted.has(key)
    ? <Button size="small" className="pk-upsell-done" icon={<Check size={14} weight="bold" />} title={`Chèn lại: ${pitch}`} onClick={onClick}>Đã chèn</Button>
    : <Button size="small" type="primary" title={`Câu sẽ chèn: ${pitch}`} onClick={onClick}>Chèn lời mời</Button>);

  return (
    <section className="pk-upsell" aria-label="Gợi ý Up AOV">
      <div className="pk-upsell-head">
        <Gift size={16} weight="duotone" aria-hidden />
        <strong>Gợi ý Up AOV</strong>
        <Popover trigger="click" placement="leftTop" title="Quy tắc ghi nhận doanh số" content={<UpAovRules compact />}>
          <button type="button" className="pk-upsell-info" aria-label="Quy tắc ghi nhận doanh số"><Info size={15} /></button>
        </Popover>
        {items.length > 0 && locationName && <span className="pk-upsell-stock">Còn hàng ở {locationName}</span>}
      </div>
      {items.map((i) => (
        <div key={i.variant_id} className="pk-upsell-item">
          <div className="pk-upsell-main">
            <Thumb src={i.image_url} />
            <div className="pk-upsell-info">
              <span className="pk-upsell-title" title={i.title}>{i.title}</span>
              <span className="pk-upsell-meta"><span className="pk-upsell-price">{vnd(i.price_vnd)}</span><span className={`pk-upsell-kind ${i.kind}`}>{KIND_TEXT[i.kind]}</span></span>
            </div>
            <div className="pk-upsell-acts">
              {insertBtn(i.variant_id, i.pitch, () => insert(i.variant_id, i.pitch, { variant_id: i.variant_id }))}
              {canCreate && <Button size="small" type="link" loading={adding === i.variant_id} disabled={adding !== null && adding !== i.variant_id} onClick={() => void addToOrder(i)}>Thêm vào đơn</Button>}
            </div>
          </div>
          <div className="pk-upsell-pitch">{i.pitch}</div>
        </div>
      ))}
      {promo && (
        <div className="pk-upsell-item">
          <div className="pk-upsell-main">
            <span className="pk-upsell-kind promo">CTKM</span>
            <span className="pk-upsell-title" title={promo.name}>{promo.name}</span>
            <div className="pk-upsell-acts">{insertBtn(`promo:${promo.name}`, promo.pitch, () => insert(`promo:${promo.name}`, promo.pitch, { promo_name: promo.name }))}</div>
          </div>
          {promo.offer && <div className="pk-upsell-offer">{promo.offer}</div>}
          <div className="pk-upsell-until">Áp dụng đến hết {dayMonthYear(promo.date_to)}</div>
        </div>
      )}
    </section>
  );
}
