import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as db from '../src/config/db.js';
import { env, envSchema } from '../src/config/env.js';
import { startServer } from '../src/index.js';
import { Ball } from '../src/models/Ball.js';
import { Match } from '../src/models/Match.js';
import { User } from '../src/models/User.js';

describe('Server startup hardening', () => {
  const originalJwtSecret = env.JWT_SECRET;

  afterEach(() => {
    env.JWT_SECRET = originalJwtSecret;
    vi.restoreAllMocks();
  });

  it('refuses to start when JWT_SECRET is missing', async () => {
    env.JWT_SECRET = undefined;
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const dbSpy = vi.spyOn(db, 'connectDatabase').mockResolvedValue();
    const createServerSpy = vi.spyOn(http, 'createServer');

    const server = await startServer();

    expect(server).toBeUndefined();
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith(
      'JWT_SECRET is not configured. Set a strong secret in your root .env file.',
    );
    expect(dbSpy).not.toHaveBeenCalled();
    expect(createServerSpy).not.toHaveBeenCalled();
  });

  it('refuses to listen if User.init() fails after database connection', async () => {
    env.JWT_SECRET = 'test-only-super-secret-jwt-key-32-chars';
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(db, 'connectDatabase').mockResolvedValue();
    vi.spyOn(User, 'init').mockRejectedValueOnce(new Error('Index build failed'));
    const createServerSpy = vi.spyOn(http, 'createServer');

    const server = await startServer();

    expect(server).toBeUndefined();
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith('Index build failed');
    expect(createServerSpy).not.toHaveBeenCalled();
  });

  it('refuses to listen if Match.init() or Ball.init() fails', async () => {
    env.JWT_SECRET = 'test-only-super-secret-jwt-key-32-chars';
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(db, 'connectDatabase').mockResolvedValue();
    vi.spyOn(User, 'init').mockResolvedValue([] as never);
    vi.spyOn(Match, 'init').mockResolvedValue([] as never);
    vi.spyOn(Ball, 'init').mockRejectedValueOnce(new Error('Ball index init failed'));
    const createServerSpy = vi.spyOn(http, 'createServer');

    const server = await startServer();

    expect(server).toBeUndefined();
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith('Ball index init failed');
    expect(createServerSpy).not.toHaveBeenCalled();
  });

  it('accepts undefined, empty, and whitespace-only VAPID variables while preserving valid values', () => {
    const undefinedResult = envSchema.safeParse({});
    expect(undefinedResult.success).toBe(true);
    if (undefinedResult.success) {
      expect(undefinedResult.data.VAPID_PUBLIC_KEY).toBeUndefined();
      expect(undefinedResult.data.VAPID_PRIVATE_KEY).toBeUndefined();
      expect(undefinedResult.data.VAPID_SUBJECT).toBeUndefined();
    }

    const emptyResult = envSchema.safeParse({
      VAPID_PUBLIC_KEY: '',
      VAPID_PRIVATE_KEY: '',
      VAPID_SUBJECT: '',
    });
    expect(emptyResult.success).toBe(true);
    if (emptyResult.success) {
      expect(emptyResult.data.VAPID_PUBLIC_KEY).toBeUndefined();
      expect(emptyResult.data.VAPID_PRIVATE_KEY).toBeUndefined();
      expect(emptyResult.data.VAPID_SUBJECT).toBeUndefined();
    }

    const whitespaceResult = envSchema.safeParse({
      VAPID_PUBLIC_KEY: '   ',
      VAPID_PRIVATE_KEY: '\t\n ',
      VAPID_SUBJECT: '  ',
    });
    expect(whitespaceResult.success).toBe(true);
    if (whitespaceResult.success) {
      expect(whitespaceResult.data.VAPID_PUBLIC_KEY).toBeUndefined();
      expect(whitespaceResult.data.VAPID_PRIVATE_KEY).toBeUndefined();
      expect(whitespaceResult.data.VAPID_SUBJECT).toBeUndefined();
    }

    const validResult = envSchema.safeParse({
      VAPID_PUBLIC_KEY: 'BPublicKey123',
      VAPID_PRIVATE_KEY: 'PrivateKey123',
      VAPID_SUBJECT: 'mailto:admin@example.com',
    });
    expect(validResult.success).toBe(true);
    if (validResult.success) {
      expect(validResult.data.VAPID_PUBLIC_KEY).toBe('BPublicKey123');
      expect(validResult.data.VAPID_PRIVATE_KEY).toBe('PrivateKey123');
      expect(validResult.data.VAPID_SUBJECT).toBe('mailto:admin@example.com');
    }

    const invalidOtherResult = envSchema.safeParse({
      PORT: 'not-a-port',
      CLIENT_URL: 'not-a-url',
      JWT_SECRET: 'too-short',
    });
    expect(invalidOtherResult.success).toBe(false);
  });
});
