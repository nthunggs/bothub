// npm run lark:alert-test: gửi một tin thử qua đúng đường cảnh báo đang cài ở Cài đặt bot → Cảnh báo Lark (chạy trong container của worker hoặc server).
import { closeDb } from '../db/index.js';
import { sendLarkAlert } from '../lib/lark-alert.js';
import { loadLarkAlertState } from '../lib/lark-alert-settings.js';

const gioVn = new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
const st = await loadLarkAlertState();
const ok = await sendLarkAlert(st.config, process.argv[2] || `botHub: tin thử cảnh báo, gửi lúc ${gioVn}`);
await closeDb();
console.log(ok ? 'ok' : 'loi');
process.exitCode = ok ? 0 : 1;
