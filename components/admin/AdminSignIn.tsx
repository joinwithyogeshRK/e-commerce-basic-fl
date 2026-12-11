'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

/**
 * Sign-in form for the admin area.
 *
 * This posts to the real authentication endpoint. The previous implementation
 * compared a credential pair that was bundled into the client, which meant the
 * password shipped to every visitor and the gate could be bypassed by setting
 * a localStorage key. The server now decides.
 */
export default function AdminSignIn({ reason }: { reason?: 'forbidden' }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(
    reason === 'forbidden' ? 'This account does not have administrator access.' : null
  );
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const payload = await res.json();
      if (!res.ok) {
        setError(payload?.error?.message ?? 'Sign in failed.');
        return;
      }
      router.refresh();
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-[80vh] items-center justify-center px-4 py-16">
      <form onSubmit={submit} className="card w-full max-w-[400px] p-8">
        <p className="eyebrow">Staff only</p>
        <h1 className="mt-2 font-display text-[26px] font-semibold">Admin sign in</h1>
        <p className="mt-2 text-[13px] text-ink-muted">
          Authenticated server-side against the platform database.
        </p>

        <div className="mt-7 space-y-4">
          <div>
            <label className="label" htmlFor="admin-email">Email</label>
            <input
              id="admin-email"
              type="email"
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="field"
              required
            />
          </div>
          <div>
            <label className="label" htmlFor="admin-password">Password</label>
            <input
              id="admin-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="field"
              required
            />
          </div>
        </div>

        {error && <p className="mt-3 text-[12.5px] text-sale">{error}</p>}

        <button type="submit" disabled={busy} className="btn-primary mt-6 w-full">
          {busy ? 'Signing in…' : 'Sign in'}
        </button>

        <p className="mt-5 rounded-xl bg-paper p-4 text-[12.5px] leading-relaxed text-ink-muted">
          Development accounts are created by <code className="font-mono">npm run db:seed</code>.
          Credentials are never bundled into this page.
        </p>

        <Link
          href="/"
          className="mt-5 block text-center text-[13px] text-ink-muted underline underline-offset-2 hover:text-ink"
        >
          Back to the storefront
        </Link>
      </form>
    </div>
  );
}
