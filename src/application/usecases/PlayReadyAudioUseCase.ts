import type { TtsResult } from '../../domain/entities/TtsRequest.js';
import type { AudioStoreRepository, TtsPlayQueueRepository } from '../../domain/repositories/TtsRepository.js';
import { logger } from '../../shared/logger.js';

/**
 * 게이트웨이 유스케이스: 워커의 "재생 준비 완료" 신호를 구독해 오디오를 재생.
 * 실제 음성 재생은 인프라 계층(VoicePlayer)에 위임한다.
 */
export class PlayReadyAudioUseCase {
  private running = true;

  constructor(
    private readonly queue: TtsPlayQueueRepository,
    private readonly audio: AudioStoreRepository,
    private readonly player: {
      play(
        guildId: string,
        voiceChannelId: string | null,
        buffer: Buffer,
        playStreamId: string,
      ): Promise<void>;
    },
    private readonly consumerName: string,
  ) {}

  async run(): Promise<void> {
    await this.queue.ensureGroup();
    logger.info('play queue consumer started', { consumer: this.consumerName });

    const pending = await this.queue.claimPending(this.consumerName, 10);
    for (const result of pending) await this.handle(result);

    while (this.running) {
      try {
        const result = await this.queue.readOne(this.consumerName, 5000);
        if (result) await this.handle(result);
      } catch (err) {
        logger.error('play queue read failed', err);
        await sleep(1000);
      }
    }
    logger.info('play queue consumer stopped');
  }

  stop(): void {
    this.running = false;
  }

  private async handle(result: TtsResult): Promise<void> {
    try {
      logger.info('play task started', {
        id: result.id,
        requestId: result.requestId,
        guildId: result.guildId,
        audioKey: result.audioKey,
      });
      const buffer = await this.audio.get(result.audioKey);
      if (!buffer) {
        logger.warn('audio expired before play', { key: result.audioKey });
        await this.queue.ack(result.id);
        return;
      }
      await this.player.play(result.guildId, result.voiceChannelId, buffer, result.id);
      await this.audio.delete(result.audioKey);
      await this.queue.ack(result.id);
      logger.info('play task completed', { id: result.id, guildId: result.guildId });
    } catch (err) {
      logger.error('play failed; task left pending', { id: result.id, guildId: result.guildId, err });
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}