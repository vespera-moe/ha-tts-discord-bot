local sequence = redis.call('INCR', KEYS[2])
local orderPrefix = string.format('%020d', sequence)
local id = redis.call('XADD', KEYS[1], '*',
  'guildId', ARGV[1], 'voiceChannelId', ARGV[2], 'text', ARGV[3],
  'orderKey', orderPrefix)
local orderKey = orderPrefix .. ':' .. id
redis.call('ZADD', KEYS[3], 0, orderKey)
return {id, orderKey}
