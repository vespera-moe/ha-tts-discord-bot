import { config } from '../../shared/config.js';
import type { TtsEngine } from '../../domain/repositories/TtsEngine.js';
import { GttsEngineAdapter } from './GttsEngineAdapter.js';
import { MeloTtsEngineAdapter } from './MeloTtsEngineAdapter.js';

/**
 * TTS 엔진 팩토리. 환경변수 TTS_ENGINE로 어댑터를 선택한다.
 * 새 엔진 추가: 어댑터 구현 + 여기에 case 추가.
 */
export function createTtsEngine(): TtsEngine {
  switch (config.ttsEngine) {
    case 'gtts':
      return new GttsEngineAdapter();
    case 'melotts':
      return new MeloTtsEngineAdapter({
        baseUrl: config.melottsUrl,
        speed: config.melottsSpeed,
        timeoutMs: config.melottsTimeoutMs,
      });
    default:
      throw new Error(`Unknown TTS_ENGINE: ${config.ttsEngine}`);
  }
}