import { logger } from '../config/logger.js';
import type { InterlockService } from './interlockService.js';

export class InterlockTimerLoop {
  private timer: ReturnType<typeof setInterval> | null = null;
  private isRunningTick = false;

  constructor(
    private readonly service: InterlockService,
    private readonly intervalMs: number,
  ) {}

  start(): void {
    if (this.timer) {
      return;
    }

    this.timer = setInterval(() => {
      if (this.isRunningTick) {
        return;
      }
      this.isRunningTick = true;
      void this.service
        .tickAllJunctions()
        .catch((error: unknown) => {
          logger.error('Timer loop tick failed', {
            error: error instanceof Error ? error.message : String(error),
          });
        })
        .finally(() => {
          this.isRunningTick = false;
        });
    }, this.intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
