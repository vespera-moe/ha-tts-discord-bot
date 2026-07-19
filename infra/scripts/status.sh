#!/bin/bash
# 노드 상태 + 서비스 상태 + 로그 조회 유틸
# 사용:
#   ./scripts/status.sh          # 전체 노드 + 서비스
#   ./scripts/status.sh logs     # 게이트웨이 로그
#   ./scripts/status.sh worker   # 워커 서비스 상태
#   ./scripts/status.sh voice    # 음성 서비스 로그
#   ./scripts/status.sh melotts  # MeloTTS 서비스 로그
set -euo pipefail

MANAGER="${MANAGER:-tts-manager-1}"

case "${1:-all}" in
  nodes|all)
    echo "==> Swarm nodes:"
    multipass exec "$MANAGER" -- sudo docker node ls
    ;;
  services|all)
    echo ""
    echo "==> Stack services:"
    multipass exec "$MANAGER" -- sudo docker stack services tts
    ;;
  ps|all)
    echo ""
    echo "==> Stack tasks:"
    multipass exec "$MANAGER" -- sudo docker stack ps tts
    ;;
  logs)
    echo "==> Gateway logs (last 50):"
    multipass exec "$MANAGER" -- sudo docker service logs --tail 50 tts_bot-gateway
    ;;
  worker)
    echo "==> Worker logs (last 50):"
    multipass exec "$MANAGER" -- sudo docker service logs --tail 50 tts_tts-worker
    ;;
  voice)
    echo "==> Voice logs (last 50):"
    multipass exec "$MANAGER" -- sudo docker service logs --tail 50 tts_bot-voice
    ;;
  melotts)
    echo "==> MeloTTS logs (last 50):"
    multipass exec "$MANAGER" -- sudo docker service logs --tail 50 tts_melotts
    ;;
  *)
    echo "Usage: $0 [nodes|services|ps|logs|worker|voice|melotts|all]"
    exit 1
    ;;
esac