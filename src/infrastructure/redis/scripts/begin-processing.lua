if redis.call('ZRANGE', KEYS[1], 0, 0)[1] ~= ARGV[1] then
  return 0
end
if not redis.call('SET', KEYS[2], ARGV[2], 'NX', 'PX', ARGV[3]) then
  return 0
end
local attempts = redis.call('HINCRBY', KEYS[3], ARGV[4], 1)
return attempts