#!/bin/bash
# manager 노드에 docker-compose.yml 전송 후 stack 배포
# 사용: ./scripts/deploy.sh
set -euo pipefail

cd "$(dirname "$0")/../.."  # 프로젝트 루트로 이동

MANAGER="${MANAGER:-tts-manager-1}"
IMAGE_TAG="${IMAGE_TAG:-}"
if [[ -z "$IMAGE_TAG" || "$IMAGE_TAG" == "latest" ]]; then
  echo "ERROR: build 때 사용한 latest가 아닌 IMAGE_TAG를 지정하세요." >&2
  exit 1
fi

# .env 파일이 있으면 환경변수로 읽어 compose에 주입
if [ ! -f .env ]; then
  echo "ERROR: .env 파일이 없습니다. .env.example을 복사해 설정하세요." >&2
  exit 1
fi

# .env에서 필요한 변수 추출 (compose env_file 대신 직접 주입)
set -a
source .env
set +a

# docker-compose.yml을 manager로 전송
echo "==> Sending docker-compose.yml to $MANAGER..."
REMOTE_COMPOSE_TMP="/home/ubuntu/docker-compose.$(date +%s%N).yml"
multipass transfer docker-compose.yml "$MANAGER:$REMOTE_COMPOSE_TMP"
multipass exec "$MANAGER" -- mv "$REMOTE_COMPOSE_TMP" /home/ubuntu/docker-compose.yml </dev/null
echo "==> docker-compose.yml sent."
unset REMOTE_COMPOSE_TMP

# 토큰은 manager 디스크에 .env로 복사하지 않고 Swarm secret으로 갱신합니다.
if [[ -z "${DISCORD_TOKEN:-}" || "$DISCORD_TOKEN" == "your-bot-token-here" ]]; then
  echo "ERROR: .env에 실제 DISCORD_TOKEN을 설정하세요." >&2
  exit 1
fi
SECRET_NAME="discord_token"
echo "==> Checking $SECRET_NAME secret..."
EXISTING_SECRET="$(multipass exec "$MANAGER" -- sudo docker secret ls --filter "name=$SECRET_NAME" --format '{{.Name}}')"
if [[ "$EXISTING_SECRET" == "$SECRET_NAME" ]]; then
  echo "==> Reusing existing $SECRET_NAME secret."
else
  echo "==> Creating $SECRET_NAME secret..."
  LOCAL_SECRET_TMP="$(mktemp)"
  REMOTE_SECRET_TMP="/home/ubuntu/.discord-token.$(date +%s%N)"
  chmod 600 "$LOCAL_SECRET_TMP"
  printf '%s' "$DISCORD_TOKEN" > "$LOCAL_SECRET_TMP"
  multipass transfer "$LOCAL_SECRET_TMP" "$MANAGER:$REMOTE_SECRET_TMP"
  rm -f "$LOCAL_SECRET_TMP"
  multipass exec "$MANAGER" -- sh -c \
    'sudo timeout --foreground 15s docker secret create "$1" "$2" >/dev/null; result=$?; rm -f "$2"; exit "$result"' \
    sh "$SECRET_NAME" "$REMOTE_SECRET_TMP" </dev/null
  unset LOCAL_SECRET_TMP REMOTE_SECRET_TMP
fi
unset EXISTING_SECRET

# stack 배포
echo "==> Deploying stack..."
export GATEWAY_IMAGE="tts-gateway:${IMAGE_TAG}"
export WORKER_IMAGE="tts-worker:${IMAGE_TAG}"
export VOICE_IMAGE="tts-voice:${IMAGE_TAG}"
export MELOTTS_IMAGE="melotts-service:${IMAGE_TAG}"
export REDIS_IMAGE="${REDIS_IMAGE:-redis:7.4.2-alpine}"
ENV_NAMES="GATEWAY_IMAGE,WORKER_IMAGE,VOICE_IMAGE,MELOTTS_IMAGE,REDIS_IMAGE,TTS_ENGINE,LOG_LEVEL,MELOTTS_SPEED,MELOTTS_TIMEOUT_MS,MELOTTS_MAX_TEXT_LENGTH,MELOTTS_SPEAKER,LEADER_LEASE_MS,LEADER_RENEW_MS,BOT_PREFIX,AUDIO_TTL,QUEUE_CLAIM_IDLE_MS,QUEUE_MAX_DELIVERIES,QUEUE_RETRY_BASE_MS,PROCESSING_LEASE_MS,STREAM_MAX_LEN,DLQ_MAX_LEN"
ENV_ARGS=()
while IFS= read -r name; do
  value="${!name:-}"
  if [[ -n "$value" && "$value" != "''" && "$value" != '""' ]]; then
    ENV_ARGS+=("$name=$value")
  fi
done < <(printf '%s\n' "$ENV_NAMES" | tr ',' '\n')
multipass exec "$MANAGER" -- sudo env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin "${ENV_ARGS[@]}" \
  timeout --foreground 60s docker stack deploy --resolve-image never -c /home/ubuntu/docker-compose.yml tts </dev/null
unset ENV_ARGS value

echo "==> Waiting for services to start..."
sleep 5
multipass exec "$MANAGER" -- sudo timeout --foreground 15s docker stack services tts </dev/null

echo ""
echo "==> Done. 상태 확인:"
echo "    multipass exec $MANAGER -- docker stack ps tts"
echo "    multipass exec $MANAGER -- docker service logs tts_bot-gateway"