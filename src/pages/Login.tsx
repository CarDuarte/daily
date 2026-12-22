// Everything before you are signed in: signing in, making the first account, accepting an invite.

import { useEffect, useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { acceptInvite, createFirstAccount, errorMessage, login } from '../actions';
import { api } from '../sync/api';

const MIN_PASSWORD = 12;

function SignInCard({
  intro,
  button,
  ready,
  onSubmit,
  children,
}: {
  intro: ReactNode;
  button: string;
  ready: boolean;
  onSubmit: () => Promise<string | null>;
  children: ReactNode;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="center-screen">
      <form
        className="login-card"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!ready || busy) return;
          setBusy(true);
          setError(null);
          const failure = await onSubmit();
          // After a success this card is gone.
          if (failure) {
            setBusy(false);
            setError(failure);
          }
        }}
      >
        <div className="brand big">
          <span className="brand-mark" aria-hidden="true">
            <Check size={18} strokeWidth={3.2} />
          </span>
          Daily
        </div>
        <p className="muted">{intro}</p>
        {children}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn primary block" disabled={!ready || busy}>
          {busy ? 'One moment…' : button}
        </button>
      </form>
    </div>
  );
}

export function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  return (
    <SignInCard intro="Sign in to your projects." button="Sign in" ready={email.trim() !== '' && password !== ''} onSubmit={() => login(email, password)}>
      <label className="field">
        <span>Email</span>
        <input className="input" autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <label className="field">
        <span>Password</span>
        <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <p className="hint">Forgot it? Someone who manages accounts can send you a link to choose a new one.</p>
    </SignInCard>
  );
}

export function SetupPage({ codeNeeded }: { codeNeeded: boolean }) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const ready = name.trim() !== '' && email.trim() !== '' && password.length >= MIN_PASSWORD && (code !== '' || !codeNeeded);
  return (
    <SignInCard
      intro="Welcome! Create the first account. You can invite others afterwards, in Settings."
      button="Create account"
      ready={ready}
      onSubmit={() => createFirstAccount({ code, name, login: email, password })}
    >
      {codeNeeded && (
        <label className="field">
          <span>Setup code</span>
          <input className="input" type="password" autoComplete="off" autoFocus value={code} onChange={(e) => setCode(e.target.value)} />
          <span className="hint">The SETUP_CODE you set in Vercel.</span>
        </label>
      )}
      <label className="field">
        <span>Your name</span>
        <input className="input" autoComplete="name" autoFocus={!codeNeeded} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="field">
        <span>Email</span>
        <input className="input" autoComplete="username" autoCapitalize="none" spellCheck={false} value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <NewPassword value={password} onChange={setPassword} />
    </SignInCard>
  );
}

export function WelcomePage({ token }: { token: string }) {
  const [invited, setInvited] = useState<{ name: string; login: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [password, setPassword] = useState('');

  useEffect(() => {
    api.checkInvite(token).then(setInvited, (err) => setProblem(errorMessage(err)));
  }, [token]);

  if (problem) {
    return (
      <div className="center-screen">
        <div className="notice-card" role="alert">
          <h1>This link doesn’t work</h1>
          <p>{problem}</p>
          <a className="btn" href="#/">
            Go to Daily
          </a>
        </div>
      </div>
    );
  }
  if (!invited) return null;
  return (
    <SignInCard
      intro={`Hi ${invited.name}! Choose a password to start using Daily.`}
      button="Save and sign in"
      ready={password.length >= MIN_PASSWORD}
      onSubmit={() => acceptInvite(token, password)}
    >
      <label className="field">
        <span>Email</span>
        <input className="input" autoComplete="username" readOnly value={invited.login} />
      </label>
      <NewPassword value={password} onChange={setPassword} autoFocus />
    </SignInCard>
  );
}

export function NewPassword({
  value,
  onChange,
  label = 'Password',
  autoFocus = false,
}: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  autoFocus?: boolean;
}) {
  const missing = MIN_PASSWORD - value.length;
  return (
    <label className="field">
      <span>{label}</span>
      <input className="input" type="password" autoComplete="new-password" autoFocus={autoFocus} value={value} onChange={(e) => onChange(e.target.value)} />
      <span className="hint">{value && missing > 0 ? `${missing} more character${missing === 1 ? '' : 's'}.` : `At least ${MIN_PASSWORD} characters. A short sentence works well.`}</span>
    </label>
  );
}
