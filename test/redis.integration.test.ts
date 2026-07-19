import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { RedisTtsPlayQueueRepository, RedisTtsQueueRepository } from '../src/infrastructure/redis/RedisTtsRepository.js';

const redis = new Redis(process.env.REDIS_INTEGRATION_URL ?? 'redis://127.0.0.1:6379', {
  lazyConnect: true, connectTimeout: 500, maxRetriesPerRequest: 0, retryStrategy: () => null,
});
let available = false;

before(async () => {
  try { await redis.connect(); await redis.ping(); available = true; }
  catch (error) {
    redis.disconnect();
    if (process.env.REQUIRE_REDIS_INTEGRATION === '1') throw new Error(`Redis 7 integration dependency unavailable: ${String(error)}`);
  }
});
after(async () => { if (available) { await redis.flushdb(); redis.disconnect(); } });

test('Redis 7 Lua paths are idempotent, fenced, and atomic', async (t) => {
  if (!available) return t.skip('Redis integration dependency unavailable; run test:integration to require it');
  const version = (await redis.info('server')).match(/redis_version:([^\r]+)/)?.[1] ?? '';
  assert.ok(Number(version.split('.')[0]) >= 7, `Redis 7 or newer required, got ${version}`);
  await redis.flushdb();
  const queue = new RedisTtsQueueRepository(redis);
  const play = new RedisTtsPlayQueueRepository(redis);
  await queue.ensureGroup();
  await play.ensureGroup();

  const id = await queue.enqueue({ guildId: 'g', voiceChannelId: 'v', text: 'hello' });
  const request = await queue.readOne('worker-a', 10);
  assert.equal(request?.id, id);
  const token = randomUUID();
  assert.equal(await queue.beginProcessing(request!, token, 10_000), 1);
  assert.equal(await queue.beginProcessing(request!, randomUUID(), 10_000), null);
  assert.equal(await queue.complete(request!, `audio:${id}`, Buffer.from('audio'), 60, 'stale'), false);
  assert.equal(await queue.complete(request!, `audio:${id}`, Buffer.from('audio'), 60, token), true);
  assert.equal(await queue.complete(request!, `audio:${id}`, Buffer.from('audio'), 60, token), false);
  assert.equal(await redis.xlen('tts:queue'), 0);
  assert.equal(await redis.xlen('tts:play'), 1);

  const result = await play.readOne('player-a', 10);
  assert.ok(result);
  await play.finalizePlayed(result!);
  await play.finalizePlayed(result!);
  assert.equal(await play.isPlayed(result!.id), true);
  assert.equal(await redis.exists(result!.audioKey), 0);
  assert.equal(await redis.xlen('tts:play'), 0);
});

test('ordering wait does not increment attempts and DLQ is idempotent/atomic', async (t) => {
  if (!available) return t.skip('Redis integration dependency unavailable; run test:integration to require it');
  await redis.flushdb();
  const queue = new RedisTtsQueueRepository(redis);
  await queue.ensureGroup();
  await queue.enqueue({ guildId: 'g', voiceChannelId: null, text: 'first' });
  await queue.enqueue({ guildId: 'g', voiceChannelId: null, text: 'second' });
  const first = await queue.readOne('w', 10);
  const second = await queue.readOne('w', 10);
  assert.equal(await queue.beginProcessing(second!, randomUUID(), 10_000), null);
  assert.equal(await redis.hget('tts:attempts', second!.id), null);
  const token = randomUUID();
  assert.equal(await queue.beginProcessing(first!, token, 10_000), 1);
  assert.equal(await queue.deadLetter(first!, 'terminal', token), true);
  assert.equal(await queue.deadLetter(first!, 'terminal', token), false);
  assert.equal(await redis.xlen('tts:dead-letter'), 1);
  assert.equal(await redis.xlen('tts:queue'), 1);
  assert.equal(await queue.beginProcessing(second!, randomUUID(), 10_000), 1);
});