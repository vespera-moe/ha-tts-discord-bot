import { hostname } from 'node:os';
import { logger } from '../../shared/logger.js';
import type { ProcessTtsUseCase } from '../../application/usecases/ProcessTtsUseCase.js';

/**
 * 워커 프레젠터.
 * ProcessTtsUseCase를 실행하고 종료 신호를 처리한다.
 */
export class WorkerPresenter {
  private stopFn: (() => void) | null = null;

  constructor(private readonly processUseCase: ProcessTtsUseCase) {}

  async start(): Promise<void> {
    const consumer = `${hostname()}-${process.pid}`;
    this.stopFn = () => this.processUseCase.stop();

    const shutdown = (sig: string) => {
      logger.info(`received ${sig}, shutting down worker`);
      this.processUseCase.stop();
    };
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));

    await this.processUseCase.run();
  }

  stop(): void {
    this.stopFn?.();
  }
}