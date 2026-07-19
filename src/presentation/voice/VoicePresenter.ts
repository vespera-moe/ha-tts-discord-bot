import type { PlayReadyAudioUseCase } from '../../application/usecases/PlayReadyAudioUseCase.js';
import { logger } from '../../shared/logger.js';

/** Discord Voice 연결과 재생 작업 소비만 담당하는 독립 프로세스. */
export class VoicePresenter {
  constructor(private readonly playUseCase: PlayReadyAudioUseCase) {}

  async start(): Promise<void> {
    logger.info('voice service starting');
    await this.playUseCase.run();
  }

  stop(): void {
    this.playUseCase.stop();
  }
}