/**
 * TTS 요청 엔티티.
 * 게이트웨이가 메시지를 수신해 큐에 넣는 단위.
 */
export interface TtsRequest {
  /** Redis Streams entry id (큐에서 발급) */
  readonly id: string;
  /** 디스코드 길드 ID */
  readonly guildId: string;
  /** 음성 채널 ID (봇이 들어갈 채널) */
  readonly voiceChannelId: string | null;
  /** TTS로 변환할 텍스트 */
  readonly text: string;
  /** 요청 시각 (ms) */
  readonly createdAt: number;
  /** Redis가 원자적으로 발급한 길드별 FIFO 정렬 키 */
  readonly orderKey: string;
  /** Redis consumer-group delivery count. Observability only; not a retry attempt. */
  readonly deliveries?: number;
  /** Real synthesis attempts, incremented only after ordering and ownership are acquired. */
  readonly attempts?: number;
}

/**
 * TTS 결과 엔티티.
 * 워커가 생성 완료 후 게이트웨이에 알리는 단위.
 */
export interface TtsResult {
  /** 재생 작업의 Redis Stream ID */
  readonly id: string;
  /** 원본 TTS 요청의 Redis Stream ID */
  readonly requestId: string;
  /** 원본 요청의 길드 ID */
  readonly guildId: string;
  /** 요청 당시 사용자가 접속해 있던 음성 채널 ID */
  readonly voiceChannelId: string | null;
  /** Redis에 저장된 오디오 버퍼의 키 */
  readonly audioKey: string;
  /** 생성 완료 시각 (ms) */
  readonly completedAt: number;
  readonly deliveries?: number;
}