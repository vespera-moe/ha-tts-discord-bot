import type { Redis } from 'ioredis';
import type {
  DiscordGatewayAdapterCreator,
  DiscordGatewayAdapterLibraryMethods,
} from '@discordjs/voice';
import type { Client, Guild } from 'discord.js';
import { logger } from '../../shared/logger.js';
import {
  parseBridgeJson,
  voiceBridgeInboundMessageSchema,
  voiceBridgeOutboundMessageSchema,
} from './voiceBridgeSchemas.js';

const OUTBOUND_CHANNEL = 'voice:gateway:out';
const INBOUND_CHANNEL = 'voice:gateway:in';

class PublisherReadiness {
  private ready: boolean;

  constructor(private readonly publisher: Redis) {
    this.ready = publisher.status === 'ready';
    publisher.on('ready', this.onReady);
    publisher.on('close', this.onUnavailable);
    publisher.on('end', this.onUnavailable);
    publisher.on('reconnecting', this.onUnavailable);
  }

  get isReady(): boolean { return this.ready && this.publisher.status === 'ready'; }

  publish(channel: string, message: string, context: Record<string, unknown>): boolean {
    if (!this.isReady) return false;
    // Redis publish is asynchronous while Discord's sendPayload contract is synchronous.
    // A rejection after this return cannot be reflected to the caller, so it is logged.
    void this.publisher.publish(channel, message).catch((err) => {
      logger.error('voice bridge publish failed after acceptance', { ...context, err });
    });
    return true;
  }

  private readonly onReady = () => { this.ready = true; };
  private readonly onUnavailable = () => { this.ready = false; };
}

/** Voice 프로세스에서 사용하는 원격 Discord Gateway adapter. */
export class RedisVoiceAdapterBridge {
  private readonly adapters = new Map<string, DiscordGatewayAdapterLibraryMethods>();
  private readonly publisherReadiness: PublisherReadiness;
  private started = false;
  private startPromise: Promise<void> | undefined;
  private stopPromise: Promise<void> | undefined;

  constructor(
    private readonly publisher: Redis,
    private readonly subscriber: Redis,
  ) { this.publisherReadiness = new PublisherReadiness(publisher); }

  private readonly onMessage = (channel: string, raw: string) => {
    if (channel !== INBOUND_CHANNEL) return;
    try {
      const message = parseBridgeJson(voiceBridgeInboundMessageSchema, raw);
      const methods = this.adapters.get(message.guildId);
      if (!methods) return;
      const { payload } = message;
      if (payload.t === 'VOICE_SERVER_UPDATE') methods.onVoiceServerUpdate(payload.d);
      else methods.onVoiceStateUpdate(payload.d);
    } catch (err) { logger.warn('invalid inbound voice bridge message', { err }); }
  };

  async start(): Promise<void> {
    if (this.started) return;
    if (this.startPromise) return this.startPromise;
    this.startPromise = (async () => {
      await this.stopPromise;
      if (this.started) return;
      await this.subscriber.subscribe(INBOUND_CHANNEL);
      this.subscriber.on('message', this.onMessage);
      this.started = true;
    })().finally(() => { this.startPromise = undefined; });
    return this.startPromise;
  }

  async stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    this.stopPromise = (async () => {
      await this.startPromise;
      if (this.started) {
        this.subscriber.off('message', this.onMessage);
        await this.subscriber.unsubscribe(INBOUND_CHANNEL);
        this.started = false;
      }
      this.adapters.clear();
    })().finally(() => { this.stopPromise = undefined; });
    return this.stopPromise;
  }

  createAdapter(guildId: string): DiscordGatewayAdapterCreator {
    return (methods) => {
      this.adapters.set(guildId, methods);
      return {
        sendPayload: (payload) => {
          return this.publisherReadiness.publish(
            OUTBOUND_CHANNEL,
            JSON.stringify({ guildId, payload }),
            { guildId, direction: 'outbound' },
          );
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
  private readonly publisherReadiness: PublisherReadiness;
  private started = false;
  private startPromise: Promise<void> | undefined;
  private stopPromise: Promise<void> | undefined;

  constructor(
    private readonly client: Client,
    private readonly publisher: Redis,
    private readonly subscriber: Redis,
  ) { this.publisherReadiness = new PublisherReadiness(publisher); }

  private readonly onMessage = (channel: string, raw: string) => { if (channel === OUTBOUND_CHANNEL) void this.forward(raw); };

  async start(): Promise<void> {
    if (this.started) return;
    if (this.startPromise) return this.startPromise;
    this.startPromise = (async () => {
      await this.stopPromise;
      if (this.started) return;
      await this.subscriber.subscribe(OUTBOUND_CHANNEL);
      this.subscriber.on('message', this.onMessage);
      this.started = true;
    })().finally(() => { this.startPromise = undefined; });
    return this.startPromise;
  }

  async stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    this.stopPromise = (async () => {
      await this.startPromise;
      if (this.started) {
        this.subscriber.off('message', this.onMessage);
        await this.subscriber.unsubscribe(OUTBOUND_CHANNEL);
        this.started = false;
      }
      for (const adapter of this.adapters.values()) adapter.destroy();
      this.adapters.clear();
    })().finally(() => { this.stopPromise = undefined; });
    return this.stopPromise;
  }

  private async forward(raw: string): Promise<void> {
    try {
      const message = parseBridgeJson(voiceBridgeOutboundMessageSchema, raw);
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

  private publishInbound(guildId: string, type: 'VOICE_SERVER_UPDATE' | 'VOICE_STATE_UPDATE', data: unknown): void {
    const message = voiceBridgeInboundMessageSchema.parse({ guildId, payload: { t: type, d: data } });
    if (!this.publisherReadiness.publish(INBOUND_CHANNEL, JSON.stringify(message), { guildId, direction: 'inbound' })) {
      logger.warn('voice event dropped while Redis publisher unavailable', { guildId, type });
    }
  }
}