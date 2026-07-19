import { config } from './shared/config.js';
import { redis, createSubscriber, closeRedis } from './infrastructure/redis/client.js';
import {
  RedisAudioStoreRepository,
  RedisTtsPlayQueueRepository,
  RedisTtsQueueRepository,
} from './infrastructure/redis/RedisTtsRepository.js';
import { createTtsEngine } from './infrastructure/tts/factory.js';
import { DiscordVoicePlayer } from './infrastructure/discord/DiscordVoicePlayer.js';
import { EnqueueTtsUseCase } from './application/usecases/EnqueueTtsUseCase.js';
import { ProcessTtsUseCase } from './application/usecases/ProcessTtsUseCase.js';
import { PlayReadyAudioUseCase } from './application/usecases/PlayReadyAudioUseCase.js';
import { createGatewayClient, GatewayPresenter } from './presentation/gateway/GatewayPresenter.js';
import { WorkerPresenter } from './presentation/worker/WorkerPresenter.js';
import { VoicePresenter } from './presentation/voice/VoicePresenter.js';
import { DiscordGatewayVoiceBridge, RedisVoiceAdapterBridge } from './infrastructure/discord/RedisVoiceBridge.js';
import { hostname } from 'node:os';

/**
 * 수동 의존성 주입 컨테이너.
 * 인프라 어댑터를 생성하고 유스케이스/프레젠터에 주입한다.
 * 역할(gateway | tts-worker | voice)에 따라 필요한 객체만 조립.
 */
export async function bootstrap(role: 'gateway' | 'tts-worker' | 'voice') {
  if (role === 'gateway') {
    const queue = new RedisTtsQueueRepository(redis);
    const voiceSubscriber = createSubscriber();
    const client = createGatewayClient();
    const voiceBridge = new DiscordGatewayVoiceBridge(client, redis, voiceSubscriber);

    const enqueueUseCase = new EnqueueTtsUseCase(queue);
    const presenter = new GatewayPresenter(client, enqueueUseCase, voiceBridge);

    return {
      start: () => presenter.start(),
      stop: async () => {
        await presenter.stop();
        await closeRedis();
        await voiceSubscriber.quit().catch(() => {});
      },
    };
  }

  if (role === 'voice') {
    const audio = new RedisAudioStoreRepository(redis);
    const playConsumer = createSubscriber();
    const bridgeSubscriber = createSubscriber();
    const playQueue = new RedisTtsPlayQueueRepository(playConsumer);
    const bridge = new RedisVoiceAdapterBridge(redis, bridgeSubscriber);
    const voice = new DiscordVoicePlayer((guildId) => bridge.createAdapter(guildId));
    const consumer = `voice-${hostname()}-${process.pid}`;
    const playUseCase = new PlayReadyAudioUseCase(playQueue, audio, voice, consumer);
    const presenter = new VoicePresenter(playUseCase);

    return {
      start: async () => {
        await bridge.start();
        await presenter.start();
      },
      stop: async () => {
        presenter.stop();
        await closeRedis();
        await playConsumer.quit().catch(() => {});
        await bridgeSubscriber.quit().catch(() => {});
      },
    };
  }

  // tts-worker
  const queue = new RedisTtsQueueRepository(redis);
  const audio = new RedisAudioStoreRepository(redis);
  const playQueue = new RedisTtsPlayQueueRepository(redis);
  const engine = createTtsEngine();
  const consumer = `${hostname()}-${process.pid}`;

  const processUseCase = new ProcessTtsUseCase(
    queue,
    engine,
    audio,
    playQueue,
    consumer,
    config.audioTtl,
  );
  const presenter = new WorkerPresenter(processUseCase);

  return {
    start: () => presenter.start(),
    stop: async () => {
      presenter.stop();
      await closeRedis();
    },
  };
}