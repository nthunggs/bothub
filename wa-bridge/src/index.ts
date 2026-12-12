// Cầu nối WhatsApp thiết bị liên kết cho botHub. Chạy trong container riêng để cài botHub không làm rớt phiên.
import { loadConfig } from './config.js';
import { BotClient } from './bot-client.js';
import { createServer } from './http.js';
import { Manager } from './manager.js';
import { AvatarLookup } from './avatar.js';
import { MediaVault } from './media-cache.js';
import { bridgeSecret } from './security.js';
import { SyncList } from './sync-list.js';

const cfg = loadConfig();
const log = (event: string, data: Record<string, unknown> = {}): void => {
  // Chỉ sự kiện vận hành; không có nội dung tin, số điện thoại hay khoá
  const safe = { ...data };
  if (typeof safe.account === 'string') safe.account = `${safe.account.slice(0, 5)}…${safe.account.slice(-2)}`;
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...safe }));
};
const secret = bridgeSecret(cfg.master);
const vault = new MediaVault({ refsDir: `${cfg.dataDir}/media-refs`, viewDir: `${cfg.dataDir}/media-view`, legacyDir: `${cfg.dataDir}/media`, master: cfg.master });
const avatars = new AvatarLookup({ file: `${cfg.dataDir}/avatar-lookups.json` });
await avatars.load();
const syncList = new SyncList(`${cfg.dataDir}/sync-lists`, cfg.master, (e) => log(e));
await syncList.loadAll();
const bot = new BotClient({ botUrl: cfg.botUrl, secret, log });
const manager = new Manager(
  { sessionsDir: `${cfg.dataDir}/sessions`, master: cfg.master, maxAccounts: cfg.maxAccounts },
  { vault, avatars, botUrl: cfg.botUrl, emit: (p) => void bot.send(p), log, syncList, historyMax: cfg.historyMax },
);

const server = createServer({ cfg, secret, manager, vault, syncList, log });
server.listen(cfg.port, cfg.host, () => log('listening', { port: cfg.port }));
await manager.restoreAll();
// Ảnh đệm chỉ sống vài giờ nên quét mỗi 30 phút
const sweep = (): void => void vault.sweep().catch(() => undefined);
sweep();
setInterval(sweep, 30 * 60_000).unref();

const stop = (): void => {
  void avatars.save().catch(() => undefined);
  void manager.shutdown().finally(() => process.exit(0));
  setTimeout(() => process.exit(0), 8000).unref();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
process.on('unhandledRejection', () => log('unhandled_rejection'));
