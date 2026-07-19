import type Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { config } from '../../shared/config.js';
import { logger } from '../../shared/logger.js';

const RENEW_SCRIPT = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('PEXPIRE', KEYS[1], ARGV[2])
  end
  return 0
`;

const RELEASE_SCRIPT = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
  end
  return 0
`;

/** Redis TTL lease. Exactly one process may own a named active role. */
export class RedisLease {
  private readonly owner = randomUUID();
  private timer: NodeJS.Timeout | undefined;
  private held = false;

  constructor(private readonly redis: Redis, private readonly key: string) {}

  async acquire(): Promise<boolean> {
    const result = await this.redis.set(this.key, this.owner, 'PX', config.leaderLeaseMs, 'NX');
    this.held = result === 'OK';
    if (this.held) logger.info('leader lease acquired', { key: this.key });
    return this.held;
  }

  startRenewal(onLost: () => void): void {
    this.timer = setInterval(() => {
      void this.renew().then((renewed) => {
        if (!renewed && this.held) {
          this.held = false;
          logger.warn('leader lease lost', { key: this.key });
          onLost();
        }
      }).catch(() => {});
    }, config.leaderRenewMs);
  }

  private async renew(): Promise<boolean> {
    const result = await this.redis.eval(RENEW_SCRIPT, 1, this.key, this.owner, String(config.leaderLeaseMs));
    return Number(result) === 1;
  }

  async release(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.redis.eval(RELEASE_SCRIPT, 1, this.key, this.owner).catch(() => {});
    this.held = false;
  }
}