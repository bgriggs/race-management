import { InjectionToken } from '@angular/core';

export interface AppConfig {
  /** Omit to run without sign-in (the server must have AUTH_DISABLED=true). */
  keycloak?: { url: string; realm: string; clientId: string } | null;
  api: { baseUrl: string };
}

export const APP_CONFIG = new InjectionToken<AppConfig>('APP_CONFIG');

/**
 * Loads runtime config so one build can be deployed to any environment.
 * `config.local.json` (git-ignored) overrides `config.json` during development.
 */
export async function loadAppConfig(): Promise<AppConfig> {
  for (const path of ['/config.local.json', '/config.json']) {
    let config: AppConfig | null = null;
    try {
      const res = await fetch(path, { cache: 'no-store' });
      if (res.ok) config = (await res.json()) as AppConfig;
    } catch {
      // try the next file
    }
    if (config) return normalizeConfig(config);
  }
  throw new Error('Failed to load /config.json');
}

/**
 * The API base URL decides which requests carry the bearer token, so it must be an absolute
 * http(s) URL. A trailing slash is removed so URLs can be built as `${baseUrl}/v1/...`.
 */
export function normalizeConfig(config: AppConfig): AppConfig {
  const baseUrl = (config.api?.baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^/]+/i.test(baseUrl)) {
    throw new Error(`api.baseUrl must be an absolute http(s) URL, got "${config.api?.baseUrl}"`);
  }
  // Only an explicit null turns sign-in off, so a missing or misspelled key is caught here
  // instead of silently producing a UI with no login.
  if (config.keycloak === undefined) {
    throw new Error('config.keycloak is missing: set it, or set it to null to run without sign-in');
  }
  return { ...config, api: { ...config.api, baseUrl } };
}
