import type { TtsEngine } from '../../domain/repositories/TtsEngine.js';

export interface MeloTtsEngineOptions {
  baseUrl: string;
  speed: number;
  timeoutMs: number;
}

export class MeloTtsRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'MeloTtsRequestError';
  }

  get retryable(): boolean {
    return this.status === 408 || this.status === 429 || this.status >= 500;
  }
}

export class MeloTtsEngineAdapter implements TtsEngine {
  readonly name = 'melotts';

  constructor(private readonly options: MeloTtsEngineOptions) {}

  async synthesize(text: string): Promise<Buffer> {
    const response = await fetch(`${this.options.baseUrl.replace(/\/$/, '')}/synthesize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, speed: this.options.speed }),
      signal: AbortSignal.timeout(this.options.timeoutMs),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new MeloTtsRequestError(
        response.status,
        `MeloTTS request failed (${response.status}): ${detail.slice(0, 500)}`,
      );
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.startsWith('audio/')) {
      throw new Error(`MeloTTS returned unexpected content type: ${contentType || 'missing'}`);
    }

    const audio = Buffer.from(await response.arrayBuffer());
    if (audio.length === 0) {
      throw new Error('MeloTTS returned an empty audio response');
    }
    return audio;
  }
}
