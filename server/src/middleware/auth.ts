import type { NextFunction, Request, Response } from 'express';
import mongoose from 'mongoose';
import { User, type UserRole } from '../models/User.js';
import { verifyAuthToken } from '../utils/auth.js';

export interface AuthenticatedUser {
  id: string;
  role: UserRole;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  try {
    const payload = verifyAuthToken(token);
    req.user = {
      id: payload.sub,
      role: payload.role,
    };
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: 'Forbidden: insufficient permissions' });
      return;
    }

    next();
  };
}

export function requireFreshRole(...allowedRoles: UserRole[]) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    if (!mongoose.isValidObjectId(req.user.id)) {
      res.status(401).json({ error: 'Invalid or expired token' });
      return;
    }

    try {
      const dbUser = await User.findById(req.user.id).select('role').lean();
      if (!dbUser) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }

      req.user.role = dbUser.role;
      if (!allowedRoles.includes(dbUser.role)) {
        res.status(403).json({ error: 'Forbidden: insufficient permissions' });
        return;
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}
