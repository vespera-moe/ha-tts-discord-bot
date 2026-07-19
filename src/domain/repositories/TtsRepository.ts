import type { TtsRequest, TtsResult } from '../entities/TtsRequest.js';

/**
 * TTS 큐 리포지토리 포트 (도메인 인터페이스).
 * 인프라 계층(ioredis)이 이 인터페이스를 구현한다.
 */
export interface TtsQueueRepository {
  /** 게이트웨이: 텍스트를 큐에 추가하고 발급된 entry id를 반환 */
  enqueue(req: Omit<TtsRequest, 'id' | 'createdAt' | 'orderKey' | 'deliveries' | 'attempts'>): Promise<string>;

  /** 워커: consumer group에서 메시지 1개를 읽어온다. 없으면 null. */
  readOne(consumer: string, blockMs: number): Promise<TtsRequest | null>;

  /** 워커: 처리 완료한 메시지 ack */
  ack(id: string): Promise<void>;

  /** 워커 크래시 복구: 다른 워커가 미처리 메시지를 재할당받아 처리 */
  claimPending(consumer: string, count: number): Promise<TtsRequest[]>;

  /** 시작 시 consumer group이 없으면 생성 (idempotent) */
  ensureGroup(): Promise<void>;

  /** 영구 실패한 요청을 분석·재처리용 dead-letter Stream으로 이동한다. */
  deadLetter(request: TtsRequest, reason: string, ownershipToken: string): Promise<boolean>;

  /** Per-guild FIFO gate. A later request must not overtake the guild head. */
  beginProcessing(request: TtsRequest, ownershipToken: string, ttlMs: number): Promise<number | null>;

  /** Refreshes processing ownership. False means this worker has been fenced out. */
  heartbeat(request: TtsRequest, ownershipToken: string, ttlMs: number): Promise<boolean>;

  /** Atomically stores audio, idempotently creates one play entry, ACKs/removes guild head. */
  complete(request: TtsRequest, audioKey: string, buffer: Buffer, ttlSec: number, ownershipToken: string): Promise<boolean>;
}

/**
 * 오디오 저장소 포트.
 * 워커가 생성한 MP3 버퍼를 임시 저장하고 게이트웨이가 읽어간다.
 */
export interface AudioStoreRepository {
  /** 워커: 버퍼 저장. TTL 후 자동 삭제. */
  put(key: string, buffer: Buffer, ttlSec: number): Promise<void>;

  /** 재생용 버퍼 조회. 재생에 성공하기 전에는 삭제하지 않는다. */
  get(key: string): Promise<Buffer | null>;

  /** 재생 완료 후 버퍼 삭제. */
  delete(key: string): Promise<void>;
}

/**
 * 내구성 있는 재생 작업 큐 포트.
 * 워커가 작업을 추가하고 재생 서비스가 consumer group으로 처리한다.
 */
export interface TtsPlayQueueRepository {
  enqueue(result: Omit<TtsResult, 'id'>): Promise<string>;

  readOne(consumer: string, blockMs: number): Promise<TtsResult | null>;

  claimPending(consumer: string, count: number): Promise<TtsResult[]>;

  ack(id: string): Promise<void>;

  ensureGroup(): Promise<void>;

  deadLetter(result: TtsResult, reason: string): Promise<void>;

  /** True if the Discord side effect was already finalized durably. */
  isPlayed(id: string): Promise<boolean>;

  /** Atomically records played, ACKs/deletes the work item, and deletes audio. */
  finalizePlayed(result: TtsResult): Promise<void>;
}