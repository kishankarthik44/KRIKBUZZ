import { Router } from 'express';
import { Prisma, type PrismaClient } from '@prisma/client';
import { loginBodySchema, signupBodySchema } from '../../../shared/src/schemas.js';
import type { AuthResponse } from '../../../shared/src/types.js';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import {
  createIpRateLimitMiddleware,
  RollingWindowRateLimiter,
} from '../middleware/rateLimiter.js';
import {
  hashPassword,
  signAccessToken,
  toPublicUser,
  verifyPassword,
} from '../services/authService.js';

export interface AuthRouterOptions {
  prisma: PrismaClient;
  jwtSecret: string;
  jwtExpiresIn: string;
  requireAuth: ReturnType<typeof import('../middleware/auth.js').createRequireAuth>;
  authRateLimiter: RollingWindowRateLimiter;
}

const PRIVILEGE_KEYS = ['role', 'roles', 'isAdmin', 'admin', 'permissions'] as const;

export function createAuthRouter(options: AuthRouterOptions): Router {
  const { prisma, jwtSecret, jwtExpiresIn, requireAuth, authRateLimiter } = options;
  const router = Router();

  const authRateLimit = createIpRateLimitMiddleware({
    limiter: authRateLimiter,
    errorCode: 'AUTH_RATE_LIMITED',
    message: 'Too many authentication attempts. Please wait and try again.',
  });

  router.post('/auth/signup', authRateLimit, async (req, res) => {
    const rawBody = req.body;

    // Explicitly reject any attempt to self-assign admin or role privileges on public signup.
    if (typeof rawBody === 'object' && rawBody !== null) {
      const record = rawBody as Record<string, unknown>;
      for (const key of PRIVILEGE_KEYS) {
        if (key in record && record[key] !== undefined) {
          res.status(403).json({
            error: 'PRIVILEGE_ESCALATION_FORBIDDEN',
            message: 'Public signup always creates a fan account; roles cannot be self-assigned.',
          });
          return;
        }
      }
    }

    const parsed = signupBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
      });
      return;
    }

    const { email, password, name } = parsed.data;

    const existing = await prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });

    if (existing) {
      res.status(409).json({
        error: 'EMAIL_ALREADY_EXISTS',
        message: 'An account with this email already exists.',
      });
      return;
    }

    const passwordHash = await hashPassword(password);

    try {
      const created = await prisma.user.create({
        data: {
          email,
          displayName: name,
          passwordHash,
          role: 'fan',
        },
        select: {
          id: true,
          email: true,
          displayName: true,
          role: true,
          createdAt: true,
        },
      });

      const user = toPublicUser(created);
      const token = signAccessToken(user, jwtSecret, jwtExpiresIn);
      const body: AuthResponse = { token, user };
      res.status(201).json(body);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        res.status(409).json({
          error: 'EMAIL_ALREADY_EXISTS',
          message: 'An account with this email already exists.',
        });
        return;
      }
      throw error;
    }
  });

  router.post('/auth/login', authRateLimit, async (req, res) => {
    const parsed = loginBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
      });
      return;
    }

    const { email, password } = parsed.data;
    const userRow = await prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        displayName: true,
        passwordHash: true,
        role: true,
        createdAt: true,
      },
    });

    if (!userRow) {
      res.status(401).json({
        error: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password.',
      });
      return;
    }

    const passwordMatches = await verifyPassword(password, userRow.passwordHash);
    if (!passwordMatches) {
      res.status(401).json({
        error: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password.',
      });
      return;
    }

    const user = toPublicUser(userRow);
    const token = signAccessToken(user, jwtSecret, jwtExpiresIn);
    const body: AuthResponse = { token, user };
    res.status(200).json(body);
  });

  router.get('/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.status(200).json({ user: req.authUser });
  });

  return router;
}
