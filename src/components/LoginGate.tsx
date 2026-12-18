import React, { useEffect, useLayoutEffect, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowRight, CircleAlert, Eye, EyeOff, Grid2X2, Loader2, Moon, Sun } from 'lucide-react';
import { useStore } from '../store/useStore';
import { BRAND_NAME } from './StudioBrand';
import {
  AUTH_LS_KEY,
  AUTH_REQUIRED_EVENT,
  clearCanvasLastSessionId,
  fetchAuthStatus,
  isStoredAuthenticated,
} from '../lib/authSession';
import { useAuthStore } from '../stores/authStore';
import { PresenceHeartbeat } from './PresenceHeartbeat';

export { AUTH_LS_KEY as GATE_LS_KEY };

/**
 * 邮箱登录门禁；Session Cookie 由服务端 userAuth 签发。
 */
export function LoginGate({ children }: { children: React.ReactNode }) {
  const setUser = useAuthStore((s) => s.setUser);
  const setChecked = useAuthStore((s) => s.setChecked);
  const [authorized, setAuthorized] = useState(false);
  const [sessionUnlocked, setSessionUnlocked] = useState(() => isStoredAuthenticated());
  const [checking, setChecking] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = React.useRef(false);
  const [showPassword, setShowPassword] = useState(false);
  const theme = useStore((s) => s.uiTheme);
  const setTheme = useStore((s) => s.setUiThemePreference);

  useLayoutEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await fetchAuthStatus();
        if (cancelled) return;
        if (data.ok && data.user) {
          try {
            localStorage.setItem(AUTH_LS_KEY, '1');
          } catch {
            /* ignore */
          }
          setUser(data.user);
          setSessionUnlocked(true);
          setAuthorized(true);
        } else {
          try {
            localStorage.removeItem(AUTH_LS_KEY);
          } catch {
            /* ignore */
          }
          setUser(null);
          setSessionUnlocked(false);
          setAuthorized(false);
        }
      } catch {
        if (cancelled) return;
        if (isStoredAuthenticated()) {
          try {
            localStorage.removeItem(AUTH_LS_KEY);
          } catch {
            /* ignore */
          }
        }
        setUser(null);
        setSessionUnlocked(false);
        setAuthorized(false);
      } finally {
        if (!cancelled) {
          setChecking(false);
          setChecked(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [setUser, setChecked]);

  useEffect(() => {
    const onRequired = () => {
      try {
        localStorage.removeItem(AUTH_LS_KEY);
      } catch {
        /* ignore */
      }
      setUser(null);
      setAuthorized(false);
    };
    window.addEventListener(AUTH_REQUIRED_EVENT, onRequired);
    return () => window.removeEventListener(AUTH_REQUIRED_EVENT, onRequired);
  }, [setUser]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setError('请输入邮箱与密码');
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ email: trimmedEmail, password }),
      });
      let data: { error?: string; user?: import('../stores/authStore').AuthUser } = {};
      try {
        data = await res.json();
      } catch {
        data = {};
      }
      if (!res.ok) {
        throw new Error(typeof data?.error === 'string' ? data.error : '登录失败');
      }
      try {
        localStorage.setItem(AUTH_LS_KEY, '1');
      } catch {
        /* ignore */
      }
      if (data.user) setUser(data.user);
      setPassword('');
      setShowPassword(false);
      clearCanvasLastSessionId();
      setSessionUnlocked(true);
      setAuthorized(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  if (checking) {
    return (
      <div className="dg-login" role="status" aria-label="正在校验登录状态">
        <Loader2 className="dg-login-loader animate-spin" aria-hidden="true" />
      </div>
    );
  }

  const themeLabel = theme === 'dark' ? '切换到浅色模式' : '切换到深色模式';
  const gateOverlay = !authorized ? (
    <div className="dg-login" data-login-gate role="dialog" aria-modal="true" aria-labelledby="login-gate-title">
      <button type="button" className="dg-login-theme" title={themeLabel} aria-label={themeLabel}
        onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
        {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
      </button>
      <motion.section className="dg-login-card" initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22 }}>
        <h1 id="login-gate-title"><Grid2X2 aria-hidden="true" />{BRAND_NAME}</h1>
        <p>AI 无限画布创作工作台</p>
        <form onSubmit={handleSubmit} aria-busy={submitting} aria-describedby={error ? 'login-error' : undefined}>
          <div>
            <label htmlFor="login-email">邮箱</label>
            <input id="login-email" type="email" autoComplete="username" placeholder="请输入邮箱"
              value={email} onChange={(e) => { setEmail(e.target.value); setError(null); }} />
          </div>
          <div>
            <label htmlFor="login-password">密码</label>
            <div className="dg-login-password">
              <input id="login-password" type={showPassword ? 'text' : 'password'} autoComplete="current-password"
                placeholder="请输入密码" value={password} onChange={(e) => { setPassword(e.target.value); setError(null); }} />
              <button type="button" onClick={() => setShowPassword((visible) => !visible)}
                aria-controls="login-password" aria-label={showPassword ? '隐藏密码' : '显示密码'}>
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>
          {error && <div id="login-error" role="alert"><CircleAlert size={16} />{error}</div>}
          <button type="submit" className="dg-login-submit" disabled={submitting}>
            {submitting ? <><Loader2 size={17} className="animate-spin" />登录中…</> : <>登录<ArrowRight size={17} /></>}
          </button>
        </form>
      </motion.section>
    </div>
  ) : null;

  if (!sessionUnlocked) {
    return gateOverlay;
  }

  return (
    <>
      <PresenceHeartbeat />
      {children}
      {gateOverlay}
    </>
  );
}
