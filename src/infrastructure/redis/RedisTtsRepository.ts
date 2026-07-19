import type Redis from 'ioredis';
import type {
  AudioStoreRepository,
  TtsPlayQueueRepository,
  TtsQueueRepository,
} from '../../domain/repositories/TtsRepository.js';
import type { TtsRequest, TtsResult } from '../../domain/entities/TtsRequest.js';

const STREAM_KEY = 'tts:queue';
const GROUP = 'tts-workers';
const DEAD_LETTER_STREAM_KEY = 'tts:dead-letter';
const PLAY_STREAM_KEY = 'tts:play';
const PLAY_GROUP = 'tts-players';

/** ioredis 기반 TtsQueueRepository 구현. */
export class RedisTtsQueueRepository implements TtsQueueRepository {
  constructor(private readonly redis: Redis) {}

  async enqueue(req: Omit<TtsRequest, 'id' | 'createdAt'>): Promise<string> {
    const id = await this.redis.xadd(
      STREAM_KEY, '*',
      'guildId', req.guildId,
      'voiceChannelId', req.voiceChannelId ?? '',
      'text', req.text,
    );
    if (!id) throw new Error('xadd returned null');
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
      30_000, '0-0',
      'COUNT', count,
    );
    return parseClaimedRequests(res);
  }

  async ack(id: string): Promise<void> {
    await this.redis.xack(STREAM_KEY, GROUP, id);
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

  async deadLetter(request: TtsRequest, reason: string): Promise<void> {
    await this.redis.xadd(
      DEAD_LETTER_STREAM_KEY, '*',
      'requestId', request.id,
      'guildId', request.guildId,
      'voiceChannelId', request.voiceChannelId ?? '',
      'text', request.text,
      'reason', reason,
      'failedAt', String(Date.now()),
    );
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
    return Buffer.from(val as string, 'base64');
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
      30_000, '0-0',
      'COUNT', count,
    );
    return parseClaimedPlayResults(res);
  }

  async ack(id: string): Promise<void> {
    await this.redis.xack(PLAY_STREAM_KEY, PLAY_GROUP, id);
  }

  async ensureGroup(): Promise<void> {
    try {
      await this.redis.xgroup('CREATE', PLAY_STREAM_KEY, PLAY_GROUP, '$', 'MKSTREAM');
    } catch (err) {
      const msg = (err as Error).message ?? '';
      if (!msg.includes('BUSYGROUP')) throw err;
    }
  }
}

// ── helpers ────────────────────────────────────────────────────────────────
function parseFirst(res: unknown): TtsRequest | null {
  const list = parseAll(res);
  return list[0] ?? null;
}

function parseClaimedRequests(res: unknown): TtsRequest[] {
  if (!Array.isArray(res) || !Array.isArray(res[1])) return [];
  return parseRequestEntries(res[1] as [string, string[]][]);
}

function parseFirstPlay(res: unknown): TtsResult | null {
  const list = parseAllPlay(res);
  return list[0] ?? null;
}

function parseAllPlay(res: unknown): TtsResult[] {
  if (!Array.isArray(res)) return [];
  const out: TtsResult[] = [];
  for (const [, entries] of res as [string, [string, string[]][]][]) {
    out.push(...parsePlayEntries(entries));
  }
  return out;
}

function parseClaimedPlayResults(res: unknown): TtsResult[] {
  if (!Array.isArray(res) || !Array.isArray(res[1])) return [];
  return parsePlayEntries(res[1] as [string, string[]][]);
}

function parsePlayEntries(entries: [string, string[]][]): TtsResult[] {
  return entries.map(([id, fields]) => {
    const map = toObject(fields);
    return {
      id,
      requestId: map.requestId,
      guildId: map.guildId,
      voiceChannelId: map.voiceChannelId || null,
      audioKey: map.audioKey,
      completedAt: Number(map.completedAt),
    };
  });
}

function parseAll(res: unknown): TtsRequest[] {
  if (!Array.isArray(res)) return [];
  const out: TtsRequest[] = [];
  for (const [, entries] of res as [string, [string, string[]][]][]) {
    out.push(...parseRequestEntries(entries));
  }
  return out;
}

function parseRequestEntries(entries: [string, string[]][]): TtsRequest[] {
  return entries.map(([id, fields]) => {
    const map = toObject(fields);
    return {
      id,
      guildId: map.guildId,
      voiceChannelId: map.voiceChannelId || null,
      text: map.text,
      createdAt: Date.now(),
    };
  });
}

function toObject(fields: string[]): Record<string, string> {
  const obj: Record<string, string> = {};
  for (let i = 0; i < fields.length; i += 2) obj[fields[i]] = fields[i + 1];
  return obj;
}