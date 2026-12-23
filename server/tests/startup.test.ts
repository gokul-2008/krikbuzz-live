import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as db from '../src/config/db.js';
import { env } from '../src/config/env.js';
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
});
