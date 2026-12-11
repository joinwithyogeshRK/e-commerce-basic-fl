'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight, Loader2, ShieldCheck, Smartphone } from 'lucide-react';

/**
 * Phone + OTP sign-in.
 *
 * Two steps in one component because they share one piece of state (the
 * number being verified) and splitting them across routes would mean putting
 * that number in a URL.
 *
 * Client validation here is purely for responsiveness. Every rule that matters
 * — normalisation, mobile-line check, rate limits, attempt ceilings, expiry —
 * is enforced server-side and re-checked on submit.
 */

type Step = 'phone' | 'code';

const COUNTRIES = [
  { code: 'IN', dial: '+91', label: 'India' },
  { code: 'GB', dial: '+44', label: 'United Kingdom' },
  { code: 'US', dial: '+1', label: 'United States' },
  { code: 'AE', dial: '+971', label: 'UAE' },
  { code: 'SG', dial: '+65', label: 'Singapore' },
  { code: 'AU', dial: '+61', label: 'Australia' },
  { code: 'DE', dial: '+49', label: 'Germany' },
];

export default function PhoneAuthForm({
  next,
  heading = 'Sign in',
  blurb = 'We will text you a one-time code. No password to remember.',
}: {
  next?: string;
  heading?: string;
  blurb?: string;
}) {
  const [step, setStep] = useState<Step>('phone');
  const [country, setCountry] = useState('IN');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [masked, setMasked] = useState('');
  const [devCode, setDevCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const codeRef = useRef<HTMLInputElement>(null);
  const router = useRouter();

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = window.setInterval(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => window.clearInterval(id);
  }, [cooldown]);

  useEffect(() => {
    if (step === 'code') codeRef.current?.focus();
  }, [step]);

  async function requestCode(e?: React.FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/v1/auth/otp/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, country }),
      });
      const payload = await res.json();
      if (!res.ok) {
        setError(payload?.error?.message ?? 'Could not send a code. Try again.');
        if (payload?.error?.details?.retryAfterSeconds) {
          setCooldown(payload.error.details.retryAfterSeconds);
        }
        return;
      }
      setMasked(payload.data.phoneMasked);
      setDevCode(payload.data.devCode ?? null);
      setCooldown(payload.data.resendAvailableInSeconds);
      setStep('code');
      setNotice(`Code sent to ${payload.data.phoneMasked}`);
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, code, country, next }),
      });
      const payload = await res.json();
      if (!res.ok) {
        setError(payload?.error?.message ?? 'That code is not valid.');
        setCode('');
        return;
      }
      router.replace(payload.data.redirectTo ?? '/account');
      router.refresh();
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shell flex min-h-[72vh] items-center justify-center py-14">
      <div className="card w-full max-w-[420px] p-8">
        <span className="flex h-11 w-11 items-center justify-center rounded-full bg-ink text-paper">
          {step === 'phone' ? <Smartphone size={19} /> : <ShieldCheck size={19} />}
        </span>

        <h1 className="mt-5 font-display text-[26px] font-semibold tracking-tight">
          {step === 'phone' ? heading : 'Enter your code'}
        </h1>
        <p className="mt-2 text-[13.5px] leading-relaxed text-ink-muted">
          {step === 'phone' ? blurb : `We sent a 6-digit code to ${masked}.`}
        </p>

        {step === 'phone' ? (
          <form onSubmit={requestCode} className="mt-7 space-y-4">
            <div>
              <label className="label" htmlFor="country">Country</label>
              <select
                id="country"
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                className="field"
              >
                {COUNTRIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label} ({c.dial})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="phone">Mobile number</label>
              <input
                id="phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                autoFocus
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                  setError(null);
                }}
                placeholder="98765 43210"
                className="field"
                required
              />
              <p className="mt-1.5 text-[12px] text-ink-muted">
                Include the country code, or pick a country above.
              </p>
            </div>

            {error && <p className="text-[12.5px] text-sale">{error}</p>}

            <button type="submit" disabled={busy || !phone.trim()} className="btn-primary w-full">
              {busy ? <><Loader2 size={15} className="animate-spin" /> Sending…</> : <>Send code <ArrowRight size={15} /></>}
            </button>
          </form>
        ) : (
          <form onSubmit={verify} className="mt-7 space-y-4">
            <div>
              <label className="label" htmlFor="code">6-digit code</label>
              <input
                ref={codeRef}
                id="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(e) => {
                  setCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                  setError(null);
                }}
                placeholder="••••••"
                className="field text-center font-mono text-[22px] tracking-[0.5em]"
                required
              />
            </div>

            {devCode && (
              <p className="rounded-xl bg-clay/10 px-3.5 py-3 text-[12.5px] leading-relaxed text-clay">
                <strong>Development only.</strong> No SMS provider is configured, so the code is
                shown here and printed to the server log: <code className="font-mono">{devCode}</code>
              </p>
            )}

            {notice && !error && <p className="text-[12.5px] text-forest">{notice}</p>}
            {error && <p className="text-[12.5px] text-sale">{error}</p>}

            <button type="submit" disabled={busy || code.length < 4} className="btn-primary w-full">
              {busy ? <><Loader2 size={15} className="animate-spin" /> Verifying…</> : 'Verify and continue'}
            </button>

            <div className="flex items-center justify-between pt-1 text-[12.5px]">
              <button
                type="button"
                onClick={() => {
                  setStep('phone');
                  setCode('');
                  setError(null);
                }}
                className="text-ink-muted underline underline-offset-2 hover:text-ink"
              >
                Change number
              </button>
              <button
                type="button"
                disabled={cooldown > 0 || busy}
                onClick={() => requestCode()}
                className="text-ink-muted underline underline-offset-2 hover:text-ink disabled:no-underline disabled:opacity-50"
              >
                {cooldown > 0 ? `Resend in ${cooldown}s` : 'Resend code'}
              </button>
            </div>
          </form>
        )}

        <p className="mt-6 border-t border-line pt-5 text-[12px] leading-relaxed text-ink-muted">
          Atlas &amp; Oak never asks for a password. We will only ever text you a code you
          requested — if one arrives unprompted, do not share it.
        </p>
      </div>
    </div>
  );
}
