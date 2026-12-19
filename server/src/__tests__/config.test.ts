import { describe, it, expect } from 'vitest';
import { ConfigError } from 'spine-core/config.js';
import { backboneClinicBytes, backboneDepositLimits, backboneStateBytes, loadConfig } from '../config.js';

/**
 * P3 / S-3: `index.ts` read
 * `process.env.SESSION_SECRET ?? 'dev-secret-change-in-production-must-be-32-chars'`,
 * so an unset or mistyped variable signed cookies with a value published in
 * this repository. The service must refuse to start instead.
 */

const valid = {
  SESSION_SECRET: 'a'.repeat(32),
  PORT: '3000',
};

describe('loadConfig — secrets (P3, S-3)', () => {
  it('accepts a complete configuration', () => {
    const config = loadConfig({ ...valid });
    expect(config.sessionSecret).toBe('a'.repeat(32));
    expect(config.port).toBe(3000);
  });

  it('throws when SESSION_SECRET is unset', () => {
    expect(() => loadConfig({ ...valid, SESSION_SECRET: undefined })).toThrow(ConfigError);
  });

  it('throws when SESSION_SECRET is shorter than 32 chars', () => {
    expect(() => loadConfig({ ...valid, SESSION_SECRET: 'a'.repeat(31) })).toThrow(/at least 32/);
  });

  it('throws on the secret this repository used to fall back to', () => {
    expect(() =>
      loadConfig({ ...valid, SESSION_SECRET: 'dev-secret-change-in-production-must-be-32-chars' }),
    ).toThrow(/published in this repository/);
  });

  it('throws on the placeholder from .env.example', () => {
    expect(() =>
      loadConfig({ ...valid, SESSION_SECRET: 'change-this-to-a-random-64-char-string' }),
    ).toThrow(ConfigError);
  });

  it('reports every problem at once', () => {
    try {
      loadConfig({ PORT: 'http' });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as Error).message).toContain('SESSION_SECRET is not set');
      expect((err as Error).message).toContain('PORT');
    }
  });

  it('holds SPINE_OIDC_SECRET, when it is set, to the same rules as SESSION_SECRET', () => {
    expect(() => loadConfig({ ...valid, SPINE_OIDC_SECRET: 'b'.repeat(31) })).toThrow(/SPINE_OIDC_SECRET is 31 chars; needs at least 32/);
    expect(() => loadConfig({ ...valid, SPINE_OIDC_SECRET: 'change-this-to-a-random-64-char-string' })).toThrow(/SPINE_OIDC_SECRET is a placeholder published in this repository/);
    expect(() => loadConfig({ ...valid, SPINE_OIDC_SECRET: 'b'.repeat(32) })).not.toThrow();
    expect(() => loadConfig({ ...valid, SPINE_OIDC_SECRET: '' })).not.toThrow();
  });

  it('rejects a non-numeric PORT', () => {
    expect(() => loadConfig({ ...valid, PORT: 'http' })).toThrow(/PORT/);
  });
});

describe('loadConfig — the model settings', () => {
  it('checks them as a device is given them, and leaves the provider’s own to the relay', () => {
    // Nov 4: with the embeddings on, the server refused to start without Vertex's endpoint, region and project, which only the relay uses.
    const config = loadConfig({ ...valid, SPINE_EMBEDDINGS: 'vertex', SPINE_LLM_MODEL: 'gemini-3.8-flash', SPINE_LLM_MODELS: 'gemini-3.8-pro|europe-west4=Pro' });
    expect(config.embeddings.adapter).toBe('relay');
    expect(config.llm.models.map(m => m.id)).toEqual(['gemini-3.8-flash', 'gemini-3.8-pro']);
  });

  it('still refuses a setting a device would be given wrong', () => {
    expect(() => loadConfig({ ...valid, SPINE_LLM_CONTEXT_CHARS: '500' })).toThrow(/SPINE_LLM_CONTEXT_CHARS/);
    expect(() => loadConfig({ ...valid, SPINE_EMBEDDINGS: 'vertex', SPINE_EMBEDDING_DIMS: '5' })).toThrow(/SPINE_EMBEDDING_DIMS/);
  });
});

describe('loadConfig — bind address', () => {
  it('binds loopback by default, so nginx is the only public listener', () => {
    expect(loadConfig({ ...valid }).host).toBe('127.0.0.1');
  });

  it('allows an explicit override for hosts that need one', () => {
    expect(loadConfig({ ...valid, SPINE_HOST: '0.0.0.0' }).host).toBe('0.0.0.0');
  });
});

describe('landingUrl', () => {
  it('is this instance\'s own front page unless an https address is named, or the footer is switched off', async () => {
    const { landingUrl } = await import('spine-core/config.js');
    expect(landingUrl({})).toBe('/');
    expect(landingUrl({ SPINE_LANDING_URL: 'https://spine.example.com' })).toBe('https://spine.example.com/');
    expect(landingUrl({ SPINE_LANDING_URL: 'off' })).toBeNull();
    expect(landingUrl({ SPINE_LANDING_URL: ' OFF ' })).toBeNull();
    // Anything else is ignored, never put in a link a stranger will click.
    for (const bad of ['http://spine.example.com', 'javascript:alert(1)', 'not a url', '  ']) expect(landingUrl({ SPINE_LANDING_URL: bad })).toBe('/');
  });
});

describe('trustedProxies', () => {
  it('is loopback, plus an address named for a proxy elsewhere', async () => {
    const { trustedProxies } = await import('../trust-proxy.js');
    expect(trustedProxies({})).toEqual(['127.0.0.1', '::1']);
    expect(trustedProxies({ SPINE_TRUSTED_PROXIES: '172.30.0.10, 10.0.0.0/24' })).toEqual(['127.0.0.1', '::1', '172.30.0.10', '10.0.0.0/24']);
  });
  it('refuses a range that would trust the world, and anything that is not an address', async () => {
    const { trustedProxies } = await import('../trust-proxy.js');
    for (const bad of ['true', '*', '0.0.0.0/0', '::/0', '10.0.0.0/7', '1.2.3.4/33', 'proxy.local', '1.2.3.4/x']) {
      expect(() => trustedProxies({ SPINE_TRUSTED_PROXIES: bad })).toThrow(/SPINE_TRUSTED_PROXIES/);
    }
  });
});

describe('SPINE_BACKBONE_STATE_KB', () => {
  it('is 2 MB unless set, and any whole number of kilobytes up to a record’s 20 MB', () => {
    expect(backboneStateBytes({})).toBe(2048 * 1024);
    expect(backboneStateBytes({ SPINE_BACKBONE_STATE_KB: '512' })).toBe(512 * 1024);
    expect(backboneStateBytes({ SPINE_BACKBONE_STATE_KB: '20480' })).toBe(20 * 1024 * 1024);
    expect(() => loadConfig({ ...valid, SPINE_BACKBONE_STATE_KB: '20480' })).not.toThrow();
  });

  it('stops the start on a value that is not a whole number in range, naming the setting', () => {
    for (const bad of ['0', '-5', '20481', '1.5', 'lots']) {
      expect(() => loadConfig({ ...valid, SPINE_BACKBONE_STATE_KB: bad })).toThrow(/SPINE_BACKBONE_STATE_KB/);
    }
  });
});

describe('SPINE_BACKBONE_DEPOSIT_*', () => {
  it('bound what patients may leave in a clinic’s drop box: 2 GB and 20 files for one session, 10 GB for a clinic, 30 days, files of 2 GiB', () => {
    expect(backboneDepositLimits({})).toEqual({ sessionBytes: 2048 * 1024 * 1024, sessionCount: 20, clinicBytes: 10_240 * 1024 * 1024, maxBytes: 2 * 1024 ** 3, days: 30, sessionUploading: 2, uploadingShare: 0.25, emptyMs: 3_600_000 });
    expect(backboneDepositLimits({ SPINE_BACKBONE_DEPOSIT_SESSION_MB: '500', SPINE_BACKBONE_DEPOSIT_COUNT: '5', SPINE_BACKBONE_DEPOSIT_CLINIC_MB: '4096', SPINE_BACKBONE_DEPOSIT_DAYS: '7' }))
      .toEqual({ sessionBytes: 500 * 1024 * 1024, sessionCount: 5, clinicBytes: 4096 * 1024 * 1024, maxBytes: 2 * 1024 ** 3, days: 7, sessionUploading: 2, uploadingShare: 0.25, emptyMs: 3_600_000 });
  });

  it('stop the start on a value that is not a whole number in range, naming the setting', () => {
    for (const name of ['SPINE_BACKBONE_DEPOSIT_SESSION_MB', 'SPINE_BACKBONE_DEPOSIT_COUNT', 'SPINE_BACKBONE_DEPOSIT_CLINIC_MB', 'SPINE_BACKBONE_DEPOSIT_DAYS', 'SPINE_BACKBONE_DEPOSIT_UPLOADING', 'SPINE_BACKBONE_DEPOSIT_UPLOADING_PERCENT', 'SPINE_BACKBONE_DEPOSIT_EMPTY_MINUTES']) {
      for (const bad of ['0', '-5', '1.5', 'lots', '99999999999']) expect(() => loadConfig({ ...valid, [name]: bad })).toThrow(new RegExp(name));
      expect(() => loadConfig({ ...valid, [name]: '10' })).not.toThrow();
    }
  });

  it('read the uploads one session may have open, the share of the bound they count for, and the minutes an empty upload lives', () => {
    expect(backboneDepositLimits({ SPINE_BACKBONE_DEPOSIT_UPLOADING: '3', SPINE_BACKBONE_DEPOSIT_UPLOADING_PERCENT: '50', SPINE_BACKBONE_DEPOSIT_EMPTY_MINUTES: '10' })).toMatchObject({ sessionUploading: 3, uploadingShare: 0.5, emptyMs: 600_000 });
  });

  it('stop the start when the clinic’s room is not larger than twice the drop box’s bound, since deposits waiting and on their way could fill all of it (S-158)', () => {
    expect(() => loadConfig({ ...valid, SPINE_BACKBONE_CLINIC_MB: '1000', SPINE_BACKBONE_DEPOSIT_CLINIC_MB: '2000' })).toThrow(/SPINE_BACKBONE_CLINIC_MB/);
    expect(() => loadConfig({ ...valid, SPINE_BACKBONE_DEPOSIT_CLINIC_MB: '30000' })).toThrow(/SPINE_BACKBONE_CLINIC_MB/);
    expect(() => loadConfig({ ...valid, SPINE_BACKBONE_CLINIC_MB: '3000', SPINE_BACKBONE_DEPOSIT_CLINIC_MB: '2000' })).toThrow(/twice/);
    expect(() => loadConfig({ ...valid, SPINE_BACKBONE_CLINIC_MB: '4001', SPINE_BACKBONE_DEPOSIT_CLINIC_MB: '2000' })).not.toThrow();
  });

  it('read the clinic’s room once, as a whole number of megabytes, and stop the start on anything else rather than fall back to the default unseen', () => {
    expect(backboneClinicBytes({})).toBe(51_200 * 1024 * 1024);
    expect(backboneClinicBytes({ SPINE_BACKBONE_CLINIC_MB: '30000' })).toBe(30_000 * 1024 * 1024);
    for (const raw of ['50GB', '0', '-5', '1.5', '104857601']) {
      expect(() => loadConfig({ ...valid, SPINE_BACKBONE_CLINIC_MB: raw }), raw).toThrow(/SPINE_BACKBONE_CLINIC_MB is ".*"; needs an integer 1-104857600/);
    }
    expect(() => loadConfig({ ...valid, SPINE_BACKBONE_CLINIC_MB: '30000' })).not.toThrow();
  });
});
