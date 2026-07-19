import test from 'node:test';
import assert from 'node:assert/strict';

test('documented defaults preserve claim idle above synthesis timeout', async () => {
  const { config } = await import('../src/shared/config.js');
  assert.ok(config.queueClaimIdleMs > config.melottsTimeoutMs);
  assert.ok(config.leaderRenewMs * 2 < config.leaderLeaseMs);
  assert.ok(config.queueMaxDeliveries >= 1);
});

test('exported config schema validates enums and transforms sentinels', async () => {
  const { envSchema } = await import('../src/shared/config.js');
  const parsed = envSchema.parse({
    REDIS_MODE: 'sentinel',
    REDIS_SENTINELS: 'redis-a:26379, redis-b:26380',
    TTS_ENGINE: 'gtts',
  });
  assert.deepEqual(parsed.REDIS_SENTINELS, [
    { host: 'redis-a', port: 26379 },
    { host: 'redis-b', port: 26380 },
  ]);
  assert.equal(envSchema.safeParse({ TTS_ENGINE: 'unknown' }).success, false);
  assert.equal(envSchema.safeParse({ REDIS_MODE: 'sentinel', REDIS_SENTINELS: 'bad:99999' }).success, false);
});