import { parsePhoneNumberWithError, type CountryCode } from 'libphonenumber-js/max';
import { AppError } from '../errors/app-error';

/**
 * Phone number normalisation.
 *
 * E.164 is the single canonical form stored anywhere in the system. The same
 * subscriber can type "+91 98765 43210", "098765 43210" or "0091-9876543210";
 * all three must resolve to one identity, or the uniqueness guarantee on
 * `phone_identities.phone_e164` is meaningless.
 *
 * `libphonenumber-js/max` carries full metadata so we can assert the number is
 * a MOBILE line. A landline cannot receive an SMS, and accepting one produces
 * an account that can never sign in again. The `/max` bundle is larger but
 * this module is server-only, so it never reaches a client.
 */

export type NormalisedPhone = {
  e164: string;
  countryCode: string;
  nationalNumber: string;
};

export function normalisePhone(input: string, defaultCountry?: string): NormalisedPhone {
  const raw = input.trim();
  if (!raw) throw AppError.validation('Enter your mobile number');

  let parsed;
  try {
    parsed = parsePhoneNumberWithError(
      raw,
      defaultCountry ? (defaultCountry.toUpperCase() as CountryCode) : undefined
    );
  } catch {
    throw AppError.validation('Enter a valid mobile number including the country code');
  }

  if (!parsed.isValid()) {
    throw AppError.validation('Enter a valid mobile number including the country code');
  }

  const type = parsed.getType();
  // `undefined` means metadata cannot classify it; allow those rather than
  // locking out subscribers in regions with sparse metadata.
  if (type && type !== 'MOBILE' && type !== 'FIXED_LINE_OR_MOBILE') {
    throw AppError.validation('That number cannot receive SMS. Enter a mobile number.');
  }

  return {
    e164: parsed.number,
    countryCode: parsed.country ?? 'ZZ',
    nationalNumber: parsed.nationalNumber,
  };
}

/** Non-throwing variant for read paths such as lookups. */
export function tryNormalisePhone(input: string, defaultCountry?: string): NormalisedPhone | null {
  try {
    return normalisePhone(input, defaultCountry);
  } catch {
    return null;
  }
}
