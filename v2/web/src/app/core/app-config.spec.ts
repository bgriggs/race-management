import { describe, expect, it } from 'vitest';

import { AppConfig, normalizeConfig } from './app-config';

const config = (baseUrl: string): AppConfig => ({
  keycloak: { url: 'https://auth', realm: 'r', clientId: 'c' },
  api: { baseUrl },
});

describe('normalizeConfig', () => {
  it('strips trailing slashes', () => {
    expect(normalizeConfig(config('https://api.x/')).api.baseUrl).toBe('https://api.x');
  });

  it('requires keycloak to be set or explicitly null', () => {
    const missing = { api: { baseUrl: 'https://api.x' } } as AppConfig;
    expect(() => normalizeConfig(missing)).toThrow();
    expect(normalizeConfig({ ...missing, keycloak: null }).keycloak).toBeNull();
  });

  it('rejects empty and relative base URLs', () => {
    expect(() => normalizeConfig(config(''))).toThrow();
    expect(() => normalizeConfig(config('/api'))).toThrow();
  });
});
