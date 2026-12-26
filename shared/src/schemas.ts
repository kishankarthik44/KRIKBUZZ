import { z } from 'zod';

export const matchIdParamSchema = z.object({
  id: z.string().trim().min(1, 'Match ID is required').max(64),
});

export const sinceQuerySchema = z.object({
  since: z
    .preprocess(
      (val) => (val === undefined || val === '' ? '0' : val),
      z.string().regex(/^\d+$/, 'since must be a non-negative integer'),
    )
    .transform((val) => Number.parseInt(val, 10))
    .refine((n) => Number.isSafeInteger(n) && n >= 0, 'since must be a valid non-negative integer'),
});

export const wsQuerySchema = z.object({
  matchId: z.string().trim().min(1).max(64).default('demo'),
  since: z
    .string()
    .regex(/^\d+$/, 'since must be a non-negative integer')
    .transform((val) => Number.parseInt(val, 10))
    .refine((n) => Number.isSafeInteger(n) && n >= 0, 'since must be a valid non-negative integer')
    .optional(),
});

export const deliveryOutcomeSchema = z.enum([
  'DOT',
  'SINGLE',
  'DOUBLE',
  'TRIPLE',
  'FOUR',
  'SIX',
  'WICKET',
  'WIDE',
  'NO_BALL',
]);

export const healthResponseSchema = z.object({
  status: z.literal('ok'),
});

// Phase 2 — Auth Schemas
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('A valid email address is required')
  .max(254, 'Email address is too long');

export const signupBodySchema = z
  .object({
    email: emailSchema,
    password: z
      .string()
      .min(8, 'Password must be at least 8 characters')
      .max(128, 'Password must be at most 128 characters'),
    name: z
      .string()
      .trim()
      .min(2, 'Name must be at least 2 characters')
      .max(60, 'Name must be at most 60 characters'),
  })
  .strict();

export const loginBodySchema = z
  .object({
    email: emailSchema,
    password: z.string().min(1, 'Password is required').max(128),
  })
  .strict();

// Phase 2 — Admin Simulation Schema
export const simulateBodySchema = z
  .object({
    count: z.number().int().min(1).max(6).default(1),
  })
  .strict()
  .optional();

// Phase 2 — Prediction Schemas
export const predictionBucketSchema = z.enum(['0-5', '6-10', '11+']);

export const createPredictionBodySchema = z
  .object({
    innings: z.number().int().min(1).max(2),
    over: z.number().int().min(1).max(20),
    bucket: predictionBucketSchema,
  })
  .strict();

// Phase 2 — Chat Schemas
export const createChatBodySchema = z
  .object({
    text: z
      .string()
      .trim()
      .min(1, 'Message cannot be empty')
      .max(500, 'Message must be at most 500 characters'),
  })
  .strict();

export const chatHistoryQuerySchema = z.object({
  limit: z
    .preprocess(
      (val) => (val === undefined || val === '' ? '50' : val),
      z.string().regex(/^\d+$/, 'limit must be a positive integer'),
    )
    .transform((val) => Number.parseInt(val, 10))
    .refine((n) => n >= 1 && n <= 100, 'limit must be between 1 and 100'),
});

// Phase 3 — Ask the Match & Summaries Schemas
export const askMatchBodySchema = z
  .object({
    question: z
      .string()
      .trim()
      .min(2, 'Please enter a question about the match.')
      .max(300, 'Question must be at most 300 characters.'),
  })
  .strict();

export const summariesQuerySchema = z.object({
  limit: z
    .preprocess(
      (val) => (val === undefined || val === '' ? '10' : val),
      z.string().regex(/^\d+$/, 'limit must be a positive integer'),
    )
    .transform((val) => Number.parseInt(val, 10))
    .refine((n) => n >= 1 && n <= 20, 'limit must be between 1 and 20'),
});
