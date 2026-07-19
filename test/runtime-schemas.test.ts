import test from 'node:test';
import assert from 'node:assert/strict';
import {
  persistedBase64AudioSchema,
  xautoclaimResponseSchema,
  xpendingDetailsResponseSchema,
  xreadgroupResponseSchema,
} from '../src/infrastructure/redis/schemas.js';
import {
  parsePlayEntries,
  parseRequestEntries,
} from '../src/infrastructure/redis/RedisTtsRepository.js';
import {
  parseBridgeJson,
  voiceBridgeInboundMessageSchema,
  voiceBridgeOutboundMessageSchema,
} from '../src/infrastructure/discord/voiceBridgeSchemas.js';

test('Redis envelopes accept actual shapes and reject malformed contracts', () => {
  assert.equal(xreadgroupResponseSchema.safeParse([['tts:queue', [['1-0', ['text', 'hello']]]]]).success, true);
  assert.equal(xreadgroupResponseSchema.safeParse([['tts:queue', [['bad-id', ['text']]]]]).success, false);
  assert.equal(xautoclaimResponseSchema.safeParse(['0-0', [], []]).success, true);
  assert.equal(xautoclaimResponseSchema.safeParse([0, []]).success, false);
  assert.equal(xpendingDetailsResponseSchema.safeParse([['1-0', 'worker-1', 10, 2]]).success, true);
  assert.equal(xpendingDetailsResponseSchema.safeParse([['1-0', 'worker-1', 10, '2']]).success, false);
});

test('Redis entry records are strict at required runtime fields', () => {
  const request = parseRequestEntries([['1-0', [
    'guildId', 'g1', 'voiceChannelId', '', 'text', 'hello',
    'orderKey', '00000000000000000001',
  ]]])[0]!;
  assert.equal(request.voiceChannelId, null);
  assert.equal(request.orderKey, '00000000000000000001');
  assert.throws(() => parseRequestEntries([['1-0', ['guildId', 'g1', 'text']]]));

  const play = parsePlayEntries([['2-0', [
    'requestId', '1-0', 'guildId', 'g1', 'voiceChannelId', 'v1',
    'audioKey', 'audio:1', 'completedAt', '1700000000000',
  ]]])[0]!;
  assert.equal(play.completedAt, 1_700_000_000_000);
  assert.throws(() => parsePlayEntries([['2-0', [
    'requestId', '1-0', 'guildId', 'g1', 'voiceChannelId', '',
    'audioKey', 'audio:1', 'completedAt', '9007199254740992',
  ]]]));
});

test('persisted audio only accepts canonical base64', () => {
  assert.equal(persistedBase64AudioSchema.parse('aGVsbG8='), 'aGVsbG8=');
  assert.equal(persistedBase64AudioSchema.safeParse('not base64!').success, false);
});

test('voice bridge validates direction-specific payloads', () => {
  const outbound = parseBridgeJson(voiceBridgeOutboundMessageSchema, JSON.stringify({
    guildId: 'g1', payload: { op: 4, d: { guild_id: 'g1' } },
  }));
  assert.equal(outbound.payload.op, 4);
  assert.throws(() => parseBridgeJson(voiceBridgeOutboundMessageSchema, '{"guildId":"g1","payload":{}}'));

  const state = {
    guild_id: 'g1', user_id: 'u1', session_id: 's1', channel_id: 'c1',
    deaf: false, mute: false, self_deaf: false, self_mute: false,
    self_video: false, suppress: false, request_to_speak_timestamp: null,
  };
  const inbound = voiceBridgeInboundMessageSchema.parse({
    guildId: 'g1', payload: { t: 'VOICE_STATE_UPDATE', d: state },
  });
  assert.equal(inbound.payload.t, 'VOICE_STATE_UPDATE');
  assert.equal(voiceBridgeInboundMessageSchema.safeParse({
    guildId: 'g1', payload: { t: 'VOICE_SERVER_UPDATE', d: state },
  }).success, false);
});