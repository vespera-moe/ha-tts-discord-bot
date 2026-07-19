if redis.call('GET', KEYS[6]) ~= ARGV[9] then
  return {0, ''}
end
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
local playId = redis.call('GET', KEYS[2])
if not playId then
  playId = redis.call('XADD', KEYS[3], '*',
    'requestId', ARGV[3], 'guildId', ARGV[4], 'voiceChannelId', ARGV[5],
    'audioKey', KEYS[1], 'completedAt', ARGV[6])
  redis.call('SET', KEYS[2], playId, 'EX', ARGV[2])
end
redis.call('XACK', KEYS[4], ARGV[7], ARGV[3])
redis.call('XDEL', KEYS[4], ARGV[3])
redis.call('ZREM', KEYS[5], ARGV[8])
redis.call('DEL', KEYS[6])
return {1, playId}
