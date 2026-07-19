import gTTS from 'gtts';
import type { TtsEngine } from '../../domain/repositories/TtsEngine.js';
import { config } from '../../shared/config.js';

/**
 * gTTS 어댑터. 도메인 TtsEngine 포트를 구현한다.
 * gTTS는 stream() 메서드로 Readable을 반환하므로 이를 버퍼로 모은다.
 */
export class GttsEngineAdapter implements TtsEngine {
  readonly name = 'gtts';

  synthesize(text: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      const tts = new gTTS(text, 'ko');
      const stream = tts.stream();
      const timeout = setTimeout(() => stream.destroy(new Error(`gTTS timed out after ${config.melottsTimeoutMs}ms`)), config.melottsTimeoutMs);
      timeout.unref();
      stream
        .on('data', (c: Buffer) => chunks.push(c))
        .on('end', () => { clearTimeout(timeout); resolve(Buffer.concat(chunks)); })
        .on('error', (e: Error) => { clearTimeout(timeout); reject(e); });
    });
  }
}