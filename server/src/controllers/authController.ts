import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { toSafeUser, User } from '../models/User.js';
import { hashPassword, signAuthToken, verifyPassword } from '../utils/auth.js';

const signupSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Name must be at least 2 characters')
    .max(80, 'Name must be at most 80 characters'),
  email: z.string().trim().toLowerCase().email('Please provide a valid email address'),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128, 'Password must be at most 128 characters'),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Please provide a valid email address'),
  password: z
    .string()
    .min(1, 'Password is required')
    .max(128, 'Password must be at most 128 characters'),
});

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  );
}

export async function signup(req: Request, res: Response, next: NextFunction): Promise<void> {
  const parsed = signupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'Validation failed',
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  const { name, email, password } = parsed.data;

  try {
    const existingUser = await User.findOne({ email });
    if (existingUser) {
      res.status(409).json({ error: 'Email is already registered' });
      return;
    }

    const passwordHash = await hashPassword(password);
    // Public signup always assigns the FAN role; any client-supplied role is ignored.
    const user = await User.create({
      name,
      email,
      passwordHash,
      role: 'FAN',
    });

    const token = signAuthToken({
      sub: user._id.toString(),
      role: user.role,
    });

    res.status(201).json({
      token,
      user: toSafeUser(user),
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      res.status(409).json({ error: 'Email is already registered' });
      return;
    }
    next(error);
  }
}

export async function login(req: Request, res: Response, next: NextFunction): Promise<void> {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'Validation failed',
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  const { email, password } = parsed.data;

  try {
    const user = await User.findOne({ email });
    if (!user) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const passwordMatches = await verifyPassword(password, user.passwordHash);
    if (!passwordMatches) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const token = signAuthToken({
      sub: user._id.toString(),
      role: user.role,
    });

    res.status(200).json({
      token,
      user: toSafeUser(user),
    });
  } catch (error) {
    next(error);
  }
}
