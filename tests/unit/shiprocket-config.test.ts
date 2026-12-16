import { afterEach, describe, expect, it } from 'vitest';
import {
  isShiprocketConfigured,
  readShiprocketConfig,
  requireShiprocketConfig,
  resetShiprocketToken,
} from '@/modules/shipping/shiprocket';
import { estimateParcel, mapCourierStatus, PARCEL_DEFAULTS } from '@/modules/shipping/shipping-service';

const FULL = {
  SHIPROCKET_EMAIL: 'api@atlasco.test',
  SHIPROCKET_PASSWORD: 'secret',
  SHIPROCKET_PICKUP_LOCATION: 'Primary',
  SHIPROCKET_PICKUP_POSTCODE: '400020',
  SHIPROCKET_WEBHOOK_TOKEN: 'hook-token',
} as unknown as NodeJS.ProcessEnv;

afterEach(resetShiprocketToken);

describe('configuration', () => {
  it('names every missing variable rather than failing vaguely', () => {
    const result = readShiprocketConfig({} as unknown as NodeJS.ProcessEnv);
    expect(result.configured).toBe(false);
    if (result.configured) throw new Error('expected unconfigured');
    expect(result.missing).toEqual([
      'SHIPROCKET_EMAIL',
      'SHIPROCKET_PASSWORD',
      'SHIPROCKET_PICKUP_LOCATION',
      'SHIPROCKET_PICKUP_POSTCODE',
      'SHIPROCKET_WEBHOOK_TOKEN',
    ]);
  });

  it('is configured only when all five are present', () => {
    expect(isShiprocketConfigured(FULL)).toBe(true);
    const { SHIPROCKET_WEBHOOK_TOKEN: _omitted, ...partial } = FULL as Record<string, string>;
    expect(isShiprocketConfigured(partial as unknown as NodeJS.ProcessEnv)).toBe(false);
  });

  it('treats whitespace as absent', () => {
    expect(isShiprocketConfigured({ ...FULL, SHIPROCKET_EMAIL: '   ' })).toBe(false);
  });

  it('refuses to ship when unconfigured, and says what is missing', () => {
    expect(() => requireShiprocketConfig({} as unknown as NodeJS.ProcessEnv)).toThrowError(
      /not available yet/i
    );
  });
});

describe('parcel estimation', () => {
  it('never quotes a zero-weight parcel', () => {
    // Shiprocket rejects weight 0, and a parcel always weighs something.
    expect(estimateParcel(0).weightKg).toBeGreaterThan(0);
    expect(estimateParcel(1).weightKg).toBe(PARCEL_DEFAULTS.perItemKg);
  });

  it('grows weight with the item count', () => {
    expect(estimateParcel(3).weightKg).toBeCloseTo(PARCEL_DEFAULTS.perItemKg * 3, 2);
  });

  it('grows height, not footprint, as the stack gets taller', () => {
    const one = estimateParcel(1);
    const four = estimateParcel(4);
    expect(four.heightCm).toBeGreaterThan(one.heightCm);
    expect(four.lengthCm).toBe(one.lengthCm);
    expect(four.breadthCm).toBe(one.breadthCm);
  });
});

describe('courier status mapping', () => {
  it('maps the statuses a courier actually sends', () => {
    expect(mapCourierStatus('DELIVERED')).toBe('delivered');
    expect(mapCourierStatus('Out For Delivery')).toBe('in_transit');
    expect(mapCourierStatus('In Transit')).toBe('in_transit');
    expect(mapCourierStatus('Picked Up')).toBe('dispatched');
    expect(mapCourierStatus('RTO Initiated')).toBe('returned');
    expect(mapCourierStatus('Undelivered')).toBe('failed');
  });

  it('leaves the status alone for wording it does not know', () => {
    // A courier inventing a new scan description must not be able to move an
    // order to delivered by accident.
    expect(mapCourierStatus('Consignment handed to partner')).toBeNull();
    expect(mapCourierStatus('')).toBeNull();
  });
});

describe('the undelivered trap', () => {
  it('does not read "Undelivered" as delivered', () => {
    // "Undelivered" contains "delivered". Matching the happy case first marks
    // a failed parcel as delivered, closes the order and stops anyone
    // chasing it — so the negative cases are tested on their own.
    expect(mapCourierStatus('Undelivered')).toBe('failed');
    expect(mapCourierStatus('UNDELIVERED - Customer not available')).toBe('failed');
  });

  it('does not read an RTO as delivered', () => {
    expect(mapCourierStatus('RTO Delivered')).toBe('returned');
  });
});
