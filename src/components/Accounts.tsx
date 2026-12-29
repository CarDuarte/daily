// Accounts: who can sign in, which person they are, and who sees a project.

import { useState } from 'react';
import { Check, Copy, Ellipsis, KeyRound, Lock, Power, ShieldCheck, Trash2, UserPlus, Users } from 'lucide-react';
import { addPersonFor, confirmDialog, errorMessage, linkAccount, loadAccounts, makePrivate, toast } from '../actions';
import { formatDate, formatRelative, isoToKey } from '../lib/dates';
import { byOrder } from '../lib/logic';
import { personOf, likelyPerson } from '../lib/people';
import { NewPassword } from '../pages/Login';
import { hrefOf } from '../router';
import { accountsAtom, sessionAtom, useAtom, useDb, useMe } from '../state';
import { api } from '../sync/api';
import { pushEndpoint } from '../sync/push';
import type { Account, Project, User } from '../types';
import { Menu, Modal, Segmented, useAnchor } from './ui';

// ---------- who sees a project

const namesOf = (members: string[], accounts: Account[], me: string) =>
  members.filter((id) => id !== me).map((id) => accounts.find((a) => a.id === id)?.name ?? 'someone');

/** Who sees a project, in words, such as “You and Eva”; null when it is only you. */
export function useWhoSees(project: Project | undefined): string | null {
  const session = useAtom(sessionAtom);
  const accounts = useAtom(accountsAtom);
  const me = useMe();
  if (!session?.accounts) return null;
  if (!project?.members) return 'Everyone who can sign in';
  const others = namesOf(project.members, accounts, me.id);
  return others.length ? `You and ${others.join(', ')}` : null;
}

/** On projects that others can see. Those without it are only yours. */
export function SharedMark({ project }: { project: Project }) {
  const who = useWhoSees(project);
  const text = `${who} can see this`;
  return (
    who && (
      <span className="shared-mark" title={text}>
        <Users size={14} role="img" aria-label={text} />
      </span>
    )
  );
}

export function AccessField({ members, onChange }: { members: string[] | null; onChange: (members: string[] | null) => void }) {
  const me = useMe();
  const accounts = useAtom(accountsAtom).filter((a) => a.id !== me.id && (!a.disabled || members?.includes(a.id)));
  const toggle = (id: string) => {
    const next = members!.includes(id) ? members!.filter((m) => m !== id) : [...members!, id];
    onChange(next.sort());
  };
  return (
    <div className="field">
      <span>Who can see it</span>
      <Segmented
        value={members ? 'some' : 'all'}
        onChange={(v) => onChange(v === 'all' ? null : [me.id])}
        label="Who can see this project"
        options={[
          { value: 'some', label: 'Only me and people I choose', icon: <Lock size={13} aria-hidden="true" /> },
          { value: 'all', label: 'Everyone' },
        ]}
      />
      {!members && <p className="hint">Everyone who can sign in sees it, and so will anyone you invite later.</p>}
      {members &&
        (accounts.length ? (
          <div className="access-list" role="group" aria-label="People who can see it">
            {accounts.map((a) => (
              <label key={a.id} className="toggle">
                <input type="checkbox" checked={members.includes(a.id)} onChange={() => toggle(a.id)} />
                {a.name}
              </label>
            ))}
          </div>
        ) : (
          <p className="hint">Nobody else has an account yet, so for now it’s just you.</p>
        ))}
    </div>
  );
}

// ---------- settings: your account

export function AccountSection() {
  const me = useMe();
  const [name, setName] = useState(me.name);
  const [email, setEmail] = useState(me.login);
  const [password, setPassword] = useState('');
  const [changing, setChanging] = useState(false);
  const newEmail = email.trim().toLowerCase() !== me.login;
  const dirty = name.trim() !== me.name || newEmail;

  const save = async () => {
    try {
      const { user } = await api.updateSelf({ name, login: email, ...(newEmail && { current: password }) });
      sessionAtom.set({ ...sessionAtom.get()!, user });
      setEmail(user.login);
      setPassword('');
      void loadAccounts();
      toast('Saved.');
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };
  const signOutOthers = async () => {
    try {
      await api.signOutOthers(await pushEndpoint());
      toast('Signed out everywhere else.');
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  return (
    <section className="card settings-section" aria-labelledby="account-title">
      <h2 id="account-title">Your account</h2>
      <form
        className="field-row"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="field">
          <span>Name</span>
          <input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field grow">
          <span>Email, to sign in with</span>
          <input className="input" autoComplete="username" value={email} autoCapitalize="none" spellCheck={false} onChange={(e) => setEmail(e.target.value)} />
        </label>
        {newEmail && (
          <label className="field grow">
            <span>Current password, to change your email</span>
            <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
        )}
        <button type="submit" className="btn primary align-end" disabled={!dirty || !name.trim() || !email.trim() || (newEmail && !password)}>
          Save
        </button>
      </form>
      <div className="setting-row">
        <div>
          <strong>Password</strong>
          <p className="muted small">Changing it signs you out on your other devices.</p>
        </div>
        <button type="button" className="btn" onClick={() => setChanging(true)}>
          <KeyRound size={15} aria-hidden="true" /> Change password
        </button>
      </div>
      <div className="setting-row">
        <div>
          <strong>Other devices</strong>
          <p className="muted small">Lost a phone, or left yourself signed in somewhere?</p>
        </div>
        <button type="button" className="btn" onClick={() => void signOutOthers()}>
          Sign out everywhere else
        </button>
      </div>
      {changing && <PasswordDialog onClose={() => setChanging(false)} />}
    </section>
  );
}

function PasswordDialog({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    try {
      await api.changePassword(current, next, await pushEndpoint());
      onClose();
      toast('Password changed.');
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <Modal title="Change password" onClose={onClose} width={420}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="field">
          <span>Current password</span>
          <input className="input" type="password" autoComplete="current-password" autoFocus value={current} onChange={(e) => setCurrent(e.target.value)} />
        </label>
        <NewPassword label="New password" value={next} onChange={setNext} />
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn primary" disabled={!current || next.length < 12}>
          Change password
        </button>
      </form>
    </Modal>
  );
}

// ---------- settings: who can sign in

const linkFor = (token: string) => `${window.location.origin}/${hrefOf({ page: 'welcome', token })}`;

export function PeopleSection() {
  const accounts = useAtom(accountsAtom);
  const [inviting, setInviting] = useState(false);
  const [link, setLink] = useState<{ name: string; url: string } | null>(null);
  return (
    <section className="card settings-section" aria-labelledby="access-title">
      <div className="section-head">
        <h2 id="access-title">Who can sign in</h2>
        <button type="button" className="btn primary sm" onClick={() => setInviting(true)}>
          <UserPlus size={14} aria-hidden="true" /> Invite someone
        </button>
      </div>
      <p className="muted small">
        Each person has their own Inbox, and nobody sees a project of yours until you share it. Admins can also invite people, import data and restore backups.
      </p>
      <SharedProjects />
      <ul className="account-list">
        {accounts.map((a) => (
          <AccountRow key={a.id} account={a} onLink={(token) => setLink({ name: a.name, url: linkFor(token) })} />
        ))}
      </ul>
      {inviting && (
        <InviteDialog
          onClose={() => setInviting(false)}
          onInvited={(account, token) => {
            setInviting(false);
            setLink({ name: account.name, url: linkFor(token) });
          }}
        />
      )}
      {link && <LinkDialog {...link} onClose={() => setLink(null)} />}
    </section>
  );
}

const listed = (names: string[]) => (names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', '));

/** What someone you invite sees from the start. */
function SharedProjects() {
  const shared = useDb().projects.filter((p) => !p.members).sort(byOrder);
  const me = useMe();
  const others = useAtom(accountsAtom).some((a) => a.id !== me.id && !a.waiting);
  if (!shared.length) return null;
  const count = `${shared.length} project${shared.length === 1 ? '' : 's'}`;
  const hide = async () => {
    const ok = await confirmDialog({
      title: `Make ${count} private?`,
      message: 'Only you will see them. To share one again, choose Edit on it and change “Who can see it”.',
      confirmLabel: 'Make private',
    });
    if (ok) makePrivate(shared);
  };
  return (
    <div className="setting-row">
      <div className="min0">
        <strong>{count} shared with everyone</strong>
        <p className="muted small">Whoever you invite sees {listed(shared.map((p) => p.name))}.</p>
      </div>
      {/* Someone else may be working in them, so then it takes a look at each. */}
      {others ? (
        <a className="btn" href="#/projects">
          Show projects
        </a>
      ) : (
        <button type="button" className="btn" onClick={() => void hide()}>
          <Lock size={14} aria-hidden="true" /> Make private
        </button>
      )}
    </div>
  );
}

function AccountRow({ account, onLink }: { account: Account; onLink: (token: string) => void }) {
  const me = useMe();
  const menu = useAnchor();
  const change = async (request: () => Promise<unknown>, done?: string) => {
    try {
      await request();
      await loadAccounts();
      if (done) toast(done);
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };
  const remove = async () => {
    const ok = await confirmDialog({
      title: `Delete ${account.name}’s account?`,
      message: `This also deletes ${account.name}’s time log, routines, notes and private projects, for good. Shared projects and tasks stay.`,
      confirmLabel: 'Delete account',
      danger: true,
    });
    if (ok) await change(() => api.deleteAccount(account.id), 'Account deleted.');
  };
  const state = account.disabled
    ? 'Can’t sign in'
    : account.waiting
      ? account.linkExpires && account.linkExpires > new Date().toISOString()
        ? `Invited. The link works until ${formatDate(isoToKey(account.linkExpires))}`
        : 'Invited, but the link has expired'
      : account.seenAt
        ? `Last here ${formatRelative(isoToKey(account.seenAt)).toLowerCase()}`
        : '';
  return (
    <li className={`account${account.disabled ? ' off' : ''}`}>
      <div className="grow min0">
        <strong className="truncate">{account.name}</strong> {account.role === 'admin' && <span className="count">Admin</span>}
        <p className="muted small truncate">
          {account.login}
          {state && ` · ${state}`}
        </p>
      </div>
      <PersonOf account={account} />
      {account.id === me.id || account.id === 'owner' ? (
        <span className="icon-btn sm" aria-hidden="true" />
      ) : (
        <>
          <button type="button" className="icon-btn sm" onClick={menu.toggle} aria-label={`Actions for ${account.name}`}>
            <Ellipsis size={16} />
          </button>
          <Menu
            anchor={menu.anchor}
            onClose={menu.close}
            items={[
              {
                label: account.waiting ? 'New invite link' : 'Link to choose a new password',
                icon: <KeyRound size={15} />,
                disabled: account.disabled,
                onSelect: () => void change(async () => onLink((await api.newLink(account.id)).token)),
              },
              {
                label: account.role === 'admin' ? 'Make a member' : 'Make an admin',
                icon: <ShieldCheck size={15} />,
                onSelect: () => void change(() => api.updateAccount(account.id, { role: account.role === 'admin' ? 'member' : 'admin' })),
              },
              {
                label: account.disabled ? 'Allow signing in again' : 'Stop from signing in',
                icon: <Power size={15} />,
                onSelect: () => void change(() => api.updateAccount(account.id, { disabled: !account.disabled })),
              },
              ...(account.disabled ? (['separator', { label: 'Delete account…', icon: <Trash2 size={15} />, danger: true, onSelect: () => void remove() }] as const) : []),
            ]}
          />
        </>
      )}
    </li>
  );
}

/** Which person in the owner list an account is, so tasks can be given to them. */
function PersonOf({ account }: { account: Account }) {
  const { settings } = useDb();
  const person = personOf(settings, account.id);
  return (
    <select
      className="select sm"
      value={person?.id ?? ''}
      aria-label={`${account.name} is this task owner`}
      title="The name tasks are assigned to"
      onChange={(e) => (e.target.value === '+' ? addPersonFor(account) : linkAccount(account.id, e.target.value || null))}
    >
      <option value="">Not a task owner</option>
      {settings.people
        .filter((p) => !p.account || p.account === account.id)
        .map((p) => (
          <option key={p.id} value={p.id}>
            Owner: {p.name}
          </option>
        ))}
      {!person && <option value="+">Add {account.name} as an owner</option>}
    </select>
  );
}

function InviteDialog({ onClose, onInvited }: { onClose: () => void; onInvited: (account: Account, token: string) => void }) {
  const { settings, projects } = useDb();
  const shared = projects.filter((p) => !p.members).length;
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<User['role']>('member');
  const [error, setError] = useState<string | null>(null);
  const known = settings.people.filter((p) => !p.account);

  const invite = async () => {
    try {
      const { account, token } = await api.invite({ name, login: email, role });
      await loadAccounts();
      const person = likelyPerson(settings.people, account.name);
      if (person) linkAccount(account.id, person.id);
      else addPersonFor(account);
      onInvited(account, token);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <Modal title="Invite someone" onClose={onClose} width={460}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void invite();
        }}
      >
        <label className="field">
          <span>Name</span>
          <input className="input" autoFocus list="known-people" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
          <datalist id="known-people">
            {known.map((p) => (
              <option key={p.id} value={p.name} />
            ))}
          </datalist>
          {known.length > 0 && <span className="hint">For someone who already owns tasks, use the same name.</span>}
        </label>
        <label className="field">
          <span>Email, to sign in with</span>
          <input className="input" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <Segmented
          value={role}
          onChange={setRole}
          label="Role"
          options={[
            { value: 'member', label: 'Member' },
            { value: 'admin', label: 'Admin' },
          ]}
        />
        <p className="hint">
          They get an Inbox of their own
          {shared ? ` and see the ${shared === 1 ? 'project that is' : `${shared} projects that are`} shared with everyone` : ''}. To let them see another project, choose Edit on it and tick their name
          under “Who can see it”.
        </p>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn primary" disabled={!name.trim() || !email.trim()}>
          Create invite link
        </button>
      </form>
    </Modal>
  );
}

function LinkDialog({ name, url, onClose }: { name: string; url: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <Modal title={`A link for ${name}`} onClose={onClose} width={520}>
      <div className="form">
        <p>
          Send this to {name} yourself, for example by email or chat. It lets them choose a password, works once, and expires after 7 days.
        </p>
        <div className="add-row">
          <input className="input" readOnly value={url} aria-label="Invite link" onFocus={(e) => e.currentTarget.select()} />
          <button
            type="button"
            className="btn primary"
            onClick={async () => {
              await navigator.clipboard.writeText(url);
              setCopied(true);
            }}
          >
            {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />} {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        <p className="hint">Anyone with the link can use it, so send it to them only.</p>
      </div>
    </Modal>
  );
}

/** Asks who you are among the task owners, as long as Daily doesn't know. */
export function WhoAreYou() {
  const { settings } = useDb();
  const me = useMe();
  const accounts = useAtom(sessionAtom)?.accounts;
  if (!accounts || personOf(settings, me.id)) return null;
  const free = settings.people.filter((p) => !p.account);
  return (
    <section className="card who-are-you" aria-label="Who are you?">
      <div>
        <h2>{free.length ? 'Which of these people are you?' : 'Do you want tasks of your own?'}</h2>
        <p className="card-sub">Then Daily knows which tasks are yours, and can notify you about them.</p>
      </div>
      <div className="row-gap">
        {free.map((p) => (
          <button key={p.id} type="button" className="btn" onClick={() => linkAccount(me.id, p.id)}>
            {p.name}
          </button>
        ))}
        <button type="button" className={`btn${free.length ? ' ghost' : ' primary'}`} onClick={() => addPersonFor(me)}>
          {free.length ? 'None of them' : `Add me as ${me.name}`}
        </button>
      </div>
    </section>
  );
}
