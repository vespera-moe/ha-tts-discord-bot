#!/bin/bash
# manager 노드에 docker-compose.yml 전송 후 stack 배포
# 사용: ./scripts/deploy.sh
set -euo pipefail

cd "$(dirname "$0")/../.."  # 프로젝트 루트로 이동

MANAGER="${MANAGER:-tts-manager-1}"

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
multipass transfer docker-compose.yml "$MANAGER:/home/ubuntu/docker-compose.yml"

# .env 파일도 전송 (compose에서 env_file로 읽게)
echo "==> Sending .env to $MANAGER..."
multipass transfer .env "$MANAGER:/home/ubuntu/.env"

# stack 배포
echo "==> Deploying stack..."
multipass exec "$MANAGER" -- bash -c '
  cd /home/ubuntu
  set -a
  source .env
  set +a
  export DISCORD_TOKEN
  export TTS_ENGINE
  export LOG_LEVEL
  export GATEWAY_IMAGE=tts-gateway:latest
  export WORKER_IMAGE=tts-worker:latest
  export VOICE_IMAGE=tts-voice:latest
  export MELOTTS_IMAGE=melotts-service:latest
  sudo --preserve-env=DISCORD_TOKEN,TTS_ENGINE,LOG_LEVEL,GATEWAY_IMAGE,WORKER_IMAGE,VOICE_IMAGE,MELOTTS_IMAGE docker stack deploy -c docker-compose.yml tts
'

echo "==> Waiting for services to start..."
sleep 5
multipass exec "$MANAGER" -- sudo docker stack services tts

echo ""
echo "==> Done. 상태 확인:"
echo "    multipass exec $MANAGER -- docker stack ps tts"
echo "    multipass exec $MANAGER -- docker service logs tts_bot-gateway"