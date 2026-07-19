import { logger } from '../../shared/logger.js';
import { RedisLease } from '../../infrastructure/redis/RedisLease.js';

export interface ManagedPresenter {
  start(): Promise<void>;
  stop(): Promise<void>;
}

/** Active-standby wrapper. Only the Redis lease owner starts the wrapped service. */
export class LeaderPresenter implements ManagedPresenter {
  private running = true;
  private active: ManagedPresenter | undefined;
  private activeGeneration = 0;
  private activeShutdown: Promise<void> | undefined;
  private lease: RedisLease | undefined;

  constructor(
    private readonly createLease: () => RedisLease,
    private readonly createPresenter: () => ManagedPresenter,
    private readonly role: string,
  ) {}

  async start(): Promise<void> {
    while (this.running) {
      await this.activeShutdown;
      if (!this.running) break;
      const lease = this.createLease();
      try {
        if (!await lease.acquire()) {
          await sleep(1_000);
          continue;
        }

        this.lease = lease;
        const presenter = this.createPresenter();
        this.active = presenter;
        const generation = ++this.activeGeneration;
        lease.startRenewal(() => this.stopActive(generation));
        logger.info('active role started', { role: this.role });
        await presenter.start();
      } catch (error) {
        logger.error('active role failed', { role: this.role, error });
      } finally {
        await this.stopActive(this.activeGeneration);
        await lease.release();
        if (this.lease === lease) this.lease = undefined;
      }

      if (this.running) await sleep(1_000);
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    await this.stopActive();
    await this.lease?.release();
  }

  private stopActive(generation = this.activeGeneration): Promise<void> {
    if (!this.active || generation !== this.activeGeneration) {
      return this.activeShutdown ?? Promise.resolve();
    }
    if (this.activeShutdown) return this.activeShutdown;

    const presenter = this.active;
    const shutdown = (async () => {
      await presenter.stop().catch((error) => logger.warn('active role stop failed', { role: this.role, error }));
    })().finally(() => {
      if (this.active === presenter && this.activeGeneration === generation) this.active = undefined;
      if (this.activeShutdown === shutdown) this.activeShutdown = undefined;
    });
    this.activeShutdown = shutdown;
    return shutdown;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
