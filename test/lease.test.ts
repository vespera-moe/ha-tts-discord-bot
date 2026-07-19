import test from 'node:test';
import assert from 'node:assert/strict';
import { RedisLease } from '../src/infrastructure/redis/RedisLease.js';

test('renewal rejection deactivates once without overlapping renewals', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let evalCalls = 0;
  let rejectRenew!: (error: Error) => void;
  const redis = {
    set: async () => 'OK',
    eval: () => { evalCalls++; return new Promise((_resolve, reject) => { rejectRenew = reject; }); },
  };
  const lease = new RedisLease(redis as never, 'test-lease');
  assert.equal(await lease.acquire(), true);
  let lost = 0;
  lease.startRenewal(() => { lost++; });
  t.mock.timers.tick(10_000);
  assert.equal(evalCalls, 1);
  rejectRenew(new Error('redis uncertain'));
  await new Promise(setImmediate);
  t.mock.timers.tick(10_000);
  assert.equal(lost, 1);
  assert.equal(evalCalls, 1);
});