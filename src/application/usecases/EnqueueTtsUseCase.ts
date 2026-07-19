import type { TtsQueueRepository } from '../../domain/repositories/TtsRepository.js';

/**
 * 게이트웨이 유스케이스: 메시지를 TTS 큐에 enqueue.
 * 디스코드 의존성 없이 순수 비즈니스 로직만.
 */
export class EnqueueTtsUseCase {
  constructor(private readonly queue: TtsQueueRepository) {}

  async execute(input: {
    guildId: string;
    voiceChannelId: string | null;
    text: string;
  }): Promise<string> {
    return this.queue.enqueue({
      guildId: input.guildId,
      voiceChannelId: input.voiceChannelId,
      text: input.text,
    });
  }
}