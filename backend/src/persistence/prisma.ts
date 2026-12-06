import { PrismaClient } from '@prisma/client';

let sharedClient: PrismaClient | null = null;

export function getPrismaClient(): PrismaClient {
  if (!sharedClient) {
    sharedClient = new PrismaClient();
  }
  return sharedClient;
}

export async function disconnectPrisma(): Promise<void> {
  if (sharedClient) {
    await sharedClient.$disconnect();
    sharedClient = null;
  }
}
