import { useState } from 'react';
import { Check } from 'lucide-react';
import { login } from '../actions';

export function LoginPage() {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <div className="center-screen">
      <form
        className="login-card"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!password || busy) return;
          setBusy(true);
          setError(null);
          const failure = await login(password);
          setBusy(false);
          if (failure) setError(failure);
        }}
      >
        <div className="brand big">
          <span className="brand-mark" aria-hidden="true">
            <Check size={18} strokeWidth={3.2} />
          </span>
          Daily
        </div>
        <p className="muted">Sign in to your tracker.</p>
        <label className="field">
          <span>Password</span>
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? 'login-error' : undefined}
          />
        </label>
        {error && (
          <p id="login-error" className="form-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn primary block" disabled={!password || busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}
