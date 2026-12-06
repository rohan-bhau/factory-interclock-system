import { logger } from '../config/logger.js';
import type { JunctionRepository } from '../persistence/junctionRepository.js';
import type { InterlockService } from './interlockService.js';

export interface RecoveryReportItem {
  junctionId: string;
  code: string;
  action: 'RECONCILED_ALL_RED' | 'PRESERVED_CLEAN_STATE';
  reason: string;
}

export class CrashRecoveryService {
  constructor(
    private readonly repo: JunctionRepository,
    private readonly service: InterlockService,
  ) {}

  async recoverAllOnStartup(): Promise<RecoveryReportItem[]> {
    const junctions = await this.repo.listJunctions();
    const report: RecoveryReportItem[] = [];

    for (const junction of junctions) {
      const hasPendingCommand = junction.pendingCommandId !== null;
      const statesDiverged = junction.desiredPhase !== junction.actualPhase;
      const midTransition = junction.transitionStage !== 'IDLE';
      const alreadyDegraded =
        junction.mode === 'DEGRADED' || junction.controllerStatus !== 'ONLINE';

      if (hasPendingCommand || statesDiverged || midTransition || alreadyDegraded) {
        const reason =
          'Startup crash recovery: uncertain controller or mid-transition state reconciled via safe ALL_RED';
        await this.service.initiateSafeRecovery(junction.id, reason);
        logger.warn('Crash recovery initiated for junction', {
          junctionId: junction.id,
          code: junction.code,
          hasPendingCommand,
          statesDiverged,
          transitionStage: junction.transitionStage,
        });
        report.push({
          junctionId: junction.id,
          code: junction.code,
          action: 'RECONCILED_ALL_RED',
          reason,
        });
      } else {
        report.push({
          junctionId: junction.id,
          code: junction.code,
          action: 'PRESERVED_CLEAN_STATE',
          reason: 'Persisted junction state was clean and consistent',
        });
      }
    }

    return report;
  }
}
