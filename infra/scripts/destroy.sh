#!/bin/bash
# 전체 인프라 정리: stack 삭제 → swarm leave → VM 삭제
# 사용: ./scripts/destroy.sh
set -euo pipefail

MANAGER="${MANAGER:-tts-manager-1}"

echo "==> Removing stack..."
multipass exec "$MANAGER" -- docker stack rm tts 2>/dev/null || true
sleep 3

echo "==> Removing VMs..."
cd "$(dirname "$0")/.."
terraform destroy -auto-approve -parallelism=1

echo "==> Cleanup complete."