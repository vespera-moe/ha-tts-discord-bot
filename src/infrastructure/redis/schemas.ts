import { z } from 'zod';

export const redisStreamIdSchema = z.string().regex(/^\d+-\d+$/, 'invalid Redis stream id');
const redisFieldArraySchema = z.array(z.string()).refine((fields) => fields.length % 2 === 0, {
  message: 'stream fields must contain key/value pairs',
});
export const redisStreamEntrySchema = z.tuple([redisStreamIdSchema, redisFieldArraySchema]);
const redisStreamEntriesSchema = z.array(redisStreamEntrySchema);

export const xreadgroupResponseSchema = z.null().or(z.array(z.tuple([
  z.string(),
  redisStreamEntriesSchema,
])));

export const xautoclaimResponseSchema = z.tuple([
  redisStreamIdSchema,
  redisStreamEntriesSchema,
  z.array(redisStreamIdSchema).optional(),
]);

export const xpendingDetailsResponseSchema = z.array(z.tuple([
  redisStreamIdSchema,
  z.string(),
  z.number().int().nonnegative(),
  z.number().int().positive(),
]));

export const luaIntegerResultSchema = z.union([z.literal(0), z.literal(1), z.literal('0'), z.literal('1')])
  .transform((value) => value === 1 || value === '1');
export const luaStreamIdResultSchema = redisStreamIdSchema;
export const enqueueLuaResultSchema = z.tuple([redisStreamIdSchema, z.string().regex(/^\d{20}:\d+-\d+$/)]);

const fieldsToRecord = (fields: string[]): Record<string, string> => {
  const record: Record<string, string> = {};
  for (let index = 0; index < fields.length; index += 2) record[fields[index]!] = fields[index + 1]!;
  return record;
};

const nullableChannelSchema = z.string().transform((value) => value || null);
const timestampSchema = z.string().regex(/^\d+$/).transform((value, context) => {
  const timestamp = Number(value);
  if (!Number.isSafeInteger(timestamp)) {
    context.addIssue({ code: 'custom', message: 'timestamp must be a safe integer' });
    return z.NEVER;
  }
  return timestamp;
});

export const ttsRequestFieldsSchema = z.array(z.string())
  .refine((fields) => fields.length % 2 === 0, { message: 'fields must contain key/value pairs' })
  .transform(fieldsToRecord)
  .pipe(z.object({
    guildId: z.string().min(1),
    voiceChannelId: nullableChannelSchema,
    text: z.string().min(1),
    orderKey: z.string().regex(/^\d{20}$/),
  }));

export const ttsPlayFieldsSchema = z.array(z.string())
  .refine((fields) => fields.length % 2 === 0, { message: 'fields must contain key/value pairs' })
  .transform(fieldsToRecord)
  .pipe(z.object({
    requestId: redisStreamIdSchema,
    guildId: z.string().min(1),
    voiceChannelId: nullableChannelSchema,
    audioKey: z.string().min(1),
    completedAt: timestampSchema,
  }));

export const persistedBase64AudioSchema = z.string().min(1).refine((value) => {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return false;
  return Buffer.from(value, 'base64').toString('base64') === value;
}, 'invalid canonical base64 audio');