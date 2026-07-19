import type { Redis } from 'ioredis';
import type {
  AudioStoreRepository,
  TtsPlayQueueRepository,
  TtsQueueRepository,
} from '../../domain/repositories/TtsRepository.js';
import type { TtsRequest, TtsResult } from '../../domain/entities/TtsRequest.js';
import { config } from '../../shared/config.js';
import {
  enqueueLuaResultSchema,
  luaStreamIdResultSchema,
  persistedBase64AudioSchema,
  redisStreamEntrySchema,
  ttsPlayFieldsSchema,
  ttsRequestFieldsSchema,
  xautoclaimResponseSchema,
  xpendingDetailsResponseSchema,
  xreadgroupResponseSchema,
} from './schemas.js';
import {
  BEGIN_PROCESSING_SCRIPT, COMPLETE_SCRIPT, ENQUEUE_SCRIPT, FINALIZE_PLAY_SCRIPT,
  HEARTBEAT_SCRIPT, PLAY_DLQ_SCRIPT, TTS_DLQ_SCRIPT,
} from './scripts.js';

const STREAM_KEY = 'tts:queue';
const GROUP = 'tts-workers';
const DEAD_LETTER_STREAM_KEY = 'tts:dead-letter';
const PLAY_STREAM_KEY = 'tts:play';
const PLAY_GROUP = 'tts-players';
const PLAY_DEAD_LETTER_STREAM_KEY = 'tts:play:dead-letter';

/** ioredis 기반 TtsQueueRepository 구현. */
export class RedisTtsQueueRepository implements TtsQueueRepository {
  constructor(private readonly redis: Redis) {}

  async enqueue(req: Omit<TtsRequest, 'id' | 'createdAt' | 'orderKey' | 'deliveries' | 'attempts'>): Promise<string> {
    const [id] = enqueueLuaResultSchema.parse(await this.redis.eval(
      ENQUEUE_SCRIPT, 3, STREAM_KEY, 'tts:enqueue:sequence', `tts:guild:${req.guildId}:order`,
      req.guildId, req.voiceChannelId ?? '', req.text,
    ));
    return id;
  }

  async readOne(consumer: string, blockMs: number): Promise<TtsRequest | null> {
    const res = await this.redis.xreadgroup(
      'GROUP', GROUP, consumer,
      'COUNT', 1,
      'BLOCK', blockMs,
      'STREAMS', STREAM_KEY, '>',
    );
    return parseFirst(res);
  }

  async claimPending(consumer: string, count: number): Promise<TtsRequest[]> {
    const res = await this.redis.xautoclaim(
      STREAM_KEY, GROUP, consumer,
      config.queueClaimIdleMs, this.claimCursor,
      'COUNT', count,
    );
    const envelope = xautoclaimResponseSchema.parse(res);
    this.claimCursor = envelope[0];
    const requests = parseRequestEntries(envelope[1]);
    return this.withDeliveries(requests);
  }
  private claimCursor = '0-0';

  private async withDeliveries(requests: TtsRequest[]): Promise<TtsRequest[]> {
    return Promise.all(requests.map(async (request) => ({ ...request, deliveries: await deliveryCount(this.redis, STREAM_KEY, GROUP, request.id) })));
  }

  async ack(id: string): Promise<void> {
    await this.redis.multi().xack(STREAM_KEY, GROUP, id).xdel(STREAM_KEY, id).exec();
  }

  async ensureGroup(): Promise<void> {
    try {
      await this.redis.xgroup('CREATE', STREAM_KEY, GROUP, '$', 'MKSTREAM');
    } catch (err) {
      // BUSYGROUP: 이미 존재 → 정상
      const msg = (err as Error).message ?? '';
      if (!msg.includes('BUSYGROUP')) throw err;
    }
  }

  async deadLetter(request: TtsRequest, reason: string, ownershipToken: string): Promise<boolean> {
    return luaBoolean(await this.redis.eval(TTS_DLQ_SCRIPT, 5,
      DEAD_LETTER_STREAM_KEY, STREAM_KEY, orderSet(request), ownershipKey(request.id), `tts:dlq:${request.id}`,
      String(config.dlqMaxLen), request.id, request.guildId, request.voiceChannelId ?? '', request.text,
      reason, String(Date.now()), GROUP, ownershipToken, orderMember(request)));
  }

  async beginProcessing(request: TtsRequest, ownershipToken: string, ttlMs: number): Promise<number | null> {
    const value = Number(await this.redis.eval(BEGIN_PROCESSING_SCRIPT, 3,
      orderSet(request), ownershipKey(request.id), 'tts:attempts', orderMember(request), ownershipToken,
      String(ttlMs), request.id));
    return value === 0 ? null : value;
  }

  async heartbeat(request: TtsRequest, ownershipToken: string, ttlMs: number): Promise<boolean> {
    return luaBoolean(await this.redis.eval(HEARTBEAT_SCRIPT, 1, ownershipKey(request.id), ownershipToken, String(ttlMs)));
  }

  async complete(request: TtsRequest, audioKey: string, buffer: Buffer, ttlSec: number, ownershipToken: string): Promise<boolean> {
    const result = await this.redis.eval(COMPLETE_SCRIPT, 6,
      audioKey, `tts:completed:${request.id}`, PLAY_STREAM_KEY, STREAM_KEY, orderSet(request), ownershipKey(request.id),
      buffer.toString('base64'), String(ttlSec), request.id, request.guildId,
      request.voiceChannelId ?? '', String(Date.now()), GROUP, orderMember(request), ownershipToken);
    if (!Array.isArray(result) || Number(result[0]) !== 1) return false;
    luaStreamIdResultSchema.parse(result[1]);
    return true;
  }
}

/** ioredis 기반 AudioStoreRepository. 재생 성공 전까지 오디오를 보존한다. */
export class RedisAudioStoreRepository implements AudioStoreRepository {
  constructor(private readonly redis: Redis) {}

  async put(key: string, buffer: Buffer, ttlSec: number): Promise<void> {
    // Buffer를 그대로 저장하면 ioredis가 string으로 강제 변환할 때 깨질 수 있어
    // base64로 인코딩해 안전하게 저장.
    await this.redis.setex(key, ttlSec, buffer.toString('base64'));
  }

  async get(key: string): Promise<Buffer | null> {
    const val = await this.redis.get(key);
    if (!val) return null;
    return Buffer.from(persistedBase64AudioSchema.parse(val), 'base64');
  }

  async delete(key: string): Promise<void> {
    await this.redis.del(key);
  }
}

/** 재생 작업용 Redis Stream. gateway와 향후 voice 서비스가 같은 포트를 사용한다. */
export class RedisTtsPlayQueueRepository implements TtsPlayQueueRepository {
  constructor(private readonly redis: Redis) {}

  async enqueue(result: Omit<TtsResult, 'id'>): Promise<string> {
    const id = await this.redis.xadd(
      PLAY_STREAM_KEY, '*',
      'requestId', result.requestId,
      'guildId', result.guildId,
      'voiceChannelId', result.voiceChannelId ?? '',
      'audioKey', result.audioKey,
      'completedAt', String(result.completedAt),
    );
    if (!id) throw new Error('xadd returned null');
    return id;
  }

  async readOne(consumer: string, blockMs: number): Promise<TtsResult | null> {
    const res = await this.redis.xreadgroup(
      'GROUP', PLAY_GROUP, consumer,
      'COUNT', 1,
      'BLOCK', blockMs,
      'STREAMS', PLAY_STREAM_KEY, '>',
    );
    return parseFirstPlay(res);
  }

  async claimPending(consumer: string, count: number): Promise<TtsResult[]> {
    const res = await this.redis.xautoclaim(
      PLAY_STREAM_KEY, PLAY_GROUP, consumer,
      config.queueClaimIdleMs, this.claimCursor,
      'COUNT', count,
    );
    const envelope = xautoclaimResponseSchema.parse(res);
    this.claimCursor = envelope[0];
    const played = await Promise.all(envelope[1].map(async (entry) => {
      const id = redisStreamEntrySchema.parse(entry)[0];
      if (!await this.isPlayed(id)) return entry;
      await this.redis.multi().xack(PLAY_STREAM_KEY, PLAY_GROUP, id).xdel(PLAY_STREAM_KEY, id).exec();
      return null;
    }));
    const results = parsePlayEntries(played.filter((entry) => entry !== null));
    return Promise.all(results.map(async (result) => ({ ...result, deliveries: await deliveryCount(this.redis, PLAY_STREAM_KEY, PLAY_GROUP, result.id) })));
  }
  private claimCursor = '0-0';

  async ack(id: string): Promise<void> {
    await this.redis.multi().xack(PLAY_STREAM_KEY, PLAY_GROUP, id).xdel(PLAY_STREAM_KEY, id).exec();
  }

  async ensureGroup(): Promise<void> {
    try {
      await this.redis.xgroup('CREATE', PLAY_STREAM_KEY, PLAY_GROUP, '$', 'MKSTREAM');
    } catch (err) {
      const msg = (err as Error).message ?? '';
      if (!msg.includes('BUSYGROUP')) throw err;
    }
  }

  async deadLetter(result: TtsResult, reason: string): Promise<void> {
    await this.redis.eval(PLAY_DLQ_SCRIPT, 3, PLAY_DEAD_LETTER_STREAM_KEY, PLAY_STREAM_KEY,
      `tts:play:dlq:${result.id}`, String(config.dlqMaxLen), result.id, result.requestId,
      result.guildId, result.audioKey, reason, String(Date.now()), PLAY_GROUP);
  }

  async isPlayed(id: string): Promise<boolean> {
    return await this.redis.exists(`tts:played:${id}`) === 1;
  }

  async finalizePlayed(result: TtsResult): Promise<void> {
    await this.redis.eval(FINALIZE_PLAY_SCRIPT, 3, `tts:played:${result.id}`, PLAY_STREAM_KEY,
      result.audioKey, PLAY_GROUP, result.id);
  }
}

// ── helpers ────────────────────────────────────────────────────────────────
function parseFirst(res: unknown): TtsRequest | null {
  const list = parseAll(res);
  return list[0] ?? null;
}

function parseFirstPlay(res: unknown): TtsResult | null {
  const list = parseAllPlay(res);
  return list[0] ?? null;
}

function parseAllPlay(res: unknown): TtsResult[] {
  const envelope = xreadgroupResponseSchema.parse(res);
  return envelope?.flatMap(([, entries]) => parsePlayEntries(entries)) ?? [];
}

export function parsePlayEntries(entries: unknown[]): TtsResult[] {
  return entries.map((value) => {
    const [id, fields] = redisStreamEntrySchema.parse(value);
    const map = ttsPlayFieldsSchema.parse(fields);
    return {
      id,
      requestId: map.requestId,
      guildId: map.guildId,
      voiceChannelId: map.voiceChannelId || null,
      audioKey: map.audioKey,
      completedAt: map.completedAt,
    };
  });
}

function parseAll(res: unknown): TtsRequest[] {
  const envelope = xreadgroupResponseSchema.parse(res);
  return envelope?.flatMap(([, entries]) => parseRequestEntries(entries)) ?? [];
}

export function parseRequestEntries(entries: unknown[]): TtsRequest[] {
  return entries.map((value) => {
    const [id, fields] = redisStreamEntrySchema.parse(value);
    const map = ttsRequestFieldsSchema.parse(fields);
    return {
      id,
      guildId: map.guildId,
      voiceChannelId: map.voiceChannelId || null,
      text: map.text,
      createdAt: Date.now(),
      orderKey: map.orderKey,
    };
  });
}

async function deliveryCount(redis: Redis, stream: string, group: string, id: string): Promise<number> {
  const rows = xpendingDetailsResponseSchema.parse(await redis.xpending(stream, group, id, id, 1));
  return rows[0]?.[3] ?? 1;
}

function ownershipKey(id: string): string { return `tts:processing:${id}`; }
function orderSet(request: TtsRequest): string { return `tts:guild:${request.guildId}:order`; }
function orderMember(request: TtsRequest): string { return `${request.orderKey}:${request.id}`; }
function luaBoolean(value: unknown): boolean { return value === 1 || value === '1'; }