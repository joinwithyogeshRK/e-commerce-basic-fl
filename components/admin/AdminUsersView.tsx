'use client';

import { useState, useTransition } from 'react';
import type { DeletionImpact } from '@/modules/identity/user-admin';
import { useRouter, useSearchParams } from 'next/navigation';
import { AlertTriangle, Search, ShieldAlert, Trash2, X } from 'lucide-react';
import { ApiError, api } from '@/lib/api';
import { useToast } from '@/lib/toast';

/**
 * Customers and staff.
 *
 * Phone numbers arrive masked from the server, so this component never holds
 * a full one — the masking is not a formatting choice that a future change to
 * this file could undo.
 *
 * Role editing is deliberately a little slow: a panel, one checkbox per role,
 * a toast per change. The alternative — inline toggles in a dense table — is
 * one misclick away from granting a stranger `super_admin`.
 */

export type AdminUserRow = {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  phoneVerified: boolean;
  status: string;
  roles: string[];
  orderCount: number;
  lastLoginAt: string | null;
  createdAt: string;
};

export type RoleOption = { key: string; name: string; description: string | null };

const STATUSES = ['', 'active', 'pending_verification', 'suspended', 'closed'];

export default function AdminUsersView({
  users,
  roles,
  pagination,
  filters,
  canWrite,
  canDelete,
  currentUserId,
}: {
  users: AdminUserRow[];
  roles: RoleOption[];
  pagination: { page: number; pages: number; total: number };
  filters: { q: string; status: string; role: string };
  canWrite: boolean;
  /** Deleting is a separate grant from writing — it cannot be undone. */
  canDelete: boolean;
  currentUserId: string;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const { toast } = useToast();
  const [pending, startTransition] = useTransition();
  const [search, setSearch] = useState(filters.q);
  const [editing, setEditing] = useState<AdminUserRow | null>(null);
  const [busy, setBusy] = useState(false);
  /** The deletion confirmation: what it would destroy, and the typed phrase. */
  const [impact, setImpact] = useState<DeletionImpact | null>(null);
  const [confirmText, setConfirmText] = useState('');

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (!value) next.delete(key);
    else next.set(key, value);
    if (key !== 'page') next.delete('page');
    startTransition(() => router.push(`/admin/users?${next.toString()}`));
  };

  async function toggleRole(user: AdminUserRow, roleKey: string, grant: boolean) {
    setBusy(true);
    try {
      const result = await api.post<{ roles: string[] }>(`/admin/users/${user.id}/role`, {
        roleKey,
        grant,
      });
      setEditing({ ...user, roles: result.roles });
      toast(grant ? `Granted ${roleKey}.` : `Removed ${roleKey}.`, 'ok');
      router.refresh();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Could not change that role.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function changeStatus(user: AdminUserRow, status: 'active' | 'suspended') {
    setBusy(true);
    try {
      const result = await api.post<{ sessionsRevoked: number }>(
        `/admin/users/${user.id}/status`,
        { status }
      );
      setEditing({ ...user, status });
      toast(
        status === 'suspended'
          ? `Suspended. ${result.sessionsRevoked} session${result.sessionsRevoked === 1 ? '' : 's'} signed out.`
          : 'Account reinstated.',
        'ok'
      );
      router.refresh();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Could not change that account.', 'error');
    } finally {
      setBusy(false);
    }
  }

  /**
   * Asks the server what the deletion would destroy, and shows it.
   *
   * The figures come from the database at the moment of asking rather than
   * from the row in the table: an order count rendered twenty minutes ago is
   * not a thing to destroy records on.
   */
  async function askToDelete(user: AdminUserRow) {
    setBusy(true);
    setConfirmText('');
    try {
      const result = await api.get<{ impact: DeletionImpact }>(`/admin/users/${user.id}`);
      setImpact(result.impact);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Could not read that account.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete() {
    if (!impact) return;
    setBusy(true);
    try {
      await api.del(`/admin/users/${impact.userId}`);
      toast(`Deleted ${impact.label}.`, 'ok');
      setImpact(null);
      setEditing(null);
      router.refresh();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Could not delete that account.', 'error');
    } finally {
      setBusy(false);
    }
  }

  const when = (iso: string | null) =>
    iso
      ? new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
      : '—';

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">People</p>
          <h1 className="mt-2 font-display text-[clamp(1.8rem,3.6vw,2.4rem)] font-semibold tracking-tight">
            Users
          </h1>
          <p className="mt-2 text-[13px] text-ink-muted">
            {pagination.total.toLocaleString('en-IN')} account
            {pagination.total === 1 ? '' : 's'}
            {!canWrite && ' · read only'}
          </p>
        </div>
      </div>

      <div className="mt-7 flex flex-wrap items-center gap-2.5">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setParam('q', search || null);
          }}
          className="relative"
        >
          <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-muted" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Name, email or phone"
            className="w-[250px] rounded-full border border-line bg-surface py-2.5 pl-10 pr-4 text-[13px] outline-none focus:border-forest"
          />
        </form>

        <select
          aria-label="Account status"
          value={filters.status}
          onChange={(e) => setParam('status', e.target.value || null)}
          className="rounded-full border border-line bg-surface px-4 py-2 text-[13px] outline-none focus:border-forest"
        >
          {STATUSES.map((s) => (
            <option key={s || 'all'} value={s}>
              {s === '' ? 'All statuses' : s.replace(/_/g, ' ')}
            </option>
          ))}
        </select>

        <select
          aria-label="Role"
          value={filters.role}
          onChange={(e) => setParam('role', e.target.value || null)}
          className="rounded-full border border-line bg-surface px-4 py-2 text-[13px] outline-none focus:border-forest"
        >
          <option value="">All roles</option>
          {roles.map((r) => (
            <option key={r.key} value={r.key}>{r.name}</option>
          ))}
        </select>
      </div>

      <div className={`mt-6 overflow-x-auto rounded-2xl border border-line ${pending ? 'opacity-60' : ''}`}>
        <table className="w-full min-w-[860px] text-[13px]">
          <thead className="bg-surface text-left text-[11px] uppercase tracking-wide2 text-ink-muted">
            <tr>
              <th className="px-4 py-3 font-medium">Person</th>
              <th className="px-4 py-3 font-medium">Phone</th>
              <th className="px-4 py-3 font-medium">Roles</th>
              <th className="px-4 py-3 font-medium">Status</th>
              <th className="px-4 py-3 text-right font-medium">Orders</th>
              <th className="px-4 py-3 font-medium">Joined</th>
              <th className="px-4 py-3 font-medium" />
            </tr>
          </thead>
          <tbody>
            {users.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-16 text-center text-ink-muted">
                  No accounts match those filters.
                </td>
              </tr>
            )}
            {users.map((u) => (
              <tr key={u.id} className="border-t border-line hover:bg-ink/[0.02]">
                <td className="px-4 py-3">
                  <span className="font-medium">{u.name ?? 'Unnamed'}</span>
                  {u.id === currentUserId && (
                    <span className="ml-2 rounded-full bg-ink/5 px-2 py-0.5 text-[11px] text-ink-muted">
                      you
                    </span>
                  )}
                  {u.email && <div className="text-[12px] text-ink-muted">{u.email}</div>}
                </td>
                <td className="px-4 py-3 font-mono text-[12px] text-ink-muted">
                  {u.phone ?? '—'}
                  {u.phone && !u.phoneVerified && (
                    <span className="ml-2 text-clay">unverified</span>
                  )}
                </td>
                <td className="px-4 py-3">
                  {u.roles.length === 0 ? (
                    <span className="text-ink-muted">customer</span>
                  ) : (
                    <span className="flex flex-wrap gap-1.5">
                      {u.roles.map((r) => (
                        <span
                          key={r}
                          className={`rounded-full px-2 py-0.5 text-[11px] ${
                            r === 'super_admin' || r === 'admin'
                              ? 'bg-clay/15 text-clay'
                              : 'bg-ink/5 text-ink-muted'
                          }`}
                        >
                          {r}
                        </span>
                      ))}
                    </span>
                  )}
                </td>
                <td className="px-4 py-3">
                  <span
                    className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${
                      u.status === 'active'
                        ? 'bg-forest/10 text-forest'
                        : u.status === 'suspended'
                          ? 'bg-sale/10 text-sale'
                          : 'bg-ink/5 text-ink-muted'
                    }`}
                  >
                    {u.status.replace(/_/g, ' ')}
                  </span>
                </td>
                <td className="px-4 py-3 text-right tabular-nums">{u.orderCount}</td>
                <td className="whitespace-nowrap px-4 py-3 text-ink-muted">{when(u.createdAt)}</td>
                <td className="px-4 py-3 text-right">
                  {canWrite && (
                    <button
                      type="button"
                      onClick={() => setEditing(u)}
                      className="text-[12px] text-ink-muted hover:text-ink"
                    >
                      Manage
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {pagination.pages > 1 && (
        <div className="mt-5 flex items-center justify-between text-[13px] text-ink-muted">
          <span>Page {pagination.page} of {pagination.pages}</span>
          <div className="flex gap-2">
            <button
              disabled={pagination.page <= 1}
              onClick={() => setParam('page', String(pagination.page - 1))}
              className="btn-secondary btn-sm"
            >
              Previous
            </button>
            <button
              disabled={pagination.page >= pagination.pages}
              onClick={() => setParam('page', String(pagination.page + 1))}
              className="btn-secondary btn-sm"
            >
              Next
            </button>
          </div>
        </div>
      )}

      {editing && (
        <div className="fixed inset-0 z-50 flex items-start justify-end bg-black/40 p-0 sm:p-6">
          <div className="h-full w-full max-w-md overflow-y-auto rounded-none border border-line bg-paper p-6 sm:h-auto sm:rounded-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-[17px] font-medium">{editing.name ?? 'Unnamed'}</h2>
                <p className="mt-1 font-mono text-[12px] text-ink-muted">{editing.phone ?? '—'}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditing(null)}
                aria-label="Close"
                className="text-ink-muted hover:text-ink"
              >
                <X size={18} />
              </button>
            </div>

            {editing.id === currentUserId && (
              <p className="mt-5 flex items-start gap-2 rounded-xl border border-clay/40 bg-clay/5 px-3.5 py-3 text-[12.5px]">
                <ShieldAlert size={15} className="mt-0.5 shrink-0 text-clay" />
                This is your own account. Roles and status have to be changed by another
                administrator — that is what stops one compromised session granting itself
                everything.
              </p>
            )}

            <h3 className="mt-6 text-[13px] font-medium uppercase tracking-wide2 text-ink-muted">
              Roles
            </h3>
            <ul className="mt-3 space-y-2">
              {roles.map((r) => {
                const has = editing.roles.includes(r.key);
                return (
                  <li key={r.key}>
                    <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line p-3 hover:bg-ink/[0.02]">
                      <input
                        type="checkbox"
                        checked={has}
                        disabled={busy || editing.id === currentUserId}
                        onChange={() => void toggleRole(editing, r.key, !has)}
                        className="mt-0.5"
                      />
                      <span className="min-w-0">
                        <span className="block text-[13px] font-medium">{r.name}</span>
                        {r.description && (
                          <span className="mt-0.5 block text-[12px] text-ink-muted">
                            {r.description}
                          </span>
                        )}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>

            <h3 className="mt-7 text-[13px] font-medium uppercase tracking-wide2 text-ink-muted">
              Account
            </h3>
            <p className="mt-2 text-[12.5px] text-ink-muted">
              Suspending signs the person out everywhere immediately. Their orders and data
              are untouched.
            </p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                disabled={busy || editing.id === currentUserId || editing.status === 'suspended'}
                onClick={() => void changeStatus(editing, 'suspended')}
                className="btn-secondary btn-sm"
              >
                Suspend
              </button>
              <button
                type="button"
                disabled={busy || editing.id === currentUserId || editing.status === 'active'}
                onClick={() => void changeStatus(editing, 'active')}
                className="btn-secondary btn-sm"
              >
                Reinstate
              </button>
            </div>

            {canDelete && (
              <>
                <h3 className="mt-8 text-[13px] font-medium uppercase tracking-wide2 text-sale">
                  Delete for good
                </h3>
                <p className="mt-2 text-[12.5px] text-ink-muted">
                  Removes the account and every order it placed — paid ones included. There
                  is no undo and no export. Suspending is the reversible option above.
                </p>
                <button
                  type="button"
                  disabled={busy || editing.id === currentUserId}
                  onClick={() => void askToDelete(editing)}
                  className="btn-secondary btn-sm mt-3 border-sale/40 text-sale hover:border-sale"
                >
                  <Trash2 size={13} /> Delete this account…
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/*
        The confirmation.
        It shows what the database says will be destroyed, and asks for the
        account's own name to be typed. A dialog whose only control is an OK
        button is one people clear without reading; typing the label is the
        cheapest way to make the hand pause where the eye already should.
      */}
      {impact && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-sale/40 bg-paper p-6">
            <h2 className="flex items-center gap-2 text-[17px] font-medium text-sale">
              <AlertTriangle size={18} /> Delete {impact.label}?
            </h2>

            <p className="mt-3 text-[13px] text-ink">This permanently destroys:</p>
            <ul className="mt-3 space-y-1.5 rounded-xl border border-line bg-surface p-4 text-[13px]">
              <li>
                <strong className="tabular-nums">{impact.orders}</strong> order
                {impact.orders === 1 ? '' : 's'}
                {impact.paidOrders > 0 && (
                  <span className="text-sale">
                    {' '}
                    — {impact.paidOrders} of them paid for
                    {impact.paidTotals.length > 0 && (
                      <>
                        {' '}
                        ({impact.paidTotals
                          .map((t) => `${t.currency} ${t.total}`)
                          .join(', ')})
                      </>
                    )}
                  </span>
                )}
              </li>
              <li>
                <strong className="tabular-nums">{impact.addresses}</strong> saved address
                {impact.addresses === 1 ? '' : 'es'}
              </li>
              <li>
                <strong className="tabular-nums">{impact.reviews}</strong> review
                {impact.reviews === 1 ? '' : 's'}
              </li>
              {impact.roles.length > 0 && (
                <li>
                  the roles <strong>{impact.roles.join(', ')}</strong>
                </li>
              )}
              {impact.heldReservations > 0 && (
                <li className="text-ink-muted">
                  {impact.heldReservations} stock reservation
                  {impact.heldReservations === 1 ? '' : 's'} will be released back for sale
                </li>
              )}
            </ul>

            <label className="mt-5 block">
              <span className="text-[12.5px] text-ink-muted">
                Type <strong className="text-ink">{impact.label}</strong> to confirm
              </span>
              <input
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                autoFocus
                className="mt-2 w-full rounded-xl border border-line bg-paper px-3.5 py-2.5 text-[13.5px] outline-none focus:border-sale"
              />
            </label>

            <div className="mt-5 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setImpact(null)}
                disabled={busy}
                className="btn-secondary btn-sm"
              >
                Keep it
              </button>
              <button
                type="button"
                disabled={busy || confirmText.trim() !== impact.label}
                onClick={() => void confirmDelete()}
                className="btn-red btn-sm"
              >
                {busy ? 'Deleting…' : 'Delete for good'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
