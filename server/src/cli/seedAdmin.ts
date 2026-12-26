import 'dotenv/config';
import { z } from 'zod';
import { emailSchema } from '../../../shared/src/schemas.js';
import { createPrismaClient } from '../db/prisma.js';
import { hashPassword, toPublicUser } from '../services/authService.js';

const adminSeedSchema = z.object({
  email: emailSchema,
  password: z
    .string()
    .min(10, 'Admin password must be at least 10 characters')
    .max(128, 'Admin password is too long'),
  name: z.string().trim().min(2, 'Admin name must be at least 2 characters').max(60),
});

function parseCliArgs(argv: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg || !arg.startsWith('--')) continue;
    const eqIdx = arg.indexOf('=');
    if (eqIdx !== -1) {
      const key = arg.slice(2, eqIdx);
      const val = arg.slice(eqIdx + 1);
      result[key] = val;
    } else {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        result[key] = next;
        i += 1;
      }
    }
  }
  return result;
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const rawInput = {
    email: args.email ?? process.env.ADMIN_EMAIL ?? '',
    password: args.password ?? process.env.ADMIN_PASSWORD ?? '',
    name: args.name ?? process.env.ADMIN_NAME ?? 'Match Admin',
  };

  const parsed = adminSeedSchema.safeParse(rawInput);
  if (!parsed.success) {
    console.error('[admin:seed] Invalid or missing admin provisioning arguments.');
    console.error(
      'Usage: npm run admin:seed -- --email=admin@example.com --password=<min-10-chars> --name="Admin Name"',
    );
    console.error('   or: set ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME in the shell environment.');
    for (const issue of parsed.error.issues) {
      console.error(`  - ${issue.path.join('.')}: ${issue.message}`);
    }
    process.exit(1);
  }

  const prisma = createPrismaClient();
  await prisma.$connect();

  try {
    const passwordHash = await hashPassword(parsed.data.password);
    const adminRow = await prisma.user.upsert({
      where: { email: parsed.data.email },
      update: {
        displayName: parsed.data.name,
        passwordHash,
        role: 'admin',
      },
      create: {
        email: parsed.data.email,
        displayName: parsed.data.name,
        passwordHash,
        role: 'admin',
      },
      select: {
        id: true,
        email: true,
        displayName: true,
        role: true,
        createdAt: true,
      },
    });

    const user = toPublicUser(adminRow);
    console.log('[admin:seed] Admin account provisioned successfully:', JSON.stringify(user));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('[admin:seed] Fatal error:', err);
  process.exit(1);
});
