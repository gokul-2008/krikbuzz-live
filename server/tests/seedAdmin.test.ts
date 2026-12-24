import { afterEach, describe, expect, it, vi } from 'vitest';
import * as db from '../src/config/db.js';
import { User } from '../src/models/User.js';
import { runSeedAdminCli, seedAdmin, SeedAdminError } from '../src/scripts/seedAdmin.js';
import * as authUtils from '../src/utils/auth.js';

describe('seedAdmin CLI', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('creates a new ADMIN user with bcrypt-hashed password when email does not exist', async () => {
    const connectSpy = vi.spyOn(db, 'connectDatabase').mockResolvedValue();
    const disconnectSpy = vi.spyOn(db, 'disconnectDatabase').mockResolvedValue();
    vi.spyOn(User, 'init').mockResolvedValue([] as never);
    vi.spyOn(User, 'findOne').mockResolvedValue(null);
    const hashSpy = vi.spyOn(authUtils, 'hashPassword').mockResolvedValue('hashed-admin-pw');
    const createSpy = vi.spyOn(User, 'create').mockResolvedValue({
      email: 'admin@krikbuzz.test',
      role: 'ADMIN',
    } as never);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const exitCode = await runSeedAdminCli({
      ADMIN_EMAIL: '  Admin@Krikbuzz.Test  ',
      ADMIN_PASSWORD: 'StrongTestPassword123!',
      ADMIN_NAME: 'Match Admin',
    });

    expect(exitCode).toBe(0);
    expect(connectSpy).toHaveBeenCalledTimes(1);
    expect(hashSpy).toHaveBeenCalledWith('StrongTestPassword123!');
    expect(createSpy).toHaveBeenCalledWith({
      name: 'Match Admin',
      email: 'admin@krikbuzz.test',
      passwordHash: 'hashed-admin-pw',
      role: 'ADMIN',
    });
    expect(disconnectSpy).toHaveBeenCalledTimes(1);

    const logged = logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(logged).toContain('admin@krikbuzz.test');
    expect(logged).not.toContain('StrongTestPassword123!');
    expect(logged).not.toContain('hashed-admin-pw');
  });

  it('is idempotent when user is already ADMIN and does not overwrite password', async () => {
    vi.spyOn(db, 'connectDatabase').mockResolvedValue();
    const disconnectSpy = vi.spyOn(db, 'disconnectDatabase').mockResolvedValue();
    vi.spyOn(User, 'init').mockResolvedValue([] as never);
    const saveMock = vi.fn();
    vi.spyOn(User, 'findOne').mockResolvedValue({
      email: 'admin@krikbuzz.test',
      role: 'ADMIN',
      passwordHash: 'existing-hash',
      save: saveMock,
    } as never);
    const hashSpy = vi.spyOn(authUtils, 'hashPassword');
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const exitCode = await runSeedAdminCli({
      ADMIN_EMAIL: 'admin@krikbuzz.test',
      ADMIN_PASSWORD: 'StrongTestPassword123!',
    });

    expect(exitCode).toBe(0);
    expect(hashSpy).not.toHaveBeenCalled();
    expect(saveMock).not.toHaveBeenCalled();
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith(
      'User admin@krikbuzz.test is already an ADMIN; no changes needed.',
    );
  });

  it('refuses to promote an existing FAN user by default', async () => {
    vi.spyOn(db, 'connectDatabase').mockResolvedValue();
    const disconnectSpy = vi.spyOn(db, 'disconnectDatabase').mockResolvedValue();
    vi.spyOn(User, 'init').mockResolvedValue([] as never);
    const saveMock = vi.fn();
    vi.spyOn(User, 'findOne').mockResolvedValue({
      email: 'fan@krikbuzz.test',
      role: 'FAN',
      passwordHash: 'existing-fan-hash',
      save: saveMock,
    } as never);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const exitCode = await runSeedAdminCli({
      ADMIN_EMAIL: 'fan@krikbuzz.test',
      ADMIN_PASSWORD: 'StrongTestPassword123!',
    });

    expect(exitCode).toBe(1);
    expect(saveMock).not.toHaveBeenCalled();
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(
      'Admin provisioning aborted: Existing FAN account found for ADMIN_EMAIL. Set ADMIN_PROMOTE_EXISTING=true to authorize promotion.',
    );
  });

  it('promotes an existing FAN user when ADMIN_PROMOTE_EXISTING=true without overwriting password', async () => {
    vi.spyOn(db, 'connectDatabase').mockResolvedValue();
    const disconnectSpy = vi.spyOn(db, 'disconnectDatabase').mockResolvedValue();
    vi.spyOn(User, 'init').mockResolvedValue([] as never);
    const saveMock = vi.fn().mockResolvedValue(undefined);
    const existingDoc = {
      email: 'fan@krikbuzz.test',
      role: 'FAN',
      passwordHash: 'existing-fan-hash',
      save: saveMock,
    };
    vi.spyOn(User, 'findOne').mockResolvedValue(existingDoc as never);
    const hashSpy = vi.spyOn(authUtils, 'hashPassword');
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const exitCode = await runSeedAdminCli({
      ADMIN_EMAIL: 'fan@krikbuzz.test',
      ADMIN_PASSWORD: 'StrongTestPassword123!',
      ADMIN_PROMOTE_EXISTING: 'true',
    });

    expect(exitCode).toBe(0);
    expect(existingDoc.role).toBe('ADMIN');
    expect(existingDoc.passwordHash).toBe('existing-fan-hash');
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(hashSpy).not.toHaveBeenCalled();
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith(
      'Existing user fan@krikbuzz.test promoted to ADMIN (existing password preserved).',
    );
  });

  it('rejects invalid or missing credentials before connecting to the database', async () => {
    const connectSpy = vi.spyOn(db, 'connectDatabase').mockResolvedValue();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(
      seedAdmin({
        ADMIN_EMAIL: 'not-an-email',
        ADMIN_PASSWORD: 'StrongTestPassword123!',
      }),
    ).rejects.toThrow(SeedAdminError);

    const shortPwExit = await runSeedAdminCli({
      ADMIN_EMAIL: 'admin@krikbuzz.test',
      ADMIN_PASSWORD: 'short',
    });

    expect(shortPwExit).toBe(1);
    expect(connectSpy).not.toHaveBeenCalled();
    const loggedErrors = errorSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(loggedErrors).not.toContain('short');
    expect(loggedErrors).not.toContain('StrongTestPassword123!');
  });

  it('disconnects database and hides sensitive database details on database failure', async () => {
    vi.spyOn(db, 'connectDatabase').mockResolvedValue();
    const disconnectSpy = vi.spyOn(db, 'disconnectDatabase').mockResolvedValue();
    vi.spyOn(User, 'init').mockResolvedValue([] as never);
    vi.spyOn(User, 'findOne').mockRejectedValue(
      new Error('mongodb+srv://secretuser:secretpass@cluster.mongodb.net failure'),
    );
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const exitCode = await runSeedAdminCli({
      ADMIN_EMAIL: 'admin@krikbuzz.test',
      ADMIN_PASSWORD: 'StrongTestPassword123!',
    });

    expect(exitCode).toBe(1);
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(
      'Admin provisioning failed due to a database or configuration error.',
    );
    const loggedErrors = errorSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(loggedErrors).not.toContain('secretuser');
    expect(loggedErrors).not.toContain('secretpass');
    expect(loggedErrors).not.toContain('mongodb+srv://');
  });

  it('resets passwordHash in place for existing ADMIN when ADMIN_RESET_PASSWORD=true without changing role, email, or _id', async () => {
    vi.spyOn(db, 'connectDatabase').mockResolvedValue();
    const disconnectSpy = vi.spyOn(db, 'disconnectDatabase').mockResolvedValue();
    vi.spyOn(User, 'init').mockResolvedValue([] as never);
    const saveMock = vi.fn().mockResolvedValue(undefined);
    const existingAdmin = {
      _id: 'admin-object-id',
      email: 'admin@krikbuzz.test',
      role: 'ADMIN',
      passwordHash: 'old-admin-hash',
      save: saveMock,
    };
    vi.spyOn(User, 'findOne').mockResolvedValue(existingAdmin as never);
    const hashSpy = vi.spyOn(authUtils, 'hashPassword').mockResolvedValue('new-admin-hash');
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const exitCode = await runSeedAdminCli({
      ADMIN_EMAIL: 'admin@krikbuzz.test',
      ADMIN_PASSWORD: 'NewStrongAdminPassword123!',
      ADMIN_RESET_PASSWORD: 'true',
    });

    expect(exitCode).toBe(0);
    expect(hashSpy).toHaveBeenCalledWith('NewStrongAdminPassword123!');
    expect(existingAdmin._id).toBe('admin-object-id');
    expect(existingAdmin.email).toBe('admin@krikbuzz.test');
    expect(existingAdmin.role).toBe('ADMIN');
    expect(existingAdmin.passwordHash).toBe('new-admin-hash');
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(disconnectSpy).toHaveBeenCalledTimes(1);

    const logged = logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(logged).toBe('Password reset for existing ADMIN admin@krikbuzz.test.');
    expect(logged).not.toContain('NewStrongAdminPassword123!');
    expect(logged).not.toContain('new-admin-hash');
  });

  it('never resets or promotes a FAN account when ADMIN_RESET_PASSWORD=true', async () => {
    vi.spyOn(db, 'connectDatabase').mockResolvedValue();
    const disconnectSpy = vi.spyOn(db, 'disconnectDatabase').mockResolvedValue();
    vi.spyOn(User, 'init').mockResolvedValue([] as never);
    const saveMock = vi.fn();
    const existingFan = {
      email: 'fan@krikbuzz.test',
      role: 'FAN',
      passwordHash: 'existing-fan-hash',
      save: saveMock,
    };
    vi.spyOn(User, 'findOne').mockResolvedValue(existingFan as never);
    const hashSpy = vi.spyOn(authUtils, 'hashPassword');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const exitCode = await runSeedAdminCli({
      ADMIN_EMAIL: 'fan@krikbuzz.test',
      ADMIN_PASSWORD: 'NewStrongAdminPassword123!',
      ADMIN_RESET_PASSWORD: 'true',
    });

    expect(exitCode).toBe(1);
    expect(existingFan.role).toBe('FAN');
    expect(existingFan.passwordHash).toBe('existing-fan-hash');
    expect(hashSpy).not.toHaveBeenCalled();
    expect(saveMock).not.toHaveBeenCalled();
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalled();
  });
});
