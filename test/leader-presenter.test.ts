import test from 'node:test';
import assert from 'node:assert/strict';
import { LeaderPresenter, type ManagedPresenter } from '../src/presentation/shared/LeaderPresenter.js';
import type { RedisLease } from '../src/infrastructure/redis/RedisLease.js';

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  return { promise: new Promise<void>((done) => { resolve = done; }), resolve };
}

test('active shutdown is asynchronous and duplicate stop calls share it', async () => {
  const started = deferred();
  const stopped = deferred();
  let stopCalls = 0;
  const lease = {
    acquire: async () => true,
    startRenewal: () => {},
    release: async () => {},
  } as unknown as RedisLease;
  const active: ManagedPresenter = {
    start: () => started.promise,
    stop: () => { stopCalls++; return stopped.promise; },
  };
  const leader = new LeaderPresenter(() => lease, () => active, 'test');
  const run = leader.start();
  await new Promise(setImmediate);

  let firstDone = false;
  const first = leader.stop().then(() => { firstDone = true; });
  const second = leader.stop();
  await new Promise(setImmediate);
  assert.equal(stopCalls, 1);
  assert.equal(firstDone, false);

  stopped.resolve();
  started.resolve();
  await Promise.all([first, second, run]);
  assert.equal(stopCalls, 1);
});

test('lease loss starts the same shutdown and blocks another activation', async () => {
  const started = deferred();
  const stopped = deferred();
  let onLost!: () => void | Promise<void>;
  let presenters = 0;
  let stopCalls = 0;
  const lease = {
    acquire: async () => true,
    startRenewal: (callback: () => void | Promise<void>) => { onLost = callback; },
    release: async () => {},
  } as unknown as RedisLease;
  const leader = new LeaderPresenter(
    () => lease,
    () => {
      presenters++;
      return {
        start: () => started.promise,
        stop: () => { stopCalls++; return stopped.promise; },
      };
    },
    'test',
  );
  const run = leader.start();
  await new Promise(setImmediate);

  const lost = Promise.resolve(onLost());
  started.resolve();
  await new Promise(setImmediate);
  assert.equal(stopCalls, 1);
  assert.equal(presenters, 1);

  const stopping = leader.stop();
  stopped.resolve();
  await Promise.all([lost, stopping, run]);
  assert.equal(stopCalls, 1);
  assert.equal(presenters, 1);
});