import { Redis } from 'ioredis';
import { config } from '../../shared/config.js';
import { logger } from '../../shared/logger.js';

function observe(client: Redis, name: string): Redis {
  client.on('error', (err) => logger.warn('redis connection error', { client: name, err: err.message }));
  client.on('reconnecting', (delay: number) => logger.warn('redis reconnecting', { client: name, delay }));
  client.on('ready', () => logger.info('redis connection ready', { client: name }));
  return client;
}

/** 공유 Redis 클라이언트 (명령용). */
export const redis = observe(new Redis(config.redisUrl, {
  maxRetriesPerRequest: null,
  enableReadyCheck: true,
}), 'command');

/** 구독 또는 blocking read 전용 연결 (일반 명령 연결과 분리해야 함). */
export function createSubscriber(): Redis {
  return observe(new Redis(config.redisUrl, {
    maxRetriesPerRequest: null,
    lazyConnect: false,
  }), 'subscriber');
}

export async function closeRedis(): Promise<void> {
  await redis.quit().catch(() => {});
}