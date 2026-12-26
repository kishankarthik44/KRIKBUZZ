import type { NextFunction, Request, Response } from 'express';
import type { PrismaClient } from '@prisma/client';
import type { AuthUser } from '../../../shared/src/types.js';
import { toPublicUser, verifyAccessToken } from '../services/authService.js';

export interface AuthenticatedRequest extends Request {
  authUser?: AuthUser;
}

export function createRequireAuth(prisma: PrismaClient, jwtSecret: string) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({
        error: 'UNAUTHORIZED',
        message: 'Authentication required. Provide a valid Bearer token.',
      });
      return;
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      res.status(401).json({
        error: 'UNAUTHORIZED',
        message: 'Bearer token is empty.',
      });
      return;
    }

    const payload = verifyAccessToken(token, jwtSecret);
    if (!payload) {
      res.status(401).json({
        error: 'INVALID_TOKEN',
        message: 'Token is invalid or has expired.',
      });
      return;
    }

    // Read authoritative server-side user & role from PostgreSQL on every protected request.
    const userRow = await prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        email: true,
        displayName: true,
        role: true,
        createdAt: true,
      },
    });

    if (!userRow) {
      res.status(401).json({
        error: 'UNAUTHORIZED',
        message: 'User account no longer exists.',
      });
      return;
    }

    req.authUser = toPublicUser(userRow);
    next();
  };
}

export function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): void {
  if (!req.authUser) {
    res.status(401).json({
      error: 'UNAUTHORIZED',
      message: 'Authentication required.',
    });
    return;
  }

  if (req.authUser.role !== 'admin') {
    res.status(403).json({
      error: 'FORBIDDEN',
      message: 'Admin privileges are required for this action.',
    });
    return;
  }

  next();
}
