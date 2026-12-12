// Quản lý các phiên: khởi động lại phiên đã lưu, mở phiên chờ quét mã (tối đa một cùng lúc), gắn phiên mới quét vào tài khoản, đăng xuất.
import { randomBytes } from 'node:crypto';
import { listAccounts, openAuth, type AuthHandle } from './auth-store.js';
import { Conn, type ConnDeps } from './conn.js';

export interface ManagerConfig {
  sessionsDir: string;
  master: string;
  maxAccounts: number;
}

export type PairingStatus =
  | { status: 'starting' }
  | { status: 'qr'; qr: string }
  | { status: 'connected'; account: string; phone: string; name: string | null }
  | { status: 'expired' | 'failed' };

interface Pairing {
  id: string;
  conn: Conn;
  auth: AuthHandle;
  result?: { account: string; phone: string; name: string | null };
  createdAt: number;
}

export class Manager {
  private sessions = new Map<string, Conn>();
  private pairings = new Map<string, Pairing>();

  constructor(private readonly cfg: ManagerConfig, private readonly deps: Omit<ConnDeps, 'onPaired' | 'onRelink'>) {}

  /** Mở lại mọi phiên đã lưu. Phiên hỏng thì bỏ qua và ghi log (không chặn các phiên khác). */
  async restoreAll(): Promise<void> {
    for (const account of await listAccounts(this.cfg.sessionsDir)) {
      try {
        const auth = await openAuth(this.cfg.sessionsDir, this.cfg.master, account);
        this.attach(new Conn(this.connDeps(), auth, account));
      } catch {
        this.deps.log('restore_failed', { account });
      }
    }
  }

  private connDeps(): ConnDeps {
    return { ...this.deps, onPaired: (c, a, p, n) => this.onPaired(c, a, p, n), onRelink: (c) => this.onRelink(c) };
  }

  private attach(conn: Conn): void {
    this.sessions.set(conn.account!, conn);
    conn.start();
  }

  private onRelink(conn: Conn): void {
    // Phiên đã bị đăng xuất phía WhatsApp: khoá cũ vô dụng, xoá để lần khởi động sau không nối lại vô ích
    if (conn.account && this.sessions.get(conn.account) === conn) {
      void this.sessions.get(conn.account)!.logout().catch(() => undefined);
    }
  }

  private async onPaired(conn: Conn, account: string, phone: string, name: string | null): Promise<void> {
    const pairing = [...this.pairings.values()].find((p) => p.conn === conn);
    if (!pairing) throw new Error('pairing_lost');
    // Quét lại cùng số: thay phiên cũ (không đăng xuất, khoá cũ bị khoá mới thay)
    const old = this.sessions.get(account);
    if (old) {
      old.stop();
      this.sessions.delete(account);
    } else if (this.sessions.size >= this.cfg.maxAccounts) {
      throw new Error('too_many_accounts');
    }
    await pairing.auth.bind(account);
    this.sessions.set(account, conn);
    pairing.result = { account, phone, name };
    this.deps.emit({ status: { account, state: 'connected' } });
  }

  async startPairing(): Promise<{ id: string } | { error: 'busy' }> {
    this.sweepPairings();
    if ([...this.pairings.values()].some((p) => !p.result && p.conn.state !== 'closed')) return { error: 'busy' };
    const auth = await openAuth(this.cfg.sessionsDir, this.cfg.master, null);
    const conn = new Conn(this.connDeps(), auth, null);
    const id = randomBytes(12).toString('base64url');
    this.pairings.set(id, { id, conn, auth, createdAt: Date.now() });
    conn.start();
    return { id };
  }

  pairingStatus(id: string): PairingStatus | null {
    const p = this.pairings.get(id);
    if (!p) return null;
    if (p.result) return { status: 'connected', ...p.result };
    if (p.conn.state === 'qr' && p.conn.qr) return { status: 'qr', qr: p.conn.qr };
    if (p.conn.state === 'closed') return { status: 'expired' };
    if (p.conn.state === 'relink') return { status: 'failed' };
    return { status: 'starting' };
  }

  cancelPairing(id: string): boolean {
    const p = this.pairings.get(id);
    if (!p) return false;
    if (!p.result) p.conn.stop();
    this.pairings.delete(id);
    return true;
  }

  /** Dọn phiên chờ quét đã xong hoặc quá 15 phút */
  private sweepPairings(): void {
    for (const [id, p] of this.pairings) {
      if (Date.now() - p.createdAt > 15 * 60_000 || (p.result && Date.now() - p.createdAt > 60_000)) {
        if (!p.result) p.conn.stop();
        this.pairings.delete(id);
      }
    }
  }

  get(account: string): Conn | undefined {
    return this.sessions.get(account);
  }

  status(account: string): { state: Conn['state'] | 'none'; sinceMs: number | null } {
    const c = this.sessions.get(account);
    return c ? { state: c.state, sinceMs: c.sinceMs } : { state: 'none', sinceMs: null };
  }

  list(): string[] {
    return [...this.sessions.keys()];
  }

  async logout(account: string): Promise<boolean> {
    const c = this.sessions.get(account);
    if (!c) return false;
    this.sessions.delete(account);
    await c.logout();
    await this.deps.vault.dropAccount(account);
    return true;
  }

  /** Thoát êm: dừng kết nối, ghi nốt khoá */
  async shutdown(): Promise<void> {
    for (const p of this.pairings.values()) if (!p.result) p.conn.stop();
    for (const c of this.sessions.values()) {
      c.stop();
      await c.flushAuth().catch(() => undefined);
    }
  }
}
