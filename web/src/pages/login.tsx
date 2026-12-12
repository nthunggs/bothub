import { useEffect, useState, type FormEvent } from 'react';
import { api, errMsg } from '../api';
import { Field } from '../components/ui';
import type { User } from '../types';

interface Options {
  hub: string | null;
  /** Có nút "Đăng nhập bằng Lark" (bản thật có app Lark) */
  lark?: boolean;
  demo: boolean;
  password: boolean;
}

const LARK_ERRORS: Record<string, string> = {
  'phien-het-han': 'Phiên đăng nhập Lark đã hết hạn, bấm đăng nhập lại.',
  'lark-loi': 'Lark chưa xác nhận được tài khoản, thử lại sau ít phút.',
  'tai-khoan-bi-khoa': 'Tài khoản này đang bị khoá ở bot, nhờ Quản trị mở lại.',
};

/** Tên máy của hub lấy từ địa chỉ xin vé, để dòng chú thích không ghi cứng tên miền nào */
function hubHostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'hub';
  }
}

export function LoginPage({ onLoggedIn }: { onLoggedIn: (u: User) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [opts, setOpts] = useState<Options | null>(null);
  const [rescue, setRescue] = useState(false);
  // Lỗi trả về từ đăng nhập Lark (?error=…)
  const larkError = new URLSearchParams(window.location.search).get('error');
  useEffect(() => {
    api<Options>('/auth/options')
      .then(setOpts)
      .catch(() => setOpts({ hub: null, demo: false, password: true }));
  }, []);

  // Bản demo luôn hiện form mật khẩu; bản thật chỉ hiện khi bấm "Tài khoản cứu hộ"
  const showForm = opts !== null && opts.password && (opts.demo || rescue || !opts.hub);

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ user: User }>('/auth/login', { method: 'POST', body: { username, password } });
      onLoggedIn(r.user);
    } catch (err) {
      setError(errMsg(err));
      setPassword('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <form className="card login-card" onSubmit={(e) => void submit(e)}>
        <div className="brand">
          <img src={`${import.meta.env.BASE_URL}logo.png`} alt="" width={36} height={36} />
          botHub
        </div>
        <h1>Đăng nhập</h1>
        <p className="muted">Hộp thư khách và bot trả lời khách của công ty.</p>
        {opts?.demo && (
          <p className="notice">Bản demo: toàn bộ khách, đơn và tin nhắn là dữ liệu giả; gửi tin chỉ mô phỏng. Demo with sample data only.</p>
        )}
        {larkError && <p className="notice">{LARK_ERRORS[larkError] ?? 'Đăng nhập không thành công, thử lại.'}</p>}
        {opts?.lark && (
          <>
            <a className="btn btn-primary btn-block" href="/api/auth/lark/start">
              Đăng nhập bằng Lark
            </a>
            <p className="muted">Lần đầu đăng nhập, Quản trị cần phân quyền rồi bạn mới thấy được gian và hội thoại.</p>
          </>
        )}
        {opts?.hub && (
          <>
            <a className={`btn btn-block${opts.lark ? '' : ' btn-primary'}`} href={opts.hub}>
              Đăng nhập qua Hub
            </a>
            <p className="muted">Dùng tài khoản của công ty ở {hubHostOf(opts.hub)}, không cần mật khẩu riêng.</p>
          </>
        )}
        {opts?.hub && opts.password && !opts.demo && (
          <button type="button" className="text-link" aria-expanded={rescue} onClick={() => setRescue(!rescue)}>
            Tài khoản cứu hộ
          </button>
        )}
        {showForm && (
          <>
            {opts?.hub && (
              <div className="divider">
                <span>chỉ dùng khi hub không vào được</span>
              </div>
            )}
            <Field label="Tên đăng nhập">
              <input className="input" value={username} autoComplete="username" onChange={(e) => setUsername(e.target.value)} required />
            </Field>
            <Field label="Mật khẩu">
              <input className="input" type="password" value={password} autoComplete="current-password" onChange={(e) => setPassword(e.target.value)} required />
            </Field>
            <button type="submit" className="btn btn-block" disabled={busy || !username || !password}>
              {busy ? 'Đang vào…' : 'Đăng nhập bằng mật khẩu'}
            </button>
          </>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </div>
  );
}
