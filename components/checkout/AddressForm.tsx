'use client';

import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { useToast } from '@/lib/toast';

type Field = {
  name: string;
  label: string;
  placeholder?: string;
  required?: boolean;
  span?: 1 | 2;
  inputMode?: 'text' | 'numeric' | 'tel';
};

/**
 * Fields mirror `addressSchema` in `modules/identity/validation.ts`. The
 * server validates Indian PIN codes, phone numbers and states properly, so
 * this form does not duplicate those rules — it collects, submits, and
 * surfaces whatever the server says went wrong, field by field.
 */
const FIELDS: Field[] = [
  { name: 'fullName', label: 'Full name', required: true, span: 2 },
  { name: 'phone', label: 'Mobile number', placeholder: '98765 43210', required: true, inputMode: 'tel', span: 2 },
  { name: 'line1', label: 'Address', placeholder: 'House, street', required: true, span: 2 },
  { name: 'line2', label: 'Apartment, landmark (optional)', span: 2 },
  { name: 'city', label: 'City', required: true },
  { name: 'state', label: 'State', required: true },
  { name: 'postalCode', label: 'PIN code', required: true, inputMode: 'numeric' },
];

export default function AddressForm({
  onSaved,
  onCancel,
}: {
  onSaved: (addressId: string) => void;
  onCancel: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const { toast } = useToast();

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setFieldErrors({});
    setSaving(true);

    const form = new FormData(e.currentTarget);
    const body: Record<string, unknown> = { countryCode: 'IN', isDefault: true };
    for (const f of FIELDS) {
      const v = String(form.get(f.name) ?? '').trim();
      if (v) body[f.name] = v;
    }

    try {
      const res = await api.post<{ address: { id: string } }>('/account/addresses', body);
      toast('Address saved');
      onSaved(res.address.id);
    } catch (err) {
      if (err instanceof ApiError) {
        // The envelope carries per-field Zod issues; map them onto the inputs
        // rather than flattening everything into one toast.
        const issues = (err.details as { issues?: { path: string; message: string }[] })?.issues;
        if (issues?.length) {
          setFieldErrors(Object.fromEntries(issues.map((i) => [i.path, i.message])));
        } else {
          toast(err.message, 'error');
        }
      } else {
        toast('Could not save that address.', 'error');
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <div className="grid grid-cols-2 gap-4">
        {FIELDS.map((f) => (
          <div key={f.name} className={f.span === 2 ? 'col-span-2' : 'col-span-2 sm:col-span-1'}>
            <label className="label" htmlFor={`addr-${f.name}`}>
              {f.label}
            </label>
            <input
              id={`addr-${f.name}`}
              name={f.name}
              required={f.required}
              inputMode={f.inputMode}
              placeholder={f.placeholder}
              aria-invalid={Boolean(fieldErrors[f.name])}
              aria-describedby={fieldErrors[f.name] ? `addr-${f.name}-error` : undefined}
              className={`field ${fieldErrors[f.name] ? 'border-red' : ''}`}
            />
            {fieldErrors[f.name] && (
              <p id={`addr-${f.name}-error`} className="mt-1.5 font-sans text-[12px] text-red">
                {fieldErrors[f.name]}
              </p>
            )}
          </div>
        ))}
      </div>

      <div className="mt-5 flex gap-2.5">
        <button type="submit" disabled={saving} className="btn-primary btn-sm">
          {saving ? 'Saving…' : 'Save address'}
        </button>
        <button type="button" onClick={onCancel} className="btn-ghost btn-sm">
          Cancel
        </button>
      </div>
    </form>
  );
}
