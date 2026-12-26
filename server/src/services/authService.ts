import bcrypt from 'bcryptjs';
import jwt, { type SignOptions } from 'jsonwebtoken';
import type { User } from '@prisma/client';
import type { AuthUser, UserRole } from '../../../shared/src/types.js';

const BCRYPT_ROUNDS = 10;

export interface JwtTokenPayload {
  sub: string;
  email: string;
  role: UserRole;
  iat?: number;
  exp?: number;
}

export function normalizeRole(rawRole: string): UserRole {
  return rawRole === 'admin' ? 'admin' : 'fan';
}

export function toPublicUser(user: Pick<User, 'id' | 'email' | 'displayName' | 'role' | 'createdAt'>): AuthUser {
  return {
    id: user.id,
    email: user.email,
    name: user.displayName,
    role: normalizeRole(user.role),
    createdAt: user.createdAt.toISOString(),
  };
}

export async function hashPassword(plainPassword: string): Promise<string> {
  return bcrypt.hash(plainPassword, BCRYPT_ROUNDS);
}

export async function verifyPassword(plainPassword: string, passwordHash: string): Promise<boolean> {
  return bcrypt.compare(plainPassword, passwordHash);
}

export function signAccessToken(
  user: Pick<AuthUser, 'id' | 'email' | 'role'>,
  jwtSecret: string,
  expiresIn: string = '7d',
): string {
  const payload: JwtTokenPayload = {
    sub: user.id,
    email: user.email,
    role: user.role,
  };
  return jwt.sign(payload, jwtSecret, {
    expiresIn: expiresIn as SignOptions['expiresIn'],
  });
}

export function verifyAccessToken(token: string, jwtSecret: string): JwtTokenPayload | null {
  try {
    const decoded = jwt.verify(token, jwtSecret);
    if (typeof decoded !== 'object' || decoded === null) {
      return null;
    }
    const { sub, email, role } = decoded as Record<string, unknown>;
    if (typeof sub !== 'string' || typeof email !== 'string') {
      return null;
    }
    if (role !== 'fan' && role !== 'admin') {
      return null;
    }
    return {
      sub,
      email,
      role,
    };
  } catch {
    return null;
  }
}
