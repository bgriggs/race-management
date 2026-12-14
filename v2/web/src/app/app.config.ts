import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import {
  AutoRefreshTokenService,
  createInterceptorCondition,
  INCLUDE_BEARER_TOKEN_INTERCEPTOR_CONFIG,
  IncludeBearerTokenCondition,
  includeBearerTokenInterceptor,
  provideKeycloak,
  UserActivityService,
  withAutoRefreshToken,
} from 'keycloak-angular';

import { routes } from './app.routes';
import { APP_CONFIG, AppConfig } from './core/app-config';
import { reloginOn401Interceptor } from './core/relogin.interceptor';

export function buildAppConfig(config: AppConfig): ApplicationConfig {
  const common = [
    { provide: APP_CONFIG, useValue: config },
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes, withComponentInputBinding()),
  ];

  if (!config.keycloak) {
    // Sign-in disabled: plain HTTP, no tokens.
    return { providers: [...common, provideHttpClient()] };
  }

  // Attach the bearer token only to calls to our own API.
  const apiCondition = createInterceptorCondition<IncludeBearerTokenCondition>({
    urlPattern: new RegExp(`^${escapeRegex(config.api.baseUrl)}(/.*)?$`, 'i'),
  });

  return {
    providers: [
      ...common,
      provideHttpClient(
        withInterceptors([includeBearerTokenInterceptor, reloginOn401Interceptor(config.api.baseUrl)]),
      ),
      provideKeycloak({
        config: config.keycloak,
        initOptions: {
          onLoad: 'login-required',
          pkceMethod: 'S256',
          checkLoginIframe: false,
        },
        // A pit-wall screen stays open for a whole race, so never sign out on inactivity.
        features: [withAutoRefreshToken({ onInactivityTimeout: 'none' })],
        providers: [
          AutoRefreshTokenService,
          UserActivityService,
          { provide: INCLUDE_BEARER_TOKEN_INTERCEPTOR_CONFIG, useValue: [apiCondition] },
        ],
      }),
    ],
  };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
