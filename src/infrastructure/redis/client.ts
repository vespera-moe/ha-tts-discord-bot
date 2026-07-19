import { Redis, type RedisOptions } from 'ioredis';
import { config } from '../../shared/config.js';
import { logger } from '../../shared/logger.js';

function observe(client: Redis, name: string): Redis {
  client.on('error', (err) => logger.warn('redis connection error', { client: name, err: err.message }));
  client.on('reconnecting', (delay: number) => logger.warn('redis reconnecting', { client: name, delay }));
  client.on('ready', () => logger.info('redis connection ready', { client: name }));
  return client;
}

function redisOptions(): RedisOptions {
  return { maxRetriesPerRequest: null, enableReadyCheck: true };
}

function createClient(name: string): Redis {
  if (config.redisMode === 'sentinel') {
    if (config.redisSentinels.length === 0) {
      throw new Error('REDIS_SENTINELS is required when REDIS_MODE=sentinel');
    }
    const sentinels = config.redisSentinels.map((endpoint) => {
      const [host, port = '26379'] = endpoint.split(':');
      return { host, port: Number(port) };
    });
    return observe(new Redis({
      sentinels,
      name: config.redisMasterName,
      sentinelRetryStrategy: (attempt) => Math.min(attempt * 200, 2_000),
      ...redisOptions(),
    }), name);
  }
  return observe(new Redis(config.redisUrl, redisOptions()), name);
}

/** 공유 Redis 클라이언트 (명령용). */
export const redis = createClient('command');

/** 구독 또는 blocking read 전용 연결 (일반 명령 연결과 분리해야 함). */
export function createSubscriber(): Redis {
  return createClient('subscriber');
}

export async function closeRedis(): Promise<void> {
  await redis.quit().catch(() => {});
}