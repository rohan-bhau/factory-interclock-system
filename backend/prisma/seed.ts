import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const ALL_RED_SIGNALS = JSON.stringify({
  NORTH: 'RED',
  SOUTH: 'RED',
  EAST: 'RED',
  WEST: 'RED',
});

async function main(): Promise<void> {
  const existing = await prisma.junction.findUnique({
    where: { code: 'JUNCTION_A' },
  });

  if (existing) {
    process.stdout.write(`Junction A already exists (${existing.id})\n`);
    return;
  }

  const created = await prisma.junction.create({
    data: {
      code: 'JUNCTION_A',
      name: 'Junction A - Main Logistics Corridor',
      mode: 'AUTOMATIC',
      desiredPhase: 'ALL_RED',
      actualPhase: 'ALL_RED',
      desiredSignals: ALL_RED_SIGNALS,
      actualSignals: ALL_RED_SIGNALS,
      controllerStatus: 'ONLINE',
      transitionStage: 'IDLE',
      version: 1,
    },
  });

  await prisma.auditLog.create({
    data: {
      junctionId: created.id,
      eventType: 'JUNCTION_CREATED',
      mode: 'AUTOMATIC',
      result: 'ACCEPTED',
      details: JSON.stringify({
        code: created.code,
        name: created.name,
        source: 'seed',
      }),
    },
  });

  process.stdout.write(`Seeded Junction A (${created.id})\n`);
}

main()
  .catch((error: unknown) => {
    process.stderr.write(`Seed failed: ${String(error)}\n`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
