#!/bin/bash
# 모든 Swarm 노드의 cloud-init 상태 조회 또는 완료까지 polling
# 사용:
#   ./scripts/cloud-init-status.sh
#   ./scripts/cloud-init-status.sh --poll
# 환경변수: TIMEOUT_SECONDS=900 POLL_INTERVAL_SECONDS=5
set -euo pipefail

NODES=(
  tts-manager-1
  tts-manager-2
  tts-manager-3
  tts-worker-1
  tts-worker-2
  tts-worker-3
)
MODE="${1:-status}"
TIMEOUT_SECONDS="${TIMEOUT_SECONDS:-900}"
POLL_INTERVAL_SECONDS="${POLL_INTERVAL_SECONDS:-5}"

if [[ "$MODE" != "status" && "$MODE" != "--poll" ]]; then
  echo "Usage: $0 [--poll]" >&2
  exit 1
fi

if ! [[ "$TIMEOUT_SECONDS" =~ ^[1-9][0-9]*$ && "$POLL_INTERVAL_SECONDS" =~ ^[1-9][0-9]*$ ]]; then
  echo "ERROR: timeout과 polling 간격은 양의 정수여야 합니다." >&2
  exit 1
fi

check_nodes() {
  local pending=0
  local node output state

  for node in "${NODES[@]}"; do
    if ! multipass info "$node" >/dev/null 2>&1; then
      printf '%-16s %s\n' "$node" "missing"
      pending=1
      continue
    fi

    output="$(multipass exec "$node" -- cloud-init status 2>&1)" || true
    if [[ "$output" != status:* ]]; then
      printf '%-16s %s\n' "$node" "unreachable (${output//$'\n'/ })"
      pending=1
      continue
    fi

    state="${output#status: }"
    printf '%-16s %s\n' "$node" "$state"
    if [[ "$state" != "done" ]]; then
      pending=1
    fi
  done

  return "$pending"
}

if [[ "$MODE" == "status" ]]; then
  check_nodes
  exit $?
fi

deadline=$((SECONDS + TIMEOUT_SECONDS))
attempt=1
while true; do
  echo "==> cloud-init status (attempt $attempt)"
  if check_nodes; then
    echo "==> 모든 노드의 cloud-init이 완료됐습니다."
    exit 0
  fi

  if (( SECONDS >= deadline )); then
    echo "ERROR: ${TIMEOUT_SECONDS}초 안에 모든 노드의 cloud-init이 완료되지 않았습니다." >&2
    exit 1
  fi

  echo ""
  sleep "$POLL_INTERVAL_SECONDS"
  attempt=$((attempt + 1))
done