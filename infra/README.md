# Infra — Multipass 기반 Docker Swarm 배포

macOS 호스트에서 Multipass Ubuntu VM을 만들고, Terraform과 cloud-init으로 Docker Swarm 클러스터를 구성합니다. 이 디렉터리는 로컬에서 `tts-discord-bot`의 분산 배포를 검증하기 위한 인프라입니다.

애플리케이션 이미지 빌드·배포 스크립트는 이 디렉터리의 `scripts/`에 있으며, 실제 Stack 정의는 프로젝트 루트의 [`docker-compose.yml`](../docker-compose.yml)에 있습니다.

## 기본 구성

Terraform 기본값은 Ubuntu 24.04 VM 여섯 대이며, manager 3대로 Swarm control plane quorum을 구성합니다.

| 노드 | 역할 | CPU / 메모리 / 디스크 |
|---|---|---|
| `tts-manager-1` | 최초 Swarm manager, Redis Primary 및 Sentinel 1 고정 배치 | 2 / 4 GB / 15 GB |
| `tts-manager-2` ~ `tts-manager-3` | 추가 Swarm manager (quorum) | 각 2 / 4 GB / 15 GB |
| `tts-worker-1` ~ `tts-worker-3` | Swarm worker | 각 4 / 4 GB / 15 GB |

`vm_prefix`, 노드 수, 자원 사양은 [`variables.tf`](./variables.tf)에서 조정할 수 있습니다. 기본 배포는 다음 서비스를 생성합니다.

| 서비스 | Replica | 비고 |
|---|---:|---|
| `tts_bot-gateway` | 2 | Discord Gateway 연결 |
| `tts_tts-worker` | 4 | 노드당 최대 2개 task |
| `tts_bot-voice` | 2 | Discord 음성 재생, stop-first 업데이트 |
| `tts_melotts` | 2 | CPU 기반 MeloTTS HTTP 서비스, 노드당 최대 1개, task당 메모리 예약 2 GB/한도 4 GB |
| `tts_redis-primary` | 1 | manager 역할 노드에 배치, AOF 및 named volume 사용 |
| `tts_redis-replica-1` ~ `2` | 각 1 | `tts-worker-1`, `tts-worker-2`에 각각 고정 |
| `tts_redis-sentinel-1` ~ `3` | 각 1 | manager 1, worker 1, worker 2에 분산 배치, quorum 2 |

애플리케이션 서비스에는 worker 역할 제약이 없으므로 `tts-worker`, Gateway, Voice, MeloTTS task는 모든 manager/worker 노드에 배치될 수 있습니다. Redis replica와 Sentinel 일부는 기본 호스트명에 고정되며, `tts-worker`는 노드당 최대 2개, MeloTTS는 노드당 최대 1개로 제한됩니다.

```text
macOS host
├── tts-manager-1..3 (Swarm managers, quorum)
└── tts-worker-1..3  (Swarm workers)
    └── manager/worker 여섯 노드 모두에 로컬 이미지 적재
```

## 디렉터리 구조

```text
infra/
├── provider.tf                        # Multipass, local provider 요구 사항
├── variables.tf                       # VM 이미지·이름·개수·자원 기본값
├── compute.tf                         # manager/worker VM, join token 캡처
├── outputs.tf                         # 노드 이름·IP 및 join token 출력
├── templates/
│   ├── cloud-init-swarm-init.yaml.tftpl         # Docker 설치 및 최초 manager swarm init
│   ├── cloud-init-swarm-manager-join.yaml.tftpl # 추가 manager의 swarm join
│   └── cloud-init-swarm-join.yaml.tftpl         # worker의 swarm join
└── scripts/
    ├── build-and-push.sh              # 불변 태그 이미지 4종 빌드 후 모든 노드에 전송
    ├── deploy.sh                      # compose 전송, Swarm secret 생성 후 stack deploy
    ├── cloud-init-status.sh            # 전체 노드 cloud-init 상태 조회 및 polling
    ├── status.sh                      # 노드, 서비스, task, 로그 조회
    └── destroy.sh                     # Stack 및 인프라 정리
```

## 사전 요구 사항

- macOS
- Docker Desktop 또는 Docker CLI/daemon
- Multipass
- Terraform 1.5 이상
- 프로젝트 루트에 준비한 `.env`

`.env`는 프로젝트 루트의 `.env.example`에서 복사해 만듭니다. 적어도 `DISCORD_TOKEN`을 실제 Bot Token으로 바꾸어야 합니다. 기본 배포 TTS 엔진은 `melotts`입니다.

```bash
cd ..
cp .env.example .env
```

> `.env`에는 Discord 토큰 등 민감한 값이 있으므로 커밋하지 마세요.

## 배포 순서

모든 명령은 별도 언급이 없으면 프로젝트 루트에서 실행합니다.

### 1. VM 및 Swarm 생성

```bash
cd infra
terraform init
terraform apply -auto-approve -parallelism=1
cd ..
```

`-parallelism=1`은 필수입니다. Multipass는 로컬 `multipassd` 소켓을 사용하므로 VM을 병렬 생성하면 `cannot connect to the multipass socket` 오류가 날 수 있습니다.

Multipass daemon이 응답하지 않으면 `multipass list`로 상태를 확인한 뒤 다음 명령으로 재시작합니다.

```bash
sudo launchctl kickstart -k system/com.canonical.multipassd
```

생성 후 노드와 Terraform 출력을 확인합니다.

```bash
multipass list
multipass exec tts-manager-1 -- sudo docker node ls
cd infra && terraform output && cd ..
```

Terraform은 다음 순서로 클러스터를 만듭니다.

1. 첫 manager VM을 만들고 cloud-init에서 Docker를 설치한 뒤 `docker swarm init`을 실행합니다.
2. Terraform의 external data source가 `multipass exec`로 manager/worker join token을 가져옵니다.
3. 추가 manager와 worker별 cloud-init에 첫 manager IP 및 해당 역할의 token을 주입합니다.
4. 추가 노드가 Docker를 설치하고 첫 manager의 `2377` 포트가 준비될 때까지 기다린 뒤 Swarm에 합류합니다.

노드가 합류하지 않으면 manager의 노드 목록과 해당 VM의 cloud-init 상태를 확인합니다.

```bash
multipass exec tts-manager-1 -- sudo docker node ls
multipass exec <node-name> -- cloud-init status
```

전체 노드를 한 번에 확인하거나 완료까지 polling하려면 다음 스크립트를 사용합니다. 이 스크립트는 `cloud-init status --wait`를 사용하지 않습니다.

```bash
./infra/scripts/cloud-init-status.sh
./infra/scripts/cloud-init-status.sh --poll
TIMEOUT_SECONDS=1200 POLL_INTERVAL_SECONDS=10 ./infra/scripts/cloud-init-status.sh --poll
```

join token 캡처가 실패하면 첫 manager에서 역할별 token이 정상적으로 생성되는지 확인합니다.

```bash
multipass exec tts-manager-1 -- sudo docker swarm join-token -q manager
multipass exec tts-manager-1 -- sudo docker swarm join-token -q worker
```

### 2. 서비스 이미지 빌드 및 노드 전송

```bash
export IMAGE_TAG="git-$(git rev-parse --short HEAD)"
./infra/scripts/build-and-push.sh
```

스크립트는 다음 이미지를 프로젝트 루트 컨텍스트로 빌드하고 tar로 저장한 뒤, 기본 manager 세 대와 worker 세 대 모두에 `docker load`합니다.

- `tts-gateway:$IMAGE_TAG`
- `tts-worker:$IMAGE_TAG`
- `tts-voice:$IMAGE_TAG`
- `melotts-service:$IMAGE_TAG`

로컬 Swarm은 원격 이미지 레지스트리를 사용하지 않으므로, task가 실행될 수 있는 모든 노드에 이미지를 적재해야 합니다.

서비스에서 이미지 pull 또는 실행 오류가 발생하면 스크립트를 다시 실행하고, 문제가 발생한 노드에 이미지가 적재되었는지 확인합니다.

```bash
./infra/scripts/build-and-push.sh
multipass exec <node-name> -- sudo docker image ls
```

> `build-and-push.sh`는 현재 기본 노드 이름인 `tts-manager-1`~`3`, `tts-worker-1`~`3`을 고정으로 사용합니다. `vm_prefix`, `manager_count` 또는 `worker_count`를 변경했다면 스크립트의 `NODES` 배열도 같은 구성으로 갱신하세요.

### 3. Stack 배포

```bash
IMAGE_TAG="$IMAGE_TAG" ./infra/scripts/deploy.sh
```

스크립트는 `docker-compose.yml`만 manager의 `/home/ubuntu`로 전송합니다. `.env`는 호스트에서 읽으며 Discord token은 manager 파일로 복사하지 않고 외부 `discord_token` Swarm secret으로 생성합니다. Gateway는 `DISCORD_TOKEN_FILE=/run/secrets/discord_token`을 통해 해당 secret을 직접 읽습니다.

```text
GATEWAY_IMAGE=tts-gateway:$IMAGE_TAG
WORKER_IMAGE=tts-worker:$IMAGE_TAG
VOICE_IMAGE=tts-voice:$IMAGE_TAG
MELOTTS_IMAGE=melotts-service:$IMAGE_TAG
```

manager 이름이 기본값과 다르면 `MANAGER` 환경변수로 지정합니다.

```bash
MANAGER=my-manager-1 ./infra/scripts/deploy.sh
```

### 4. 상태 및 로그 확인

```bash
./infra/scripts/status.sh           # 노드, 서비스, task 전체
./infra/scripts/status.sh nodes
./infra/scripts/status.sh services
./infra/scripts/status.sh ps
./infra/scripts/status.sh logs      # Gateway 로그
./infra/scripts/status.sh worker    # TTS Worker 로그
./infra/scripts/status.sh voice     # Voice 로그
./infra/scripts/status.sh melotts   # MeloTTS 로그
```

직접 확인할 때는 manager에서 Docker Swarm 명령을 실행합니다.

```bash
multipass exec tts-manager-1 -- sudo docker stack services tts
multipass exec tts-manager-1 -- sudo docker stack ps tts
```

task가 `pending` 상태에 머물면 서비스 상세 정보에서 placement, 자원 부족, 이미지 오류를 확인합니다.

```bash
multipass exec tts-manager-1 -- sudo docker service ps --no-trunc <service>
```

MeloTTS가 기동하지 않으면 서비스 로그와 배치된 노드의 여유 메모리, `melotts-models` 볼륨 상태를 확인합니다.

```bash
./infra/scripts/status.sh melotts
```

## 재배포 및 장애 테스트

새 불변 `IMAGE_TAG`로 빌드하고 같은 태그로 배포하면 Stack update가 task를 교체합니다. 서비스 update는 실패 시 이전 이미지로 자동 rollback하도록 설정되어 있습니다. 긴급 강제 교체가 필요하면 `--detach=false`로 완료를 기다릴 수 있습니다.

```bash
multipass exec tts-manager-1 -- sudo docker service update --force tts_bot-gateway
multipass exec tts-manager-1 -- sudo docker service update --force tts_tts-worker
multipass exec tts-manager-1 -- sudo docker service update --force tts_bot-voice
multipass exec tts-manager-1 -- sudo docker service update --force tts_melotts
```

worker 장애 시 task 재스케줄을 확인하려면 다음을 실행합니다.

```bash
multipass stop tts-worker-1
./infra/scripts/status.sh ps

multipass start tts-worker-1
```

## 구성 변경

프로젝트에 `infra/terraform.tfvars`를 만들어 기본값을 덮어쓸 수 있습니다.

```hcl
manager_count = 3
worker_count = 3
manager_cpu  = 2
manager_mem  = 4
manager_disk = 15
worker_cpu   = 4
worker_mem   = 4
worker_disk  = 15
```

변경 사항은 순차 적용합니다.

```bash
cd infra
terraform apply -auto-approve -parallelism=1
```

`manager_count`가 2 이상이면 첫 manager에서 manager join token을 가져와 나머지 노드를 quorum manager로 합류시킵니다. Swarm quorum 유지를 위해 manager 수는 홀수(일반적으로 3 또는 5)를 권장합니다.

> Redis replica와 Sentinel placement는 `tts-manager-1`, `tts-worker-1`, `tts-worker-2` 호스트명을 직접 사용합니다. `vm_prefix`를 변경하거나 worker를 2대 미만으로 줄이면 [`docker-compose.yml`](../docker-compose.yml)의 placement constraint도 함께 수정해야 합니다.

Redis replica 또는 Sentinel task가 `pending` 상태라면 위 호스트명이 실제 Swarm 노드 이름과 일치하는지 먼저 확인합니다.

Stack은 암호화된 `tts-internal` overlay, Redis/MeloTTS healthcheck 및 서비스별 자원 한도를 사용합니다. Redis named volume은 각 Multipass VM의 로컬 디스크에 있으므로 primary와 replica를 데이터가 있는 노드에 고정합니다. Sentinel 승격 후 노드 영구 유실, 볼륨 이동, 정적 `replicaof` 서비스의 완전 자동 재수렴까지 Swarm Compose만으로 안전하게 해결할 수는 없습니다. 그 수준의 무인 장애 복구에는 공유/복제 스토리지 또는 외부 관리형 Redis가 필요합니다.

## 정리

정리 스크립트를 사용하거나, Stack을 삭제한 뒤 Terraform으로 VM을 제거합니다.

```bash
./infra/scripts/destroy.sh

# 또는 수동 정리
multipass exec tts-manager-1 -- sudo docker stack rm tts

cd infra
terraform destroy -auto-approve -parallelism=1
```

## 관련 문서

- 프로젝트 및 서비스 아키텍처: [`../README.md`](../README.md)
- Stack 서비스 정의: [`../docker-compose.yml`](../docker-compose.yml)
- Terraform 변수: [`variables.tf`](./variables.tf)
