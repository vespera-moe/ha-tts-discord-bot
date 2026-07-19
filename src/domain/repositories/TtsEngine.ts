/**
 * TTS 엔진 포트 (도메인 인터페이스).
 * 인프라 계층(gTTS, MeloTTS 등)이 이 인터페이스를 구현한다.
 */
export interface TtsEngine {
  readonly name: string;
  /** 텍스트 → Voice 서비스가 처리할 오디오 버퍼 (CPU/네트워크 heavy) */
  synthesize(text: string): Promise<Buffer>;
}