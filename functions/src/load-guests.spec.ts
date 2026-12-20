import { describe, expect, it } from 'vitest';
import { emulatorFor } from './load-guests';

describe('emulatorFor', () => {
  it('always uses the emulator for a demo- project', () => {
    expect(emulatorFor('demo-reservation-arrivals', undefined)).toBe('127.0.0.1:8280');
    expect(emulatorFor('demo-reservation-arrivals', '127.0.0.1:9999')).toBe('127.0.0.1:9999');
  });

  it('uses production for a real project', () => {
    expect(emulatorFor('reservation-arrivals', undefined)).toBeUndefined();
  });

  it('refuses a real project while the emulator is in use', () => {
    expect(() => emulatorFor('reservation-arrivals', '127.0.0.1:8280')).toThrow(/refused/);
  });
});
