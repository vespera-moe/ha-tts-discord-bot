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
  private lease: RedisLease | undefined;

  constructor(
    private readonly createLease: () => RedisLease,
    private readonly createPresenter: () => ManagedPresenter,
    private readonly role: string,
  ) {}

  async start(): Promise<void> {
    while (this.running) {
      const lease = this.createLease();
      try {
        if (!await lease.acquire()) {
          await sleep(1_000);
          continue;
        }

        this.lease = lease;
        const presenter = this.createPresenter();
        this.active = presenter;
        lease.startRenewal(() => void this.stopActive());
        logger.info('active role started', { role: this.role });
        await presenter.start();
      } catch (error) {
        logger.error('active role failed', { role: this.role, error });
      } finally {
        await this.stopActive();
        await lease.release();
        this.lease = undefined;
      }

      if (this.running) await sleep(1_000);
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    await this.stopActive();
    await this.lease?.release();
  }

  private async stopActive(): Promise<void> {
    const presenter = this.active;
    this.active = undefined;
    await presenter?.stop().catch((error) => logger.warn('active role stop failed', { role: this.role, error }));
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
