import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { RedisVoiceAdapterBridge } from '../src/infrastructure/discord/RedisVoiceBridge.js';
import type { Redis } from 'ioredis';

class FakeRedis extends EventEmitter {
  status = 'wait';
  subscribeCalls = 0;
  unsubscribeCalls = 0;
  publishCalls = 0;
  rejectPublish = false;

  async subscribe(): Promise<number> { this.subscribeCalls++; return 1; }
  async unsubscribe(): Promise<number> { this.unsubscribeCalls++; return 0; }
  async publish(): Promise<number> {
    this.publishCalls++;
    if (this.rejectPublish) throw new Error('disconnected after publish');
    return 1;
  }
}

test('voice adapter reports false synchronously while Redis publisher is unavailable', async () => {
  const publisher = new FakeRedis();
  const subscriber = new FakeRedis();
  const bridge = new RedisVoiceAdapterBridge(publisher as unknown as Redis, subscriber as unknown as Redis);
  const adapter = bridge.createAdapter('guild')({} as never);

  assert.equal(adapter.sendPayload({ op: 4, d: {} }), false);
  assert.equal(publisher.publishCalls, 0);

  publisher.status = 'ready';
  publisher.emit('ready');
  assert.equal(adapter.sendPayload({ op: 4, d: {} }), true);
  await new Promise(setImmediate);
  assert.equal(publisher.publishCalls, 1);

  publisher.status = 'reconnecting';
  publisher.emit('reconnecting');
  assert.equal(adapter.sendPayload({ op: 4, d: {} }), false);
});

test('voice adapter bridge start and stop listeners are idempotent', async () => {
  const publisher = new FakeRedis();
  const subscriber = new FakeRedis();
  const bridge = new RedisVoiceAdapterBridge(publisher as unknown as Redis, subscriber as unknown as Redis);

  await Promise.all([bridge.start(), bridge.start()]);
  assert.equal(subscriber.subscribeCalls, 1);
  assert.equal(subscriber.listenerCount('message'), 1);

  await Promise.all([bridge.stop(), bridge.stop()]);
  assert.equal(subscriber.unsubscribeCalls, 1);
  assert.equal(subscriber.listenerCount('message'), 0);
});