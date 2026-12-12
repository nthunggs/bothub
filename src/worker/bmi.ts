// Tư vấn cân nặng theo BMI: khách hỏi giảm cân, tăng cân thì bot xin chiều cao, cân nặng rồi gọi công cụ này.
// Máy tính toán, AI chỉ diễn đạt: số BMI, mức phân loại, số kg nên tăng hoặc giảm và gợi ý ăn uống đều lấy từ đây, không để AI tự nhẩm.
// Thang phân loại cho người trưởng thành châu Á (WHO khu vực Tây Thái Bình Dương): dưới 18,5 thiếu cân; 18,5–22,9 bình thường;
// 23–24,9 thừa cân; 25–29,9 béo phì độ I; từ 30 béo phì độ II.
import type { ToolDef } from '../lib/ai-providers/types.js';

export const BMI_TOOL: ToolDef = {
  name: 'tinh_bmi',
  description:
    'Tính BMI từ chiều cao và cân nặng khách đưa, trả mức phân loại, khoảng cân nặng hợp lý, số kg nên tăng hoặc giảm, gợi ý ăn uống và nhóm sản phẩm hợp. Bắt buộc dùng khi khách hỏi giảm cân, giảm béo, giảm mỡ, tăng cân và đã cho đủ hai số; không tự tính.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['chieu_cao_cm', 'can_nang_kg'],
    properties: {
      chieu_cao_cm: { type: 'number', description: 'Chiều cao tính bằng cm, vd khách nói "1m65" thì ghi 165' },
      can_nang_kg: { type: 'number', description: 'Cân nặng hiện tại tính bằng kg' },
    },
  },
};

const BMI_MIN = 18.5;
const BMI_MAX = 22.9;
/** Ngoài khoảng này thì không tư vấn bán: mời khách gặp bác sĩ hoặc chuyên gia dinh dưỡng, chuyển nhân viên */
const BMI_TOO_LOW = 16;
const BMI_TOO_HIGH = 35;

export type BmiDirection = 'tang' | 'giam' | 'giu';

export interface BmiAdvice {
  bmi: number;
  phan_loai: string;
  /** Khoảng cân nặng ứng với BMI 18,5–22,9 ở chiều cao này */
  can_nang_hop_ly_kg: { tu: number; den: number };
  huong: BmiDirection;
  /** Số kg để vào khoảng hợp lý (0 khi đang trong khoảng) */
  can_tang_kg: number;
  can_giam_kg: number;
  dam_moi_ngay_g: { tu: number; den: number };
  goi_y_an_uong: string[];
  nhom_san_pham: { nhom: string; tu_khoa_tim: string[]; vai_tro: string };
  can_nhan_vien: boolean;
  luu_y: string;
}

const round1 = (n: number): number => Math.round(n * 10) / 10;
const vn = (n: number): string => String(n).replace('.', ',');

function classify(bmi: number): string {
  if (bmi < BMI_MIN) return 'thiếu cân';
  if (bmi <= BMI_MAX) return 'bình thường';
  if (bmi <= 24.9) return 'thừa cân';
  if (bmi <= 29.9) return 'béo phì độ I';
  return 'béo phì độ II';
}

function diet(huong: BmiDirection, protein: { tu: number; den: number }): string[] {
  const dam = `tổng đạm khoảng ${protein.tu}–${protein.den} g mỗi ngày`;
  if (huong === 'giam') {
    return [
      'Ăn ít hơn mức cơ thể tiêu hao khoảng 300–500 kcal mỗi ngày; giảm chậm khoảng 0,5 kg mỗi tuần là vừa sức',
      `Mỗi bữa ưu tiên đạm nạc (ức gà, cá, trứng, đậu phụ) và nhiều rau, ${dam}`,
      'Bớt nước ngọt, bánh kẹo, đồ chiên; tinh bột chọn gạo lứt, khoai, yến mạch với lượng vừa phải',
      'Uống đủ nước, ngủ 7–8 tiếng, tập tạ kết hợp đi bộ nhanh hoặc cardio 3–5 buổi mỗi tuần',
    ];
  }
  if (huong === 'tang') {
    return [
      'Ăn nhiều hơn mức cơ thể tiêu hao khoảng 300–500 kcal mỗi ngày; tăng chậm khoảng 0,25–0,5 kg mỗi tuần để lên cơ nhiều hơn mỡ',
      `Chia 5–6 bữa, thêm bữa phụ (sữa, chuối, bơ đậu phộng, các loại hạt), ${dam}`,
      'Mỗi bữa đủ tinh bột và chất béo tốt: cơm, khoai, yến mạch, trứng, cá béo, dầu ô liu',
      'Tập tạ 3–4 buổi mỗi tuần và ngủ 7–8 tiếng để cơ thể hấp thu tốt',
    ];
  }
  return [
    `Giữ lượng ăn như hiện tại, nhiều rau và đủ đạm, ${dam}`,
    'Tập đều 3–4 buổi mỗi tuần, ngủ 7–8 tiếng',
  ];
}

const PRODUCTS: Record<BmiDirection, BmiAdvice['nhom_san_pham']> = {
  giam: { nhom: 'fat', tu_khoa_tim: ['carnitine', 'cla', 'isolate'], vai_tro: 'Hỗ trợ khi đã ăn và tập đúng; whey isolate giúp ăn đủ đạm mà ít đường, ít béo' },
  tang: { nhom: 'mass', tu_khoa_tim: ['mass', 'gainer'], vai_tro: 'Sữa tăng cân bổ sung năng lượng và đạm khi ăn uống chưa đủ' },
  giu: { nhom: 'whey', tu_khoa_tim: ['whey'], vai_tro: 'Whey giúp ăn đủ đạm mỗi ngày' },
};

/** Trả lời cho công cụ tinh_bmi. Số đưa vào không hợp lý thì trả `loi` để AI hỏi lại khách. Chiều cao viết theo mét (1.65) tự đổi sang cm. */
export function bmiAdvice(heightIn: unknown, weightIn: unknown): BmiAdvice | { loi: string } {
  let h = Number(heightIn);
  const w = Number(weightIn);
  if (Number.isFinite(h) && h > 0 && h < 3) h *= 100;
  if (!Number.isFinite(h) || !Number.isFinite(w) || h < 120 || h > 220 || w < 30 || w > 250) {
    return { loi: 'Chiều cao hoặc cân nặng chưa hợp lý. Hỏi lại khách chiều cao (cm) và cân nặng (kg), không đoán.' };
  }
  const m2 = (h / 100) ** 2;
  const bmi = round1(w / m2);
  const tu = Math.ceil(BMI_MIN * m2 * 10) / 10;
  const den = Math.floor(BMI_MAX * m2 * 10) / 10;
  const huong: BmiDirection = bmi < BMI_MIN ? 'tang' : bmi > BMI_MAX ? 'giam' : 'giu';
  // Người thừa cân tính đạm theo cân nặng hợp lý, không theo cân nặng hiện tại
  const base = huong === 'giam' ? den : w;
  const dam = { tu: Math.round(base * 1.6), den: Math.round(base * 2) };
  const outOfRange = bmi < BMI_TOO_LOW || bmi >= BMI_TOO_HIGH;
  return {
    bmi,
    phan_loai: classify(bmi),
    can_nang_hop_ly_kg: { tu, den },
    huong,
    can_tang_kg: huong === 'tang' ? round1(tu - w) : 0,
    can_giam_kg: huong === 'giam' ? round1(w - den) : 0,
    dam_moi_ngay_g: dam,
    goi_y_an_uong: diet(huong, dam),
    nhom_san_pham: PRODUCTS[huong],
    can_nhan_vien: outOfRange,
    luu_y: outOfRange
      ? `BMI ${vn(bmi)} nằm ngoài khoảng bot được tư vấn: khuyên khách gặp bác sĩ hoặc chuyên gia dinh dưỡng, không gợi ý sản phẩm, đặt can_nhan_vien=true.`
      : huong === 'giu'
        ? `Cân nặng đang trong khoảng hợp lý (${vn(tu)}–${vn(den)} kg). Khách vẫn muốn giảm hoặc tăng thì chỉ nên thay đổi trong khoảng này. BMI chỉ để tham khảo, không đúng với người nhiều cơ.`
        : 'BMI chỉ để tham khảo, không đúng với người nhiều cơ. Ăn uống và tập luyện là chính, sản phẩm chỉ hỗ trợ; không hứa số cân theo thời gian.',
  };
}
