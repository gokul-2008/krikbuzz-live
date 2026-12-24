import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { connectDatabase, disconnectDatabase } from '../config/db.js';
import { User, type UserRole } from '../models/User.js';
import { hashPassword } from '../utils/auth.js';

const adminEnvSchema = z.object({
  ADMIN_EMAIL: z
    .string({ error: 'ADMIN_EMAIL environment variable is required' })
    .trim()
    .toLowerCase()
    .email('ADMIN_EMAIL must be a valid email address'),
  ADMIN_PASSWORD: z
    .string({ error: 'ADMIN_PASSWORD environment variable is required' })
    .min(8, 'ADMIN_PASSWORD must be at least 8 characters')
    .max(128, 'ADMIN_PASSWORD must be at most 128 characters'),
  ADMIN_NAME: z
    .string()
    .trim()
    .min(2, 'ADMIN_NAME must be at least 2 characters')
    .max(80, 'ADMIN_NAME must be at most 80 characters')
    .default('Admin'),
  ADMIN_PROMOTE_EXISTING: z.string().optional(),
  ADMIN_RESET_PASSWORD: z.string().optional(),
});

export class SeedAdminError extends Error {
  readonly isSafeUserMessage: boolean;

  constructor(message: string, isSafeUserMessage = true) {
    super(message);
    this.name = 'SeedAdminError';
    this.isSafeUserMessage = isSafeUserMessage;
  }
}

export interface SeedAdminResult {
  outcome: 'created' | 'promoted' | 'unchanged' | 'password_reset';
  email: string;
  role: UserRole;
}

export async function seedAdmin(
  sourceEnv: NodeJS.ProcessEnv = process.env,
): Promise<SeedAdminResult> {
  const parsed = adminEnvSchema.safeParse({
    ADMIN_EMAIL: sourceEnv.ADMIN_EMAIL,
    ADMIN_PASSWORD: sourceEnv.ADMIN_PASSWORD,
    ADMIN_NAME: sourceEnv.ADMIN_NAME && sourceEnv.ADMIN_NAME.trim().length > 0
      ? sourceEnv.ADMIN_NAME
      : undefined,
    ADMIN_PROMOTE_EXISTING: sourceEnv.ADMIN_PROMOTE_EXISTING,
    ADMIN_RESET_PASSWORD: sourceEnv.ADMIN_RESET_PASSWORD,
  });

  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    throw new SeedAdminError(firstIssue?.message ?? 'Invalid admin provisioning environment variables');
  }

  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password, ADMIN_NAME: name } = parsed.data;
  const allowPromote = parsed.data.ADMIN_PROMOTE_EXISTING === 'true';
  const allowPasswordReset = parsed.data.ADMIN_RESET_PASSWORD === 'true';

  await connectDatabase();
  try {
    await User.init();

    const existingUser = await User.findOne({ email });
    if (!existingUser) {
      const passwordHash = await hashPassword(password);
      await User.create({
        name,
        email,
        passwordHash,
        role: 'ADMIN',
      });

      return {
        outcome: 'created',
        email,
        role: 'ADMIN',
      };
    }

    if (existingUser.role === 'ADMIN') {
      if (!allowPasswordReset) {
        return {
          outcome: 'unchanged',
          email,
          role: 'ADMIN',
        };
      }

      existingUser.passwordHash = await hashPassword(password);
      await existingUser.save();

      return {
        outcome: 'password_reset',
        email,
        role: 'ADMIN',
      };
    }

    if (!allowPromote) {
      throw new SeedAdminError(
        'Existing FAN account found for ADMIN_EMAIL. Set ADMIN_PROMOTE_EXISTING=true to authorize promotion.',
      );
    }

    existingUser.role = 'ADMIN';
    await existingUser.save();

    return {
      outcome: 'promoted',
      email,
      role: 'ADMIN',
    };
  } finally {
    await disconnectDatabase();
  }
}

export async function runSeedAdminCli(
  sourceEnv: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  try {
    const result = await seedAdmin(sourceEnv);
    if (result.outcome === 'created') {
      console.log(`Admin account created for ${result.email}.`);
    } else if (result.outcome === 'promoted') {
      console.log(`Existing user ${result.email} promoted to ADMIN (existing password preserved).`);
    } else if (result.outcome === 'password_reset') {
      console.log(`Password reset for existing ADMIN ${result.email}.`);
    } else {
      console.log(`User ${result.email} is already an ADMIN; no changes needed.`);
    }
    return 0;
  } catch (error) {
    if (error instanceof SeedAdminError && error.isSafeUserMessage) {
      console.error(`Admin provisioning aborted: ${error.message}`);
    } else {
      console.error('Admin provisioning failed due to a database or configuration error.');
    }
    return 1;
  }
}

const isMainModule =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  void runSeedAdminCli().then((code) => {
    process.exit(code);
  });
}
