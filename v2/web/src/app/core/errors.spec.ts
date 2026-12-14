import { HttpErrorResponse } from '@angular/common/http';
import { describe, expect, it } from 'vitest';

import { errorMessage } from './errors';

describe('errorMessage', () => {
  it('uses the server message', () => {
    const err = new HttpErrorResponse({ status: 409, error: { error: 'conflict', message: 'duplicate car' } });
    expect(errorMessage(err)).toBe('duplicate car');
  });

  it('falls back for unknown errors', () => {
    expect(errorMessage(new Error('x'))).toBe('Something went wrong.');
  });
});
