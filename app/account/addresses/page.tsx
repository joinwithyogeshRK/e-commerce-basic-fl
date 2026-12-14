import type { Metadata } from 'next';
import { requireUser } from '@/core/security/guards';
import { listAddresses } from '@/modules/identity/address-service';
import AddressBookView from '@/components/account/AddressBookView';

export const metadata: Metadata = { title: 'Your addresses' };
export const dynamic = 'force-dynamic';

/** Scoped to the signed-in customer; no customer parameter exists anywhere. */
export default async function AddressesPage() {
  const principal = await requireUser('/account/addresses');
  const addresses = await listAddresses(principal.userId);

  return (
    <AddressBookView
      addresses={addresses.map((a) => ({
        id: a.id,
        fullName: a.fullName,
        phone: a.phone,
        line1: a.line1,
        line2: a.line2,
        landmark: a.landmark,
        city: a.city,
        state: a.state,
        postalCode: a.postalCode,
        isDefault: a.isDefault,
      }))}
    />
  );
}
