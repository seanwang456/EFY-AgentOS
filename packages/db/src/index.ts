import { PrismaClient } from '@prisma/client';

declare global {
  // eslint-disable-next-line no-var
  var __efyPrisma: PrismaClient | undefined;
}

export const prisma: PrismaClient =
  globalThis.__efyPrisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });

if (process.env.NODE_ENV !== 'production') {
  globalThis.__efyPrisma = prisma;
}

export * from '@prisma/client';
