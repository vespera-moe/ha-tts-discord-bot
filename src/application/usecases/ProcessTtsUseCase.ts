import type { TtsEngine } from '../../domain/repositories/TtsEngine.js';
import type {
  AudioStoreRepository,
  TtsPlayQueueRepository,
  TtsQueueRepository,
} from '../../domain/repositories/TtsRepository.js';
import type { TtsRequest } from '../../domain/entities/TtsRequest.js';
import { logger } from '../../shared/logger.js';
import { MeloTtsRequestError } from '../../infrastructure/tts/MeloTtsEngineAdapter.js';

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

    // 시작 시 미처리(pending) 메시지부터 회수 (워커 크래시 복구)
    const pending = await this.queue.claimPending(this.consumerName, 10);
    for (const req of pending) await this.handle(req);

    while (this.running) {
      let req: TtsRequest | null;
      try {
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
    try {
      const buffer = await this.engine.synthesize(req.text);
      const audioKey = `audio:${req.guildId}:${req.id}`;
      await this.audio.put(audioKey, buffer, this.audioTtlSec);
      await this.playQueue.enqueue({
        requestId: req.id,
        guildId: req.guildId,
        voiceChannelId: req.voiceChannelId,
        audioKey,
        completedAt: Date.now(),
      });
      await this.queue.ack(req.id);
      logger.debug('tts done', { id: req.id, bytes: buffer.length });
    } catch (err) {
      logger.error('tts failed', { id: req.id, err });
      if (err instanceof MeloTtsRequestError && !err.retryable) {
        await this.queue.deadLetter(req, err.message);
        await this.queue.ack(req.id);
        logger.warn('invalid tts request moved to dead letter queue', { id: req.id, status: err.status });
      }
      // 네트워크, Redis, MeloTTS 5xx/timeout은 ACK하지 않는다. PEL에 남아 다른 워커가 회수한다.
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}