import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { PlcControllerAdapter } from './controller/plcAdapter.js';
import { CrashRecoveryService } from './engine/crashRecovery.js';
import { InterlockService } from './engine/interlockService.js';
import { JunctionActorManager } from './engine/junctionActor.js';
import { InterlockTimerLoop } from './engine/timerLoop.js';
import { JunctionRepository } from './persistence/junctionRepository.js';
import { disconnectPrisma, getPrismaClient } from './persistence/prisma.js';

async function bootstrap(): Promise<void> {
  const prisma = getPrismaClient();
  const repo = new JunctionRepository(prisma);
  const actors = new JunctionActorManager();
  const plc = new PlcControllerAdapter({
    autoAck: env.CONTROLLER_AUTO_ACK,
    autoAckDelayMs: env.CONTROLLER_AUTO_ACK_DELAY_MS,
  });

  const service = new InterlockService(repo, actors, plc, {
    timing: {
      yellowDurationMs: env.YELLOW_DURATION_MS,
      allRedDurationMs: env.ALL_RED_DURATION_MS,
      manualOverrideDurationMs: env.MANUAL_OVERRIDE_DURATION_MS,
    },
    commandTimeoutMs: env.CONTROLLER_COMMAND_TIMEOUT_MS,
  });

  const recovery = new CrashRecoveryService(repo, service);
  const recoveryReport = await recovery.recoverAllOnStartup();
  logger.info('Startup crash recovery check completed', {
    checkedJunctions: recoveryReport.length,
    reconciled: recoveryReport.filter((item) => item.action === 'RECONCILED_ALL_RED').length,
  });

  const timerLoop = new InterlockTimerLoop(service, env.TIMER_TICK_INTERVAL_MS);
  timerLoop.start();

  const app = createApp({
    service,
    corsOrigin: env.CORS_ORIGIN,
  });

  const server = app.listen(env.PORT, () => {
    logger.info('Factory interlock backend listening', {
      port: env.PORT,
      environment: env.NODE_ENV,
      autoAck: env.CONTROLLER_AUTO_ACK,
    });
  });

  const shutdown = async (signal: string): Promise<void> => {
    logger.info('Shutting down backend', { signal });
    timerLoop.stop();
    plc.dispose();
    server.close(async () => {
      await disconnectPrisma();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

void bootstrap().catch((error: unknown) => {
  logger.error('Fatal startup error', {
    error: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
});
