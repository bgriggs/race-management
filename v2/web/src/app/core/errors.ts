import { HttpErrorResponse } from '@angular/common/http';

/** Extracts the server's `{ message }` from an API error, or a generic fallback. */
export function errorMessage(err: unknown): string {
  if (err instanceof HttpErrorResponse && typeof err.error?.message === 'string') {
    return err.error.message;
  }
  return 'Something went wrong.';
}
