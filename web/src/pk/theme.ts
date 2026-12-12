// Số đo giao diện kiểu Pancake, đo trên trang thật 02/12/2026 (xem dev/plans/261202-2223-bot-cs-lam-lai-theo-pancake/quan-sat-truc-tiep.md).
// Mọi màn trong web/src/pk dùng chung các hằng này, không tự đặt màu hay kích thước khác.
import type { ThemeConfig } from 'antd';

export const PK = {
  font: 'Roboto, Helvetica, Arial, sans-serif',
  gradientH: 'linear-gradient(90deg, #0b9c69 0%, #007282 100%)',
  gradientV: 'linear-gradient(#0b9c69 0%, #007282 100%)',
  topbarH: 56,
  navActiveBg: 'rgba(29, 41, 57, 0.45)',
  railW: 52,
  railActiveBg: 'rgba(29, 41, 57, 0.65)',
  listW: 399,
  listBg: '#dde1e7',
  rowH: 86,
  rowSelectedBg: '#d2ebff',
  searchBg: '#eaecf0',
  nameColor: '#344054',
  timeColor: '#4a646c',
  chatHeadH: 74,
  chatBg: '#e5ded8',
  border: '#dddddd',
  pageBg: '#eef0f6',
  primary: '#1677ff',
  text: 'rgba(0, 0, 0, 0.88)',
  textMuted: '#4a4a4a',
  danger: '#ff4d4f',
} as const;

/**
 * Token antd cho Bảng điều khiển, Bài viết, Thống kê, Cài đặt (đo trên Pancake 02/12, do-pancake/*.md):
 * nút chính và công tắc #105ce2, nút phụ nền #eaecf0, viền ô #d0d5dd, bảng đầu trắng viền #dde1e7, tab chọn #1677ff.
 * Bọc bằng ConfigProvider ở gốc từng màn; không đổi pkTheme của khung chung.
 */
export const pkPageTheme: ThemeConfig = {
  token: { colorPrimary: '#105ce2', colorText: '#1d2939', colorBorder: '#d0d5dd', borderRadius: 6 },
  components: {
    Button: { borderRadius: 8, defaultBg: '#eaecf0', defaultBorderColor: '#eaecf0', defaultColor: '#344054', defaultHoverBg: '#dde1e7', defaultHoverBorderColor: '#dde1e7', defaultHoverColor: '#1d2939', fontWeight: 500, primaryShadow: '0 2px 0 rgba(0, 0, 0, 0.04)', defaultShadow: 'none' },
    Switch: { colorTextQuaternary: '#d0d5dd', colorTextTertiary: '#bcc3ce', handleSize: 18, trackHeight: 22, trackMinWidth: 40 },
    Tabs: { itemSelectedColor: '#1677ff', inkBarColor: '#1677ff', itemHoverColor: '#1677ff', itemActiveColor: '#1677ff', itemColor: 'rgba(0, 0, 0, 0.88)', horizontalItemGutter: 32 },
    Select: { borderRadius: 8, colorText: '#1d2939' },
    Table: { headerBg: '#fff', headerColor: '#344054', borderColor: '#dde1e7', headerSplitColor: 'transparent', rowHoverBg: '#eaecf0' },
    Checkbox: { borderRadiusSM: 4 },
    Modal: { borderRadiusLG: 16, titleFontSize: 16 },
    Segmented: { itemSelectedBg: '#105ce2', itemSelectedColor: '#fff' },
  },
};

export const pkTheme: ThemeConfig = {
  token: {
    fontFamily: PK.font,
    colorPrimary: PK.primary,
    borderRadius: 6,
    fontSize: 14,
  },
};
