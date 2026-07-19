import type { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { config } from '../../shared/config.js';
import { logger } from '../../shared/logger.js';
import { luaIntegerResultSchema } from './schemas.js';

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
  private renewing = false;
  private lostNotified = false;
  private deadline = 0;

  constructor(private readonly redis: Redis, private readonly key: string) {}

  async acquire(): Promise<boolean> {
    const result = await this.redis.set(this.key, this.owner, 'PX', config.leaderLeaseMs, 'NX');
    this.held = result === 'OK';
    this.deadline = this.held ? Date.now() + config.leaderLeaseMs : 0;
    this.lostNotified = false;
    if (this.held) logger.info('leader lease acquired', { key: this.key });
    return this.held;
  }

  startRenewal(onLost: () => void | Promise<void>): void {
    if (this.timer) return;
    const lose = (error?: unknown) => {
      if (this.lostNotified) return;
      this.lostNotified = true;
      this.held = false;
      if (this.timer) clearInterval(this.timer);
      this.timer = undefined;
      logger.warn('leader lease lost or renewal uncertain', { key: this.key, error });
      void Promise.resolve(onLost()).catch((callbackError) => {
        logger.warn('leader lease loss callback failed', { key: this.key, error: callbackError });
      });
    };
    this.timer = setInterval(() => {
      if (!this.held || this.renewing || Date.now() >= this.deadline) return lose('renewal deadline reached');
      this.renewing = true;
      void this.renew().then((renewed) => {
        if (!renewed) lose('ownership changed');
        else this.deadline = Date.now() + config.leaderLeaseMs;
      }).catch(lose).finally(() => { this.renewing = false; });
    }, config.leaderRenewMs);
  }

  private async renew(): Promise<boolean> {
    const result = await this.redis.eval(RENEW_SCRIPT, 1, this.key, this.owner, String(config.leaderLeaseMs));
    return luaIntegerResultSchema.parse(result);
  }

  async release(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.lostNotified = true;
    await this.redis.eval(RELEASE_SCRIPT, 1, this.key, this.owner)
      .then((result) => { luaIntegerResultSchema.parse(result); })
      .catch(() => {});
    this.held = false;
  }
}