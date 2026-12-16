import { redirect } from 'next/navigation';

/**
 * `/admin/dashboard` was a placeholder describing the overview that
 * `/admin` already is. Two routes for one screen, one of them empty, so this
 * sends anyone with the old link to the real page.
 */
export default function Page() {
  redirect('/admin');
}
