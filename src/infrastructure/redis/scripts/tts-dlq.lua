if redis.call('GET', KEYS[4]) ~= ARGV[9] then return 0 end
if not redis.call('GET', KEYS[5]) then
  local id = redis.call('XADD', KEYS[1], 'MAXLEN', '~', ARGV[1], '*',
    'requestId', ARGV[2], 'guildId', ARGV[3], 'voiceChannelId', ARGV[4],
    'text', ARGV[5], 'reason', ARGV[6], 'failedAt', ARGV[7])
  redis.call('SET', KEYS[5], id)
end
redis.call('XACK', KEYS[2], ARGV[8], ARGV[2])
redis.call('XDEL', KEYS[2], ARGV[2])
redis.call('ZREM', KEYS[3], ARGV[10])
redis.call('DEL', KEYS[4])
return 1