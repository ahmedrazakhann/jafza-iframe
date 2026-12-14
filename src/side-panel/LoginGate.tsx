// Wraps the panel: it shows the login form until the backend session is valid, then the panel.
import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { t, useLanguage } from '@src/ui/i18n';
import { Button, Field, Input, Notice } from '@src/ui/components';
import { LogoMark, SpinnerIcon } from '@src/ui/icons';
import { login, logout, restoreSession } from './auth';
import type { User } from './auth';

const ERROR_TEXT = {
  'bad-credentials': 'auth.badCredentials',
  mfa: 'auth.mfa',
  failed: 'auth.failed',
} as const;

function LoginForm({ onSignedIn }: { onSignedIn: (user: User) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<keyof typeof ERROR_TEXT | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const result = await login(email.trim(), password);
    setBusy(false);
    setPassword('');
    if (result.status === 'ok') onSignedIn(result.user);
    else setError(result.status);
  };

  return (
    <form onSubmit={event => void submit(event)} className="flex flex-col gap-3 p-4">
      <div className="flex items-center gap-2">
        <LogoMark size={24} />
        <div>
          <h1 className="text-sm font-semibold text-nb-fg">{t('auth.title')}</h1>
          <p className="text-xs text-nb-muted">{t('auth.hint')}</p>
        </div>
      </div>
      {error ? <Notice tone="error">{t(ERROR_TEXT[error])}</Notice> : null}
      <Field label={t('auth.email')}>
        <Input type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} />
      </Field>
      <Field label={t('auth.password')}>
        <Input
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={e => setPassword(e.target.value)}
        />
      </Field>
      <Button type="submit" variant="primary" disabled={busy || !email.trim() || !password}>
        {busy ? t('auth.signingIn') : t('auth.signIn')}
      </Button>
    </form>
  );
}

/** Renders `children` once signed in; `onSignOut` ends the session and returns to the form. */
export function LoginGate({ children }: { children: (user: User, onSignOut: () => void) => ReactNode }) {
  useLanguage();
  const [user, setUser] = useState<User | null>(null);
  // False until the stored token has been checked.
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    void restoreSession().then(restored => {
      setUser(restored);
      setChecked(true);
    });
  }, []);

  const signOut = () => void logout().then(() => setUser(null));

  if (!checked) {
    return (
      <p className="flex items-center gap-2 p-4 text-xs text-nb-muted">
        <SpinnerIcon size={14} className="animate-spin" />
        {t('forms.loading')}
      </p>
    );
  }
  return user ? <>{children(user, signOut)}</> : <LoginForm onSignedIn={setUser} />;
}
