import { useState } from 'react';
import { login } from '../actions';
import { BrandMark } from '../components/ui';

export function LoginPage() {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <div className="center-screen line-screen">
      <LineMap />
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
          <BrandMark size={38} />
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

/** Decoration: transit lines that meet behind the sign-in card. */
function LineMap() {
  return (
    <svg className="line-map" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <g fill="none" strokeWidth="8" strokeLinecap="round" strokeLinejoin="round">
        <path stroke="#1ca3a2" d="M-20 650H230L430 450H1010L1240 220H1460" />
        <path stroke="#f6c545" d="M-20 262H222L434 474H1000L1210 684H1460" />
        <path stroke="#e17532" d="M560 -20V60L640 140V760L560 840V920" />
        <path stroke="#679fde" d="M900 -20V80L820 160V740L900 820V920" />
      </g>
      <g fill="#06303b" stroke="#ffffff" strokeWidth="5">
        <circle cx="120" cy="650" r="10" />
        <circle cx="330" cy="550" r="10" />
        <circle cx="1125" cy="335" r="10" />
        <circle cx="1340" cy="220" r="10" />
        <circle cx="90" cy="262" r="10" />
        <circle cx="1105" cy="579" r="10" />
        <circle cx="1320" cy="684" r="10" />
        <circle cx="640" cy="180" r="10" />
        <circle cx="820" cy="180" r="10" />
        <circle cx="640" cy="730" r="10" />
        <circle cx="820" cy="730" r="10" />
      </g>
    </svg>
  );
}
