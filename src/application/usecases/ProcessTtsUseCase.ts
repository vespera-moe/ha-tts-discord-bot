import type { TtsEngine } from '../../domain/repositories/TtsEngine.js';
import type {
  AudioStoreRepository,
  TtsPlayQueueRepository,
  TtsQueueRepository,
} from '../../domain/repositories/TtsRepository.js';
import type { TtsRequest } from '../../domain/entities/TtsRequest.js';
import { logger } from '../../shared/logger.js';
import { MeloTtsRequestError } from '../../infrastructure/tts/MeloTtsEngineAdapter.js';
import { config } from '../../shared/config.js';
import { randomUUID } from 'node:crypto';

/**
 * 워커 유스케이스: 큐에서 텍스트를 꺼내 TTS 생성 후 오디오 저장 + 게이트웨이 알림.
 * 무한 루프로 동작하며, SIGTERM/SIGINT로 종료.
 */
export class ProcessTtsUseCase {
  constructor(
    private readonly queue: TtsQueueRepository,
    private readonly engine: TtsEngine,
    private readonly audio: AudioStoreRepository,
    private readonly playQueue: TtsPlayQueueRepository,
    private readonly consumerName: string,
    private readonly audioTtlSec: number,
  ) {}

  private running = true;

  async run(): Promise<void> {
    await this.queue.ensureGroup();
    logger.info(`tts-worker started`, { consumer: this.consumerName, engine: this.engine.name });

    while (this.running) {
      let req: TtsRequest | null;
      try {
        const pending = await this.queue.claimPending(this.consumerName, 10);
        for (const reclaimed of pending) await this.handle(reclaimed);
        req = await this.queue.readOne(this.consumerName, 5000);
      } catch (err) {
        logger.error('queue read failed', err);
        await sleep(1000);
        continue;
      }
      if (!req) continue;
      await this.handle(req);
    }
    logger.info('tts-worker stopped');
  }

  stop(): void {
    this.running = false;
  }

  private async handle(req: TtsRequest): Promise<void> {
    const ownershipToken = randomUUID();
    let attempts: number | null = null;
    try {
      // Ordering waits return immediately: they neither sleep while holding a claim nor consume an attempt.
      attempts = await this.queue.beginProcessing(req, ownershipToken, config.processingLeaseMs);
      if (attempts === null) return;
      const buffer = await this.withHeartbeat(req, ownershipToken, this.engine.synthesize(req.text));
      const audioKey = `audio:${req.guildId}:${req.id}`;
      if (!await this.queue.complete(req, audioKey, buffer, this.audioTtlSec, ownershipToken)) {
        logger.warn('stale tts worker fenced before completion', { id: req.id });
        return;
      }
      logger.debug('tts done', { id: req.id, bytes: buffer.length });
    } catch (err) {
      logger.error('tts failed', { id: req.id, err });
      if (attempts !== null && ((err instanceof MeloTtsRequestError && !err.retryable) || attempts >= config.queueMaxDeliveries)) {
        const reason = err instanceof Error ? err.message : String(err);
        const moved = await this.queue.deadLetter(req, reason, ownershipToken);
        if (!moved) logger.warn('stale tts worker fenced before dead letter', { id: req.id });
        logger.warn('terminal tts failure moved to dead letter queue', {
          id: req.id,
          status: err instanceof MeloTtsRequestError ? err.status : undefined,
          attempts,
          deliveries: req.deliveries,
        });
      }
      // 네트워크, Redis, MeloTTS 5xx/timeout은 ACK하지 않는다. PEL에 남아 다른 워커가 회수한다.
    }
  }

  private async withHeartbeat<T>(request: TtsRequest, token: string, work: Promise<T>): Promise<T> {
    const interval = setInterval(() => {
      void this.queue.heartbeat(request, token, config.processingLeaseMs).then((owned) => {
        if (!owned) logger.warn('tts processing ownership lost', { id: request.id });
      }).catch((err) => logger.error('tts heartbeat failed', { id: request.id, err }));
    }, Math.max(250, Math.floor(config.processingLeaseMs / 3)));
    interval.unref();
    try { return await work; } finally { clearInterval(interval); }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}