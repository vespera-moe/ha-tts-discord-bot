import { Client, GatewayIntentBits, Events } from 'discord.js';
import { config } from '../../shared/config.js';
import { logger } from '../../shared/logger.js';
import type { EnqueueTtsUseCase } from '../../application/usecases/EnqueueTtsUseCase.js';
import type { DiscordGatewayVoiceBridge } from '../../infrastructure/discord/RedisVoiceBridge.js';

/**
 * 게이트웨이 프레젠터.
 * discord.js 클라이언트를 운영하고, 유스케이스에 입력을 전달한다.
 */
export class GatewayPresenter {
  private stopped = new Promise<void>((resolve) => { this.resolveStopped = resolve; });
  private resolveStopped!: () => void;

  constructor(
    private readonly client: Client,
    private readonly enqueueUseCase: EnqueueTtsUseCase,
    private readonly voiceBridge: DiscordGatewayVoiceBridge,
  ) {}

  async start(): Promise<void> {
    this.client.on(Events.ClientReady, (c) => {
      logger.info(`gateway ready`, { user: c.user.tag, guilds: c.guilds.cache.size });
    });

    this.client.on(Events.MessageCreate, (msg) => {
      void (async () => {
      if (msg.author.bot) return;
      if (!msg.inGuild()) return;
      if (!msg.content.startsWith(config.botPrefix)) return;
      const text = msg.content.slice(config.botPrefix.length).trim();
      if (!text) return;

      const vc = msg.member?.voice?.channel;
      if (!vc) {
        logger.warn('user not in voice channel, cannot play', { guildId: msg.guildId });
        return;
      }

      await this.enqueueUseCase.execute({
        guildId: msg.guildId,
        voiceChannelId: vc.id,
        text,
      });
      })().catch((error) => logger.error('message enqueue failed', { guildId: msg.guildId, error }));
    });

    await this.voiceBridge.start();
    await this.client.login(config.discordToken);
    await this.stopped;
  }

  async stop(): Promise<void> {
    await this.voiceBridge.stop();
    await this.client.destroy();
    this.resolveStopped();
  }
}

export function createGatewayClient(): Client {
  return new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.MessageContent,
    ],
  });
}