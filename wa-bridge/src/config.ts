// Cấu hình từ biến môi trường (compose truyền vào, không đọc tệp .env).
export interface WaConfig {
  port: number;
  host: string;
  dataDir: string;
  master: string;
  botUrl: string;
  fileOrigins: string[];
  maxAccounts: number;
  /** Trần số tin kéo cho một lượt kéo tin cũ (mỗi lần hỏi điện thoại tối đa 50) */
  historyMax: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): WaConfig {
  const master = env.WA_MASTER_KEY ?? '';
  if (master.length < 16) throw new Error('Thiếu WA_MASTER_KEY (khoá gốc, dùng chung ENCRYPTION_KEY của botHub)');
  const botUrl = env.BOT_URL || 'http://bot-cs-server:3410';
  const origins = (env.FILE_ORIGINS ?? '').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);
  return {
    port: Number(env.PORT) || 3420,
    host: env.HOST || '0.0.0.0',
    dataDir: env.WA_DATA_DIR || '/data',
    master,
    botUrl,
    fileOrigins: origins,
    maxAccounts: Number(env.WA_MAX_ACCOUNTS) || 5,
    historyMax: Math.min(1000, Math.max(1, Number(env.WA_HISTORY_PULL_MAX) || 300)),
  };
}
