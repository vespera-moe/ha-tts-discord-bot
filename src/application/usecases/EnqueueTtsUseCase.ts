import type { TtsQueueRepository } from '../../domain/repositories/TtsRepository.js';
import { z } from 'zod';

export const enqueueTtsInputSchema = z.object({
  guildId: z.string().min(1),
  voiceChannelId: z.string().min(1).nullable(),
  text: z.string().trim().min(1),
});
export type EnqueueTtsInput = z.infer<typeof enqueueTtsInputSchema>;

/**
 * 게이트웨이 유스케이스: 메시지를 TTS 큐에 enqueue.
 * 디스코드 의존성 없이 순수 비즈니스 로직만.
 */
export class EnqueueTtsUseCase {
  constructor(private readonly queue: TtsQueueRepository) {}

  async execute(untrustedInput: EnqueueTtsInput): Promise<string> {
    const input = enqueueTtsInputSchema.parse(untrustedInput);
    return this.queue.enqueue({
      guildId: input.guildId,
      voiceChannelId: input.voiceChannelId,
      text: input.text,
    });
  }
}