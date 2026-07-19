import type Redis from 'ioredis';
import type {
  DiscordGatewayAdapterCreator,
  DiscordGatewayAdapterLibraryMethods,
} from '@discordjs/voice';
import type { Client, Guild } from 'discord.js';
import { logger } from '../../shared/logger.js';

const OUTBOUND_CHANNEL = 'voice:gateway:out';
const INBOUND_CHANNEL = 'voice:gateway:in';

interface VoiceBridgeMessage {
  guildId: string;
  payload: unknown;
}

/** Voice 프로세스에서 사용하는 원격 Discord Gateway adapter. */
export class RedisVoiceAdapterBridge {
  private readonly adapters = new Map<string, DiscordGatewayAdapterLibraryMethods>();

  constructor(
    private readonly publisher: Redis,
    private readonly subscriber: Redis,
  ) {}

  async start(): Promise<void> {
    await this.subscriber.subscribe(INBOUND_CHANNEL);
    this.subscriber.on('message', (channel, raw) => {
      if (channel !== INBOUND_CHANNEL) return;
      try {
        const message = JSON.parse(raw) as VoiceBridgeMessage;
        const methods = this.adapters.get(message.guildId);
        if (!methods) return;
        const payload = message.payload as { t?: string; d?: unknown };
        if (payload.t === 'VOICE_SERVER_UPDATE') {
          methods.onVoiceServerUpdate(payload.d as Parameters<typeof methods.onVoiceServerUpdate>[0]);
        } else if (payload.t === 'VOICE_STATE_UPDATE') {
          methods.onVoiceStateUpdate(payload.d as Parameters<typeof methods.onVoiceStateUpdate>[0]);
        }
      } catch (err) {
        logger.warn('invalid inbound voice bridge message', { err });
      }
    });
  }

  createAdapter(guildId: string): DiscordGatewayAdapterCreator {
    return (methods) => {
      this.adapters.set(guildId, methods);
      return {
        sendPayload: (payload) => {
          void this.publisher.publish(OUTBOUND_CHANNEL, JSON.stringify({ guildId, payload }))
            .catch((err) => logger.error('voice payload publish failed', { guildId, err }));
          return true;
        },
        destroy: () => {
          if (this.adapters.get(guildId) === methods) this.adapters.delete(guildId);
        },
      };
    };
  }
}

/** Gateway 프로세스에서 Redis와 discord.js adapter를 중계한다. */
export class DiscordGatewayVoiceBridge {
  private readonly adapters = new Map<string, ReturnType<Guild['voiceAdapterCreator']>>();

  constructor(
    private readonly client: Client,
    private readonly publisher: Redis,
    private readonly subscriber: Redis,
  ) {}

  async start(): Promise<void> {
    await this.subscriber.subscribe(OUTBOUND_CHANNEL);
    this.subscriber.on('message', (_channel, raw) => {
      void this.forward(raw);
    });
  }

  stop(): void {
    for (const adapter of this.adapters.values()) adapter.destroy();
    this.adapters.clear();
  }

  private async forward(raw: string): Promise<void> {
    try {
      const message = JSON.parse(raw) as VoiceBridgeMessage;
      const guild = this.client.guilds.cache.get(message.guildId)
        ?? await this.client.guilds.fetch(message.guildId);
      let adapter = this.adapters.get(message.guildId);
      if (!adapter) {
        adapter = guild.voiceAdapterCreator({
          onVoiceServerUpdate: (data) => this.publishInbound(message.guildId, 'VOICE_SERVER_UPDATE', data),
          onVoiceStateUpdate: (data) => this.publishInbound(message.guildId, 'VOICE_STATE_UPDATE', data),
          destroy: () => this.adapters.delete(message.guildId),
        });
        this.adapters.set(message.guildId, adapter);
      }
      if (!adapter.sendPayload(message.payload)) {
        logger.warn('Discord rejected voice gateway payload', { guildId: message.guildId });
      }
    } catch (err) {
      logger.error('voice gateway bridge failed', { err });
    }
  }

  private publishInbound(guildId: string, type: string, data: unknown): void {
    const payload = { t: type, d: data };
    void this.publisher.publish(INBOUND_CHANNEL, JSON.stringify({ guildId, payload }))
      .catch((err) => logger.error('voice event publish failed', { guildId, err }));
  }
}