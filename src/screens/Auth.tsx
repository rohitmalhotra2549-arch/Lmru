import { useState } from 'react';
import { Info } from 'lucide-react';
import { useApp } from '../store/AppContext';
import { LogoMark } from '../components/chrome';
import { Button, DemoNotice } from '../components/ui';

type Mode = 'signin' | 'signup';

export default function Auth() {
  const { signIn, signUp, toast } = useApp();
  const [mode, setMode] = useState<Mode>('signin');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === 'signin') {
        await signIn(email, password);
        toast('Signed in locally (demo).', 'info');
      } else {
        await signUp(name, email, password);
        toast('Local demo account created.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="screen">
      <div className="auth-wrap">
        <div className="auth-logo">
          <LogoMark size={64} />
          <div>
            <h1 style={{ fontSize: 24, fontWeight: 800, letterSpacing: '-0.02em' }}>
              {mode === 'signin' ? 'Welcome back' : 'Create your account'}
            </h1>
            <p className="subtle" style={{ marginTop: 6 }}>
              {mode === 'signin'
                ? 'Sign in to continue to your memories.'
                : 'Start capturing what matters.'}
            </p>
          </div>
        </div>

        <DemoNotice>
          <strong>Local demo mode.</strong> No account is created on a server and nothing leaves this
          device. Any email and password will work. Real sign-in with Supabase arrives in a later phase.
        </DemoNotice>

        <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {mode === 'signup' && (
            <div className="field">
              <label htmlFor="name">Name</label>
              <input
                id="name"
                className="input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Your name"
                autoComplete="name"
              />
            </div>
          )}
          <div className="field">
            <label htmlFor="email">Email</label>
            <input
              id="email"
              className="input"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              autoComplete="email"
              required
            />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              className="input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
              required
            />
          </div>
          {error && <div className="form-error">{error}</div>}
          <Button type="submit" disabled={busy}>
            {busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : 'Create account'}
          </Button>
        </form>

        <p className="auth-switch">
          {mode === 'signin' ? (
            <>
              New here?{' '}
              <button onClick={() => { setMode('signup'); setError(null); }}>Create an account</button>
            </>
          ) : (
            <>
              Already have an account?{' '}
              <button onClick={() => { setMode('signin'); setError(null); }}>Sign in</button>
            </>
          )}
        </p>

        <p style={{ display: 'flex', gap: 6, alignItems: 'center', justifyContent: 'center', fontSize: 12, color: 'var(--text-faint)' }}>
          <Info size={13} /> Google sign-in is not connected in this build.
        </p>
      </div>
    </div>
  );
}
