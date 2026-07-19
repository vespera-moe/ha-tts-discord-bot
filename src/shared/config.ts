import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { z } from 'zod';

const integer = (fallback: number, min: number, max = Number.MAX_SAFE_INTEGER) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

export const sentinelEndpointSchema = z.string().regex(
  /^[^:]+:(?:[1-9]\d{0,3}|[1-5]\d{4}|6[0-4]\d{3}|65[0-4]\d{2}|655[0-2]\d|6553[0-5])$/,
  'must be host:port with a port between 1 and 65535',
);

export const envSchema = z.object({
  DISCORD_TOKEN: z.string().trim().optional(),
  DISCORD_TOKEN_FILE: z.string().trim().optional(),
  REDIS_URL: z.url().default('redis://localhost:6379'),
  REDIS_MODE: z.enum(['standalone', 'sentinel']).default('standalone'),
  REDIS_MASTER_NAME: z.string().trim().min(1).default('tts-master'),
  REDIS_SENTINELS: z.string().default('').transform((value, context) => {
    const endpoints = value.split(',').map((item) => item.trim()).filter(Boolean);
    for (const endpoint of endpoints) {
      const result = sentinelEndpointSchema.safeParse(endpoint);
      if (!result.success) {
        context.addIssue({
          code: 'custom',
          message: `invalid sentinel endpoint "${endpoint}": ${result.error.issues[0]?.message}`,
        });
      }
    }
    return endpoints.map((endpoint) => {
      const separator = endpoint.lastIndexOf(':');
      return { host: endpoint.slice(0, separator), port: Number(endpoint.slice(separator + 1)) };
    });
  }),
  TTS_ENGINE: z.enum(['gtts', 'melotts']).default('melotts'),
  GOOGLE_APPLICATION_CREDENTIALS: z.string().optional(),
  AZURE_SPEECH_KEY: z.string().optional(),
  AZURE_SPEECH_REGION: z.string().optional(),
  VOICEVOX_URL: z.url().default('http://localhost:50021'),
  MELOTTS_URL: z.url().default('http://melotts:8000'),
  MELOTTS_SPEED: z.coerce.number().min(0.1).max(3).default(1),
  MELOTTS_TIMEOUT_MS: integer(120_000, 1_000),
  LEADER_LEASE_MS: integer(10_000, 1_000),
  LEADER_RENEW_MS: integer(3_000, 100),
  BOT_PREFIX: z.string().min(1).default('!'),
  AUDIO_TTL: integer(300, 1),
  QUEUE_CLAIM_IDLE_MS: integer(150_000, 1),
  QUEUE_MAX_DELIVERIES: integer(5, 1, 100),
  QUEUE_RETRY_BASE_MS: integer(500, 10, 60_000),
  PROCESSING_LEASE_MS: integer(30_000, 1_000),
  STREAM_MAX_LEN: integer(100_000, 100),
  DLQ_MAX_LEN: integer(10_000, 10),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
}).superRefine((env, context) => {
  if (env.LEADER_RENEW_MS * 2 >= env.LEADER_LEASE_MS) {
    context.addIssue({
      code: 'custom',
      path: ['LEADER_RENEW_MS'],
      message: 'must be less than half of LEADER_LEASE_MS',
    });
  }
  if (env.QUEUE_CLAIM_IDLE_MS <= env.MELOTTS_TIMEOUT_MS) {
    context.addIssue({
      code: 'custom',
      path: ['QUEUE_CLAIM_IDLE_MS'],
      message: 'must be greater than MELOTTS_TIMEOUT_MS',
    });
  }
  if (env.REDIS_MODE === 'sentinel' && env.REDIS_SENTINELS.length === 0) {
    context.addIssue({
      code: 'custom',
      path: ['REDIS_SENTINELS'],
      message: 'at least one endpoint is required in sentinel mode',
    });
  }
});

const env = envSchema.parse(process.env);

function discordToken(): string {
  if (env.DISCORD_TOKEN) return env.DISCORD_TOKEN;
  if (!env.DISCORD_TOKEN_FILE) return '';
  try {
    return readFileSync(env.DISCORD_TOKEN_FILE, 'utf8').trim();
  } catch (error) {
    throw new Error(`Unable to read DISCORD_TOKEN_FILE ${env.DISCORD_TOKEN_FILE}: ${String(error)}`);
  }
}

export const config = {
  discordToken: discordToken(),
  redisUrl: env.REDIS_URL,
  redisMode: env.REDIS_MODE,
  redisMasterName: env.REDIS_MASTER_NAME,
  redisSentinels: env.REDIS_SENTINELS,
  ttsEngine: env.TTS_ENGINE,
  googleCredentials: env.GOOGLE_APPLICATION_CREDENTIALS,
  azureSpeechKey: env.AZURE_SPEECH_KEY,
  azureSpeechRegion: env.AZURE_SPEECH_REGION,
  voicevoxUrl: env.VOICEVOX_URL,
  melottsUrl: env.MELOTTS_URL,
  melottsSpeed: env.MELOTTS_SPEED,
  melottsTimeoutMs: env.MELOTTS_TIMEOUT_MS,
  leaderLeaseMs: env.LEADER_LEASE_MS,
  leaderRenewMs: env.LEADER_RENEW_MS,
  botPrefix: env.BOT_PREFIX,
  audioTtl: env.AUDIO_TTL,
  queueClaimIdleMs: env.QUEUE_CLAIM_IDLE_MS,
  queueMaxDeliveries: env.QUEUE_MAX_DELIVERIES,
  queueRetryBaseMs: env.QUEUE_RETRY_BASE_MS,
  processingLeaseMs: env.PROCESSING_LEASE_MS,
  streamMaxLen: env.STREAM_MAX_LEN,
  dlqMaxLen: env.DLQ_MAX_LEN,
  logLevel: env.LOG_LEVEL,
} as const;

export const roleSchema = z.enum(['gateway', 'tts-worker', 'voice']);
export type Role = z.infer<typeof roleSchema>;

export function resolveRole(): Role {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: { role: { type: 'string' } },
    strict: true,
  });
  return roleSchema.parse(values.role ?? process.env.ROLE ?? 'gateway');
}
