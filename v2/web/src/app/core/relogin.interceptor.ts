import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import Keycloak from 'keycloak-js';
import { catchError, throwError } from 'rxjs';

/**
 * When the API rejects our token (for example the SSO session reached its maximum lifetime),
 * send the user back through Keycloak instead of leaving a dead screen.
 */
export function reloginOn401Interceptor(apiBaseUrl: string): HttpInterceptorFn {
  return (req, next) => {
    const keycloak = inject(Keycloak);
    return next(req).pipe(
      catchError((err: unknown) => {
        if (err instanceof HttpErrorResponse && err.status === 401 && req.url.startsWith(`${apiBaseUrl}/`)) {
          void keycloak.login({ redirectUri: window.location.href });
        }
        return throwError(() => err);
      }),
    );
  };
}
