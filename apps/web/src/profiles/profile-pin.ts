import { z } from 'zod';

/** Auth's Profile.PinLength: a PIN is exactly this many digits. */
export const pinLength = 4;

export const pin = z.string().regex(/^\d{4}$/, 'validation.pinInvalid');
