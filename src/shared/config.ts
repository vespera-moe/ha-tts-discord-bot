import 'dotenv/config';

function required(key: string, fallback?: string): string {
  const v = process.env[key] ?? fallback;
  if (v === undefined) {
    throw new Error(`Missing required env var: ${key}`);
  }
  return v;
}

function int(key: string, fallback: number): number {
  const v = process.env[key];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`Invalid int for ${key}: ${v}`);
  return n;
}

function float(key: string, fallback: number): number {
  const v = process.env[key];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`Invalid number for ${key}: ${v}`);
  return n;
}

function csv(key: string): string[] {
  return (process.env[key] ?? '').split(',').map((value) => value.trim()).filter(Boolean);
}

export const config = {
  discordToken: required('DISCORD_TOKEN', ''),
  redisUrl: required('REDIS_URL', 'redis://localhost:6379'),
  redisMode: (process.env.REDIS_MODE ?? 'standalone') as 'standalone' | 'sentinel',
  redisMasterName: process.env.REDIS_MASTER_NAME ?? 'tts-master',
  redisSentinels: csv('REDIS_SENTINELS'),
  ttsEngine: required('TTS_ENGINE', 'melotts'),
  googleCredentials: process.env.GOOGLE_APPLICATION_CREDENTIALS,
  azureSpeechKey: process.env.AZURE_SPEECH_KEY,
  azureSpeechRegion: process.env.AZURE_SPEECH_REGION,
  voicevoxUrl: process.env.VOICEVOX_URL ?? 'http://localhost:50021',
  melottsUrl: process.env.MELOTTS_URL ?? 'http://melotts:8000',
  melottsSpeed: float('MELOTTS_SPEED', 1),
  melottsTimeoutMs: int('MELOTTS_TIMEOUT_MS', 120_000),
  leaderLeaseMs: int('LEADER_LEASE_MS', 10_000),
  leaderRenewMs: int('LEADER_RENEW_MS', 3_000),
  botPrefix: required('BOT_PREFIX', '!'),
  audioTtl: int('AUDIO_TTL', 300),
  logLevel: (process.env.LOG_LEVEL ?? 'info') as 'debug' | 'info' | 'warn' | 'error',
} as const;

export type Role = 'gateway' | 'tts-worker' | 'voice';

export function resolveRole(): Role {
  const fromArg = process.argv.find((a) => a.startsWith('--role='))?.split('=')[1];
  const role = (fromArg ?? process.env.ROLE ?? 'gateway') as Role;
  if (role !== 'gateway' && role !== 'tts-worker' && role !== 'voice') {
    throw new Error(`Invalid role: ${role}. Must be 'gateway', 'tts-worker', or 'voice'`);
  }
  return role;
}