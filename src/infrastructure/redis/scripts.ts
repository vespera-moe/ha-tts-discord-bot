import { readFileSync } from 'node:fs';

function loadScript(name: string): string {
  return readFileSync(new URL(`./scripts/${name}.lua`, import.meta.url), 'utf8');
}

/** TTS 요청 등록과 길드별 처리 순서 기록을 원자적으로 수행한다. */
export const ENQUEUE_SCRIPT = loadScript('enqueue');

/** TTS 생성 완료, 재생 큐 등록, 원본 ACK와 순서 제거를 원자적으로 수행한다. */
export const COMPLETE_SCRIPT = loadScript('complete');

export const BEGIN_PROCESSING_SCRIPT = loadScript('begin-processing');
export const HEARTBEAT_SCRIPT = loadScript('heartbeat');
export const TTS_DLQ_SCRIPT = loadScript('tts-dlq');
export const PLAY_DLQ_SCRIPT = loadScript('play-dlq');
export const FINALIZE_PLAY_SCRIPT = loadScript('finalize-play');
