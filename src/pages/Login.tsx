// Everything before you are signed in: signing in, making the first account, accepting an invite.

import { useEffect, useState, type ReactNode } from 'react';
import { acceptInvite, createFirstAccount, errorMessage, login, recoverFirstAccount } from '../actions';
import { BrandMark } from '../components/ui';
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
    <div className="center-screen line-screen">
      <LineMap />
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
          <BrandMark size={38} />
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
  const [recovering, setRecovering] = useState(false);
  return recovering ? <RecoverCard onBack={() => setRecovering(false)} /> : <SignIn onForgotten={() => setRecovering(true)} />;
}

function SignIn({ onForgotten }: { onForgotten: () => void }) {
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
      <p className="hint">
        Forgot it? Someone who manages accounts can send you a link to choose a new one. For the first account,{' '}
        <button type="button" className="link-btn" onClick={onForgotten}>
          use a setup code
        </button>
        .
      </p>
    </SignInCard>
  );
}

function RecoverCard({ onBack }: { onBack: () => void }) {
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  return (
    <SignInCard
      intro="Choose a new password for the first account."
      button="Save and sign in"
      ready={code !== '' && password.length >= MIN_PASSWORD}
      onSubmit={() => recoverFirstAccount(code, password)}
    >
      <label className="field">
        <span>New setup code</span>
        <input className="input" type="password" autoComplete="off" autoFocus value={code} onChange={(e) => setCode(e.target.value)} />
        <span className="hint">Set a new SETUP_CODE in Vercel, deploy again, and enter it here. Each code works once.</span>
      </label>
      <NewPassword label="New password" value={password} onChange={setPassword} />
      <button type="button" className="link-btn" onClick={onBack}>
        Back to signing in
      </button>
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
      <div className="center-screen line-screen">
        <LineMap />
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
