if not redis.call('GET', KEYS[3]) then
  local id = redis.call('XADD', KEYS[1], 'MAXLEN', '~', ARGV[1], '*',
    'playId', ARGV[2], 'requestId', ARGV[3], 'guildId', ARGV[4],
    'audioKey', ARGV[5], 'reason', ARGV[6], 'failedAt', ARGV[7])
  redis.call('SET', KEYS[3], id)
end
redis.call('XACK', KEYS[2], ARGV[8], ARGV[2])
redis.call('XDEL', KEYS[2], ARGV[2])
redis.call('DEL', ARGV[5])
return 1