#!/bin/bash
# 호스트에서 Docker 이미지 빌드 후 각 노드에 전송
# 사용: ./scripts/build-and-push.sh
set -euo pipefail

cd "$(dirname "$0")/../.."  # 프로젝트 루트로 이동

NODES=(
  tts-manager-1
  tts-manager-2
  tts-manager-3
  tts-worker-1
  tts-worker-2
  tts-worker-3
)
IMAGES=(
  "tts-gateway:latest|services/gateway/Dockerfile|tts-gateway"
  "tts-worker:latest|services/worker/Dockerfile|tts-worker"
  "tts-voice:latest|services/voice/Dockerfile|tts-voice"
  "melotts-service:latest|services/melotts/Dockerfile|melotts-service"
)

for SPEC in "${IMAGES[@]}"; do
  IFS='|' read -r IMAGE_NAME DOCKERFILE BASENAME <<< "$SPEC"
  TAR_FILE="/tmp/${BASENAME}.tar"

  echo "==> Building $IMAGE_NAME..."
  docker build -f "$DOCKERFILE" -t "$IMAGE_NAME" .
  echo "==> Saving image to $TAR_FILE..."
  docker save "$IMAGE_NAME" -o "$TAR_FILE"

  for NODE in "${NODES[@]}"; do
    echo "==> Transferring $IMAGE_NAME to $NODE..."
    multipass transfer "$TAR_FILE" "$NODE:/tmp/${BASENAME}.tar"
    multipass exec "$NODE" -- sudo docker load -i "/tmp/${BASENAME}.tar"
    multipass exec "$NODE" -- rm "/tmp/${BASENAME}.tar"
  done

  rm -f "$TAR_FILE"
done

echo "==> Done. All service images are available on all nodes."