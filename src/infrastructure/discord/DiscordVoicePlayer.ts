import {
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
  StreamType,
  type DiscordGatewayAdapterCreator,
  type VoiceConnection,
  VoiceConnectionStatus,
} from '@discordjs/voice';
import { Readable } from 'node:stream';
import { logger } from '../../shared/logger.js';

interface QueuedAudio {
  playStreamId: string;
  buffer: Buffer;
  resolve: () => void;
  reject: (error: Error) => void;
}

const CONNECTION_TIMEOUT_MS = 20_000;
const DISCONNECT_RECOVERY_TIMEOUT_MS = 5_000;

/**
 * 디스코드 음성 재생 어댑터.
 * 길드별로 하나의 AudioPlayer를 유지하고, 큐를 순차 재생한다.
 * PlayReadyAudioUseCase가 의존하는 player 포트를 구현.
 */
export class DiscordVoicePlayer {
  private players = new Map<string, ReturnType<typeof createAudioPlayer>>();
  private queues = new Map<string, QueuedAudio[]>();
  private playing = new Map<string, boolean>();
  private cancelActive = new Map<string, (error: Error) => void>();
  private connections = new Map<string, VoiceConnection>();
  private channelIds = new Map<string, string>();

  constructor(private readonly adapterCreator: (guildId: string) => DiscordGatewayAdapterCreator) {}

  /** 길드별 재생 큐에 버퍼를 넣고 재생을 트리거. */
  async play(
    guildId: string,
    voiceChannelId: string | null,
    buffer: Buffer,
    playStreamId: string,
  ): Promise<void> {
    let connection = this.connections.get(guildId);
    if (connection && voiceChannelId && this.channelIds.get(guildId) !== voiceChannelId) {
      logger.info('voice channel changed; replacing connection', { guildId, from: this.channelIds.get(guildId), to: voiceChannelId });
      this.disconnect(guildId);
      connection = undefined;
    }
    if (connection?.state.status === VoiceConnectionStatus.Disconnected) {
      if (!voiceChannelId) throw new Error(`Missing voice channel for guild ${guildId}`);

      logger.info('new playback requested while disconnected; reconnecting immediately', {
        guildId,
        playStreamId,
      });
      this.connections.delete(guildId);
      this.clearGuild(
        guildId,
        new Error(`Replacing disconnected voice connection for guild ${guildId}`),
      );
      connection.destroy();
      connection = this.connect(guildId, voiceChannelId);
    }
    if (!connection) {
      if (!voiceChannelId) throw new Error(`Missing voice channel for guild ${guildId}`);
      connection = this.connect(guildId, voiceChannelId);
    }
    logger.info('waiting for voice connection', {
      guildId,
      playStreamId,
      status: connection.state.status,
    });
    try {
      await entersState(connection, VoiceConnectionStatus.Ready, CONNECTION_TIMEOUT_MS);
    } catch (err) {
      if (!voiceChannelId) throw err;

      // Gateway 재시작 중에는 Redis Pub/Sub로 전달되던 기존 adapter 신호가 유실될 수 있다.
      // signalling 상태의 연결을 재사용하지 말고 새 adapter로 VOICE_STATE_UPDATE를 다시 요청한다.
      logger.warn('voice connection did not become ready; reconnecting', {
        guildId,
        playStreamId,
        status: connection.state.status,
        err,
      });
      connection.destroy();
      connection = this.connect(guildId, voiceChannelId);
      logger.info('waiting for reconnected voice connection', {
        guildId,
        playStreamId,
        status: connection.state.status,
      });
      await entersState(connection, VoiceConnectionStatus.Ready, CONNECTION_TIMEOUT_MS);
    }
    logger.info('voice connection ready for playback', { guildId, playStreamId });

    await new Promise<void>((resolve, reject) => {
      const q = this.queues.get(guildId) ?? [];
      q.push({ playStreamId, buffer, resolve, reject });
      this.queues.set(guildId, q);
      logger.info('audio queued', { guildId, playStreamId, queueLength: q.length });
      void this.drain(guildId);
    });
  }

  /** 길드의 음성 채널에 연결하고 플레이어를 구독. */
  connect(guildId: string, voiceChannelId: string): VoiceConnection {
    const existing = this.connections.get(guildId);
    if (existing) {
      return existing;
    }

    const conn = joinVoiceChannel({
      guildId,
      channelId: voiceChannelId,
      adapterCreator: this.adapterCreator(guildId),
      selfDeaf: true,
      selfMute: false,
    });
    this.connections.set(guildId, conn);
    this.channelIds.set(guildId, voiceChannelId);
    conn.on('error', (e) => logger.error('voice connection error', { guildId, err: e }));
    conn.on('stateChange', (oldState, newState) => {
      logger.info('voice connection state changed', {
        guildId,
        from: oldState.status,
        to: newState.status,
      });

      if (newState.status === VoiceConnectionStatus.Disconnected) {
        void this.handleDisconnected(guildId, conn);
      } else if (
        newState.status === VoiceConnectionStatus.Destroyed
        && this.connections.get(guildId) === conn
      ) {
        this.connections.delete(guildId);
        this.channelIds.delete(guildId);
        this.clearGuild(guildId, new Error(`Voice connection was destroyed for guild ${guildId}`));
      }
    });

    const player = createAudioPlayer();
    player.on('error', (e) => logger.error('audio player error', { guildId, err: e }));
    player.on('stateChange', (oldState, newState) => {
      logger.info('audio player state changed', {
        guildId,
        from: oldState.status,
        to: newState.status,
      });
    });
    this.players.set(guildId, player);
    conn.subscribe(player);

    return conn;
  }

  /** 길드 연결 해제. */
  disconnect(guildId: string): void {
    const conn = this.connections.get(guildId);
    this.connections.delete(guildId);
    this.channelIds.delete(guildId);
    conn?.destroy();
    this.clearGuild(guildId, new Error(`Voice connection was closed for guild ${guildId}`));
  }

  destroy(): void {
    for (const guildId of [...this.connections.keys()]) this.disconnect(guildId);
    for (const guildId of [...this.queues.keys()]) this.clearGuild(guildId, new Error('Voice leader stopped'));
    this.connections.clear(); this.channelIds.clear(); this.players.clear(); this.queues.clear(); this.playing.clear(); this.cancelActive.clear();
  }

  /** 일시적인 네트워크 단절은 복구를 기다리고, 강제 퇴장 등은 모든 재생 작업을 정리한다. */
  private async handleDisconnected(guildId: string, conn: VoiceConnection): Promise<void> {
    try {
      await Promise.race([
        entersState(conn, VoiceConnectionStatus.Signalling, DISCONNECT_RECOVERY_TIMEOUT_MS),
        entersState(conn, VoiceConnectionStatus.Connecting, DISCONNECT_RECOVERY_TIMEOUT_MS),
      ]);
      logger.info('voice connection recovery started', { guildId, status: conn.state.status });
    } catch {
      // 대기 중 새 재생 요청이 기존 연결을 교체했다면 새 연결의 상태를 건드리지 않는다.
      if (this.connections.get(guildId) !== conn) return;

      this.connections.delete(guildId);
      this.channelIds.delete(guildId);
      if (conn.state.status !== VoiceConnectionStatus.Destroyed) conn.destroy();
      this.clearGuild(
        guildId,
        new Error(`Bot was disconnected from the voice channel in guild ${guildId}`),
      );
      logger.warn('voice connection could not recover; playback cleared', { guildId });
    }
  }

  private clearGuild(guildId: string, error: Error): void {
    this.cancelActive.get(guildId)?.(error);
    this.cancelActive.delete(guildId);

    const queue = this.queues.get(guildId) ?? [];
    for (const item of queue) item.reject(error);

    this.players.get(guildId)?.stop(true);
    this.players.delete(guildId);
    this.queues.delete(guildId);
    this.playing.set(guildId, false);
  }

  private async drain(guildId: string): Promise<void> {
    if (this.playing.get(guildId)) {
      logger.debug('audio drain already active', { guildId });
      return;
    }
    const q = this.queues.get(guildId);
    if (!q || q.length === 0) return;

    const item = q.shift()!;
    this.playing.set(guildId, true);
    logger.info('audio drain started', {
      guildId,
      playStreamId: item.playStreamId,
      remainingQueueLength: q.length,
    });

    try {
      const conn = this.connections.get(guildId);
      const player = this.players.get(guildId);
      if (!conn || !player) {
        throw new Error(`Voice connection is unavailable for guild ${guildId}`);
      }
      conn.subscribe(player);

      // gTTS 출력은 MP3. FFmpeg가 MP3를 Opus로 변환.
      const resource = createAudioResource(Readable.from(item.buffer), {
        inputType: StreamType.Arbitrary,
      });

      await new Promise<void>((resolve, reject) => {
        const done = () => {
          cleanup();
          resolve();
        };
        const failed = (error: Error) => {
          cleanup();
          reject(error);
        };
        const cleanup = () => {
          player.off(AudioPlayerStatus.Idle, done);
          player.off('error', failed);
          if (this.cancelActive.get(guildId) === failed) this.cancelActive.delete(guildId);
        };
        this.cancelActive.set(guildId, failed);
        player.once(AudioPlayerStatus.Idle, done);
        player.once('error', failed);
        logger.info('audio resource starting', {
          guildId,
          playStreamId: item.playStreamId,
          bytes: item.buffer.length,
          playerStatus: player.state.status,
          connectionStatus: conn.state.status,
        });
        player.play(resource);
      });

      logger.info('audio resource completed', { guildId, playStreamId: item.playStreamId });
      item.resolve();
    } catch (err) {
      logger.error('audio drain failed', { guildId, playStreamId: item.playStreamId, err });
      item.reject(err instanceof Error ? err : new Error(String(err)));
    } finally {
      this.playing.set(guildId, false);
      logger.info('audio drain released', {
        guildId,
        playStreamId: item.playStreamId,
        remainingQueueLength: this.queues.get(guildId)?.length ?? 0,
      });
      void this.drain(guildId);
    }
  }
}