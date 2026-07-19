# ──────────────────────────────────────────────
# Docker Swarm Compute Instances (multipass)
#
# 구조 (Oracle 인프라 패턴 참고):
#   - swarm_manager: Swarm 초기화 (docker swarm init)
#   - data.external: Manager에서 join token 캡처 (multipass exec)
#   - swarm_worker: 워커 노드 (cloud-init에서 직접 join)
#
# 참고: multipass는 로컬 소켓 기반이라 동시 VM 생성을 지원하지 않음.
# apply 시 -parallelism=1 플래그로 순차 생성 강제.
# ──────────────────────────────────────────────

# ── Manager Node (Swarm 초기화) ───────────────

resource "local_file" "manager_cloudinit" {
  filename = "${path.module}/.generated/${var.vm_prefix}-manager-1.yaml"
  content  = templatefile("${path.module}/templates/cloud-init-swarm-init.yaml.tftpl", {})
}

resource "multipass_instance" "swarm_manager" {
  name   = "${var.vm_prefix}-manager-1"
  image  = var.image
  cpus   = var.manager_cpu
  memory = "${var.manager_mem}GB"
  disk   = "${var.manager_disk}GB"

  cloudinit_file = local_file.manager_cloudinit.filename

  depends_on = [local_file.manager_cloudinit]
}

# ── Manager 노드에서 Swarm Join Token 캡처 ──
# cloud-init이 Docker 설치 + swarm init를 완료할 때까지 대기한 뒤
# external data source로 worker join token을 가져옵니다.
# multipass exec를 사용 (SSH 불필요, multipass가 자체 인증)

data "external" "swarm_token" {
  program = ["sh", "-c", <<-EOT
    MANAGER="${var.vm_prefix}-manager-1"
    # cloud-init 완료 대기 (--wait는 hang되므로 폴링)
    for i in $(seq 1 60); do
      STATUS=$(multipass exec "$MANAGER" -- cloud-init status 2>/dev/null | awk '{print $2}' || true)
      if [ "$STATUS" = "done" ]; then
        break
      fi
      echo "waiting for cloud-init... ($i/60) status=$STATUS" >&2
      sleep 5
    done
    # Swarm이 active 될 때까지 재시도
    for i in $(seq 1 60); do
      TOKEN=$(multipass exec "$MANAGER" -- sudo docker swarm join-token -q worker 2>/dev/null || true)
      if [ -n "$TOKEN" ]; then
        printf '{"token":"%s"}' "$TOKEN"
        exit 0
      fi
      echo "waiting for swarm init... ($i/60)" >&2
      sleep 5
    done
    echo "ERROR: swarm join token not captured" >&2
    exit 1
  EOT
  ]

  depends_on = [multipass_instance.swarm_manager]
}

locals {
  swarm_worker_join_token = data.external.swarm_token.result.token
  manager_ip              = multipass_instance.swarm_manager.ipv4
}

# ── Additional Manager Nodes ─────────────────
# 첫 manager가 생성한 manager join token을 읽은 뒤 quorum manager로 합류한다.
data "external" "swarm_manager_token" {
  program = ["sh", "-c", <<-EOT
    MANAGER="${var.vm_prefix}-manager-1"
    for i in $(seq 1 60); do
      TOKEN=$(multipass exec "$MANAGER" -- sudo docker swarm join-token -q manager 2>/dev/null || true)
      if [ -n "$TOKEN" ]; then
        printf '{"token":"%s"}' "$TOKEN"
        exit 0
      fi
      sleep 5
    done
    echo "ERROR: manager join token not captured" >&2
    exit 1
  EOT
  ]

  depends_on = [multipass_instance.swarm_manager]
}

resource "local_file" "additional_manager_cloudinit" {
  count    = max(var.manager_count - 1, 0)
  filename = "${path.module}/.generated/${var.vm_prefix}-manager-${count.index + 2}.yaml"
  content = templatefile("${path.module}/templates/cloud-init-swarm-manager-join.yaml.tftpl", {
    swarm_join_token = data.external.swarm_manager_token.result.token
    init_node_ip     = local.manager_ip
  })
}

resource "multipass_instance" "additional_swarm_manager" {
  count = max(var.manager_count - 1, 0)

  name   = "${var.vm_prefix}-manager-${count.index + 2}"
  image  = var.image
  cpus   = var.manager_cpu
  memory = "${var.manager_mem}GB"
  disk   = "${var.manager_disk}GB"

  cloudinit_file = local_file.additional_manager_cloudinit[count.index].filename

  depends_on = [local_file.additional_manager_cloudinit]
}

# ── Worker Nodes ──────────────────────────────

resource "local_file" "worker_cloudinit" {
  count    = var.worker_count
  filename = "${path.module}/.generated/${var.vm_prefix}-worker-${count.index + 1}.yaml"
  content = templatefile("${path.module}/templates/cloud-init-swarm-join.yaml.tftpl", {
    swarm_join_token = local.swarm_worker_join_token
    init_node_ip     = local.manager_ip
  })

  depends_on = [data.external.swarm_token]
}

resource "multipass_instance" "swarm_worker" {
  count = var.worker_count

  name   = "${var.vm_prefix}-worker-${count.index + 1}"
  image  = var.image
  cpus   = var.worker_cpu
  memory = "${var.worker_mem}GB"
  disk   = "${var.worker_disk}GB"

  cloudinit_file = local_file.worker_cloudinit[count.index].filename

  depends_on = [local_file.worker_cloudinit]
}
