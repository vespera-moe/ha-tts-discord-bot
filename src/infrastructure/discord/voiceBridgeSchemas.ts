import { z } from 'zod';

const guildIdSchema = z.string().min(1);
const gatewayPayloadSchema = z.object({ op: z.number().int() }).passthrough();

export const voiceBridgeOutboundMessageSchema = z.object({
  guildId: guildIdSchema,
  payload: gatewayPayloadSchema,
});

const voiceServerUpdateDataSchema = z.object({
  guild_id: z.string().min(1),
  token: z.string(),
  endpoint: z.string().nullable(),
}).passthrough();

const voiceStateUpdateDataSchema = z.object({
  guild_id: z.string().min(1),
  user_id: z.string().min(1),
  session_id: z.string().min(1),
  channel_id: z.string().nullable(),
  deaf: z.boolean(),
  mute: z.boolean(),
  self_deaf: z.boolean(),
  self_mute: z.boolean(),
  self_stream: z.boolean().optional(),
  self_video: z.boolean(),
  suppress: z.boolean(),
  request_to_speak_timestamp: z.string().nullable(),
}).passthrough();

export const voiceBridgeInboundMessageSchema = z.object({
  guildId: guildIdSchema,
  payload: z.discriminatedUnion('t', [
    z.object({ t: z.literal('VOICE_SERVER_UPDATE'), d: voiceServerUpdateDataSchema }),
    z.object({ t: z.literal('VOICE_STATE_UPDATE'), d: voiceStateUpdateDataSchema }),
  ]),
});

export function parseBridgeJson<T extends z.ZodType>(schema: T, raw: string): z.output<T> {
  return schema.parse(JSON.parse(raw));
}