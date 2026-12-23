import mongoose from 'mongoose';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { requireAuth, requireRole } from '../src/middleware/auth.js';
import { User, type UserRole } from '../src/models/User.js';
import { hashPassword, signAuthToken } from '../src/utils/auth.js';

interface InMemoryUser {
  _id: mongoose.Types.ObjectId;
  name: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  createdAt: Date;
}

const users: InMemoryUser[] = [];

function setupTestApp() {
  const app = createApp();

  app.get('/api/test/me', requireAuth, (req, res) => {
    res.status(200).json({ user: req.user });
  });

  app.post('/api/test/admin-only', requireAuth, requireRole('ADMIN'), (req, res) => {
    res.status(200).json({ ok: true, user: req.user });
  });

  return app;
}

describe('Auth API and Middleware', () => {
  const app = setupTestApp();

  beforeAll(() => {
    env.JWT_SECRET = 'test-only-super-secret-jwt-key-32-chars';
  });

  beforeEach(() => {
    users.length = 0;
    vi.restoreAllMocks();

    vi.spyOn(User, 'findOne').mockImplementation((async (query: { email?: string }) => {
      const normalized = query.email?.toLowerCase().trim();
      return users.find((u) => u.email === normalized) ?? null;
    }) as never);

    vi.spyOn(User, 'create').mockImplementation((async (doc: {
      name: string;
      email: string;
      passwordHash: string;
      role?: UserRole;
    }) => {
      const normalized = doc.email.toLowerCase().trim();
      if (users.some((u) => u.email === normalized)) {
        const dupError = Object.assign(new Error('E11000 duplicate key error'), { code: 11000 });
        throw dupError;
      }

      const created: InMemoryUser = {
        _id: new mongoose.Types.ObjectId(),
        name: doc.name,
        email: normalized,
        passwordHash: doc.passwordHash,
        role: doc.role ?? 'FAN',
        createdAt: new Date(),
      };
      users.push(created);
      return created;
    }) as never);
  });

  it('signs up a new fan user, hashes password, and omits passwordHash', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      name: 'Gokul Fan',
      email: 'Gokul@Example.com',
      password: 'Password123!',
    });

    expect(res.status).toBe(201);
    expect(typeof res.body.token).toBe('string');
    expect(res.body.user).toMatchObject({
      name: 'Gokul Fan',
      email: 'gokul@example.com',
      role: 'FAN',
    });
    expect(res.body.user.id).toBeTruthy();
    expect(res.body.user.passwordHash).toBeUndefined();
    expect(users[0]?.passwordHash).not.toBe('Password123!');
    expect(users[0]?.passwordHash.startsWith('$2')).toBe(true);
  });

  it('ignores client-supplied ADMIN role during public signup', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      name: 'Escalation Attempt',
      email: 'attacker@example.com',
      password: 'Password123!',
      role: 'ADMIN',
    });

    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('FAN');
    expect(users[0]?.role).toBe('FAN');
  });

  it('returns 409 when signing up with an existing email', async () => {
    await request(app).post('/api/auth/signup').send({
      name: 'First User',
      email: 'dup@example.com',
      password: 'Password123!',
    });

    const duplicateRes = await request(app).post('/api/auth/signup').send({
      name: 'Second User',
      email: 'DUP@example.com',
      password: 'Password123!',
    });

    expect(duplicateRes.status).toBe(409);
    expect(duplicateRes.body).toEqual({ error: 'Email is already registered' });
  });

  it('returns 400 for invalid signup input', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      name: 'A',
      email: 'not-an-email',
      password: 'short',
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Validation failed');
    expect(res.body.details).toBeDefined();
  });

  it('logs in an existing user with valid credentials', async () => {
    const passwordHash = await hashPassword('SecretPass123!');
    users.push({
      _id: new mongoose.Types.ObjectId(),
      name: 'Valid User',
      email: 'valid@example.com',
      passwordHash,
      role: 'FAN',
      createdAt: new Date(),
    });

    const res = await request(app).post('/api/auth/login').send({
      email: 'VALID@example.com',
      password: 'SecretPass123!',
    });

    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe('string');
    expect(res.body.user).toMatchObject({
      name: 'Valid User',
      email: 'valid@example.com',
      role: 'FAN',
    });
    expect(res.body.user.passwordHash).toBeUndefined();
  });

  it('returns 401 for wrong password or unknown email', async () => {
    const passwordHash = await hashPassword('SecretPass123!');
    users.push({
      _id: new mongoose.Types.ObjectId(),
      name: 'Valid User',
      email: 'valid@example.com',
      passwordHash,
      role: 'FAN',
      createdAt: new Date(),
    });

    const badPassRes = await request(app).post('/api/auth/login').send({
      email: 'valid@example.com',
      password: 'WrongPassword!',
    });
    expect(badPassRes.status).toBe(401);
    expect(badPassRes.body).toEqual({ error: 'Invalid email or password' });

    const unknownRes = await request(app).post('/api/auth/login').send({
      email: 'nobody@example.com',
      password: 'SecretPass123!',
    });
    expect(unknownRes.status).toBe(401);
    expect(unknownRes.body).toEqual({ error: 'Invalid email or password' });
  });

  it('protects routes with requireAuth and enforces role authorization with requireRole', async () => {
    const noAuthRes = await request(app).get('/api/test/me');
    expect(noAuthRes.status).toBe(401);

    const badTokenRes = await request(app)
      .get('/api/test/me')
      .set('Authorization', 'Bearer invalid.jwt.token');
    expect(badTokenRes.status).toBe(401);

    const fanToken = signAuthToken({ sub: 'user-1', role: 'FAN' });
    const fanMeRes = await request(app)
      .get('/api/test/me')
      .set('Authorization', `Bearer ${fanToken}`);
    expect(fanMeRes.status).toBe(200);
    expect(fanMeRes.body.user).toEqual({ id: 'user-1', role: 'FAN' });

    const fanAdminRes = await request(app)
      .post('/api/test/admin-only')
      .set('Authorization', `Bearer ${fanToken}`);
    expect(fanAdminRes.status).toBe(403);
    expect(fanAdminRes.body).toEqual({ error: 'Forbidden: insufficient permissions' });

    const adminToken = signAuthToken({ sub: 'admin-1', role: 'ADMIN' });
    const adminRes = await request(app)
      .post('/api/test/admin-only')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminRes.status).toBe(200);
    expect(adminRes.body).toEqual({ ok: true, user: { id: 'admin-1', role: 'ADMIN' } });
  });

  it('returns a safe 500 error without leaking internal database errors', async () => {
    vi.spyOn(User, 'findOne').mockRejectedValueOnce(new Error('MongoServerError: internal topology detail'));

    const res = await request(app).post('/api/auth/login').send({
      email: 'valid@example.com',
      password: 'SecretPass123!',
    });

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Internal server error' });
  });

  it('excludes passwordHash and __v when serializing a User document to JSON', () => {
    const userDoc = new User({
      name: 'Serialized Fan',
      email: 'Serialize@Example.com',
      passwordHash: '$2b$12$hashedpasswordvalue',
      role: 'FAN',
    });

    const json = userDoc.toJSON() as Record<string, unknown>;

    expect(json.name).toBe('Serialized Fan');
    expect(json.email).toBe('serialize@example.com');
    expect(json.role).toBe('FAN');
    expect(json.passwordHash).toBeUndefined();
    expect(json.__v).toBeUndefined();
  });
});
