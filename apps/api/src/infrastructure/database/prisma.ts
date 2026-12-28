import { PrismaClient, type Prisma } from '@prisma/client';

export const prisma = new PrismaClient();

/** The client or an open transaction: repositories accept either, so callers decide the transaction. */
export type Db = Prisma.TransactionClient | PrismaClient;

export interface TransactionOptions {
  /** Milliseconds before the transaction is rolled back (Prisma's default is 5 s). */
  timeout?: number;
  /** Milliseconds to wait for a connection to start it (Prisma's default is 2 s). */
  maxWait?: number;
}

/** Runs the work in one database transaction (unit of work). */
export function inTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>, options?: TransactionOptions): Promise<T> {
  return prisma.$transaction(work, options);
}

export type Transaction = typeof inTransaction;
