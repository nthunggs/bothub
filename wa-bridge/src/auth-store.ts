// Kho khoá phiên WhatsApp (creds + khoá Signal) cho Baileys: một tệp mã hoá cho mỗi tài khoản (/data/sessions/<tài khoản>.enc, quyền 600).
// Phiên chưa gắn tài khoản (đang chờ quét mã) chỉ nằm trong bộ nhớ, quét xong mới ghi ra đĩa. Nội dung không bao giờ ghi ra log.
// Ghi gộp (debounce) và ghi nguyên tử (tệp tạm + đổi tên) nên cúp điện giữa chừng không để lại tệp cụt.
import { chmod, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BufferJSON, initAuthCreds, proto } from 'baileys';
import type { AuthenticationCreds, AuthenticationState, SignalDataSet, SignalDataTypeMap } from 'baileys';
import { decrypt, encrypt } from './security.js';

type KeyMap = Record<string, Record<string, unknown>>;
interface Persisted { creds: AuthenticationCreds; keys: KeyMap }

export const ACCOUNT_RE = /^wa_\d{5,20}$/;
const SAVE_DELAY_MS = 1500;

export interface AuthHandle {
  state: AuthenticationState;
  /** Gọi khi Baileys báo creds.update */
  saveCreds: () => void;
  /** Gắn phiên mới (vừa quét xong) vào một tài khoản và ghi ra đĩa */
  bind: (account: string) => Promise<void>;
  /** Ghi ngay mọi thay đổi còn chờ (trước khi thoát) */
  flush: () => Promise<void>;
  /** Xoá tệp phiên (đăng xuất) */
  destroy: () => Promise<void>;
}

export const sessionPath = (dir: string, account: string): string => {
  if (!ACCOUNT_RE.test(account)) throw new Error('Tên tài khoản không hợp lệ');
  return join(dir, `${account}.enc`);
};

export async function listAccounts(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((f) => f.endsWith('.enc') && ACCOUNT_RE.test(f.slice(0, -4))).map((f) => f.slice(0, -4));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
}

export async function openAuth(dir: string, master: string, account: string | null): Promise<AuthHandle> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  let current = account;
  let data: Persisted = { creds: initAuthCreds(), keys: {} };
  if (account) {
    const raw = await readFile(sessionPath(dir, account), 'utf8');
    data = JSON.parse(decrypt(master, raw), BufferJSON.reviver) as Persisted;
    if (!data.creds || typeof data.keys !== 'object') throw new Error('Tệp phiên hỏng');
  }
  let timer: NodeJS.Timeout | null = null;
  let chain: Promise<void> = Promise.resolve();

  const write = (): Promise<void> => {
    if (!current) return Promise.resolve();
    const file = sessionPath(dir, current);
    // Chụp nội dung ngay lúc gọi; việc ghi xếp hàng nên lần sau không đè lên lần trước
    const blob = encrypt(master, JSON.stringify(data, BufferJSON.replacer));
    chain = chain.then(async () => {
      const tmp = `${file}.tmp`;
      await writeFile(tmp, blob, { mode: 0o600 });
      await chmod(tmp, 0o600);
      await rename(tmp, file);
    });
    return chain;
  };
  const schedule = (): void => {
    if (!current || timer) return;
    timer = setTimeout(() => {
      timer = null;
      write().catch(() => undefined);
    }, SAVE_DELAY_MS);
    timer.unref();
  };

  const state: AuthenticationState = {
    creds: data.creds,
    keys: {
      get: (type, ids) => {
        const out: { [id: string]: SignalDataTypeMap[typeof type] } = {};
        const bucket = data.keys[type] ?? {};
        for (const id of ids) {
          let v = bucket[id];
          if (v === undefined) continue;
          if (type === 'app-state-sync-key') v = proto.Message.AppStateSyncKeyData.fromObject(v as object);
          out[id] = v as SignalDataTypeMap[typeof type];
        }
        return out;
      },
      set: (set: SignalDataSet) => {
        for (const type of Object.keys(set)) {
          const entries = set[type as keyof SignalDataSet] ?? {};
          const bucket = (data.keys[type] ??= {});
          for (const [id, value] of Object.entries(entries)) {
            if (value === null || value === undefined) delete bucket[id];
            else bucket[id] = value;
          }
        }
        schedule();
      },
      clear: () => {
        data.keys = {};
        schedule();
      },
      listIds: async function* (type) {
        for (const id of Object.keys(data.keys[type] ?? {})) yield id;
      },
    },
  };

  return {
    state,
    saveCreds: () => schedule(),
    bind: async (acc) => {
      current = acc;
      await write();
    },
    flush: async () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      await write();
    },
    destroy: async () => {
      if (timer) clearTimeout(timer);
      timer = null;
      const acc = current;
      current = null;
      await chain.catch(() => undefined);
      if (acc) await unlink(sessionPath(dir, acc)).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e; });
    },
  };
}
