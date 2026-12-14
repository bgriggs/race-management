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

  it('rejects empty and relative base URLs', () => {
    expect(() => normalizeConfig(config(''))).toThrow();
    expect(() => normalizeConfig(config('/api'))).toThrow();
  });
});
