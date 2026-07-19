# TTS Discord Bot

Discord 텍스트 메시지를 한국어 음성으로 변환해 음성 채널에서 재생하는 봇입니다. Discord 연결, 음성 생성, 재생을 독립 서비스로 분리하고 Redis Streams 및 Redis Sentinel 기반 장애 복구를 적용했습니다.

## 핵심 특징

- Discord 메시지를 MeloTTS 음성으로 변환해 음성 채널에서 재생
- Gateway, TTS Worker, Voice, MeloTTS의 독립 배포 및 수평 확장
- Redis Streams consumer group 기반의 작업 분배와 pending 작업 회수
- Redis primary 1대, replica 2대, Sentinel 3대 구성
- Gateway와 Voice의 Redis TTL lease 기반 active/standby 전환
- MeloTTS replica 2대를 서로 다른 노드에 분산 배치
- 영구 TTS 입력 오류를 `tts:dead-letter` Stream으로 격리
- Terraform + Multipass로 3-manager Docker Swarm quorum 구성

## 아키텍처

```mermaid
flowchart LR
    U[Discord 사용자] --> D[Discord]
    D --> G[Gateway Active/Standby]

    G --> Q[(tts:queue<br/>Redis Streams)]
    Q --> W[TTS Worker x4]
    W --> M[MeloTTS x2]
    M --> W
    W --> A[(Redis Audio Store)]
    W --> P[(tts:play<br/>Redis Streams)]

    P --> V[Voice Active/Standby]
    A --> V
    V <-->|Voice payload bridge| G
    V --> DV[Discord Voice 서버]

    R[(Redis Primary)] <-->|복제| R1[(Replica 1)]
    R <-->|복제| R2[(Replica 2)]
    S[Sentinel x3] --> R
    G --> S
    W --> S
    V --> S
```

## 요청 처리

1. 사용자가 음성 채널에 입장한 뒤 `!안녕하세요`처럼 메시지를 보냅니다.
2. Gateway는 요청을 `tts:queue` Stream에 저장합니다.
3. Worker가 요청을 가져와 MeloTTS에 WAV 생성을 요청합니다.
4. Worker는 생성된 오디오를 TTL이 적용된 Redis 키에 저장하고 `tts:play` Stream에 재생 작업을 추가합니다.
5. active Voice가 작업을 읽어 Discord 음성 채널에서 재생합니다.
6. 재생이 끝나면 오디오를 제거하고 Stream 작업을 ACK합니다.

## 고가용성 설계

### Swarm control plane

Terraform 기본 구성은 manager 3대와 worker 3대입니다. manager는 홀수 quorum을 이루므로 manager 한 대가 중단되어도 나머지 두 대가 Swarm control plane을 유지합니다.

### Redis 데이터 경로

- Redis primary는 AOF를 사용합니다.
- replica 2대가 primary 데이터를 복제합니다.
- Sentinel 3대 중 quorum 2대가 primary 장애를 감지하면 replica를 새 primary로 승격합니다.
- 애플리케이션은 고정 primary 주소가 아니라 Sentinel의 `tts-master`를 통해 쓰기 대상을 탐색합니다.

### Gateway와 Voice

Gateway와 Voice는 각각 두 replica로 실행합니다. 둘 다 실행되지만 Redis lease를 획득한 단 하나의 인스턴스만 active 역할을 합니다.

- Gateway: 중복 Discord Gateway 연결 방지
- Voice: 중복 음성 재생 방지
- active 인스턴스가 종료되면 standby가 lease 만료 후 역할을 인수

Discord Voice 세션 자체는 다른 프로세스로 이전할 수 없습니다. 따라서 Voice failover가 발생하면 음성 채널 연결은 다시 수립되며, ACK되지 않은 재생 작업은 Stream pending 항목으로 남아 후속 consumer가 회수할 수 있습니다.

### TTS 처리

Worker는 transient 오류를 ACK하지 않아 작업이 pending 상태로 남도록 합니다. 다른 Worker는 `XAUTOCLAIM`으로 장시간 pending 작업을 회수합니다. MeloTTS가 유효하지 않은 입력을 반환하면 해당 요청은 `tts:dead-letter` Stream으로 이동하며 정상 요청 처리를 막지 않습니다.

## 서비스 구성

| 서비스 | replica | 역할 |
|---|---:|---|
| Gateway | 2 | Discord 메시지 수신 및 Voice Gateway 이벤트 브리지 |
| TTS Worker | 4 | 음성 생성 요청 처리 및 재생 작업 생성 |
| Voice | 2 | Discord 음성 연결 및 오디오 재생 |
| MeloTTS | 2 | 한국어 텍스트를 WAV로 합성 |
| Redis primary | 1 | 현재 쓰기 primary |
| Redis replica | 2 | primary 복제 및 failover 후보 |
| Redis Sentinel | 3 | primary 감시 및 자동 승격 |

## 요구 사항

로컬 개발:

- Node.js 22
- pnpm 10
- Redis 7
- FFmpeg
- Discord Bot Token

Swarm 배포:

- Docker
- Multipass
- Terraform

Discord Developer Portal에서 봇의 **Message Content Intent**를 켜고, 메시지 읽기·음성 채널 연결·말하기 권한을 부여해야 합니다.

## 환경 설정

`.env.example`을 `.env`로 복사한 뒤 토큰을 설정합니다.

```dotenv
DISCORD_TOKEN=your-bot-token-here
REDIS_URL=redis://localhost:6379
TTS_ENGINE=melotts
MELOTTS_URL=http://localhost:8000
MELOTTS_SPEED=1.0
MELOTTS_TIMEOUT_MS=120000
BOT_PREFIX=!
AUDIO_TTL=300
LOG_LEVEL=info
```

| 변수 | 설명 |
|---|---|
| `DISCORD_TOKEN` | Discord Bot Token |
| `TTS_ENGINE` | `melotts` 또는 `gtts` |
| `MELOTTS_URL` | MeloTTS HTTP 주소 |
| `BOT_PREFIX` | TTS 메시지 접두사, 기본값 `!` |
| `AUDIO_TTL` | Redis 임시 오디오 보관 시간(초) |
| `LOG_LEVEL` | `debug`, `info`, `warn`, `error` |

## 로컬 실행

```bash
pnpm install
cp .env.example .env
pnpm dev:all
```

음성 채널에 입장한 뒤 텍스트 채널에서 `!안녕하세요`를 입력합니다.

Docker Compose로 실행할 수도 있습니다.

```bash
docker compose up -d --build
docker compose logs -f bot-gateway bot-voice tts-worker melotts
```

## Multipass Swarm 배포

### 1. 클러스터 생성

```bash
cd infra
terraform init
terraform apply -auto-approve -parallelism=1
cd ..
```

Multipass의 로컬 소켓 동시성 문제를 피하기 위해 `-parallelism=1`을 사용합니다.

```bash
multipass exec tts-manager-1 -- sudo docker node ls
```

manager 3대는 각각 `Leader`, `Reachable`, `Reachable` 상태여야 합니다.

### 2. 이미지 전송 및 Stack 배포

```bash
cp .env.example .env
# .env에 실제 DISCORD_TOKEN 입력

./infra/scripts/build-and-push.sh
./infra/scripts/deploy.sh
./infra/scripts/status.sh
```

이미지는 로컬에서 빌드한 후 모든 Swarm 노드에 직접 적재합니다. 레지스트리는 사용하지 않습니다.

### 3. 상태 확인

```bash
multipass exec tts-manager-1 -- sudo docker service ls
multipass exec tts-manager-1 -- sudo docker service logs -f tts_bot-gateway
multipass exec tts-manager-1 -- sudo docker service logs -f tts_bot-voice
```

### 4. 클러스터 제거

```bash
cd infra
terraform destroy -auto-approve -parallelism=1
```

## 운영 확인 항목

```bash
# Sentinel이 현재 primary로 인식하는 주소
multipass exec tts-manager-1 -- sudo docker exec \
  $(multipass exec tts-manager-1 -- sudo docker ps -q --filter name=tts_redis-sentinel-1) \
  redis-cli -p 26379 SENTINEL get-master-addr-by-name tts-master

# primary의 replica 상태
multipass exec tts-manager-1 -- sudo docker exec \
  $(multipass exec tts-manager-1 -- sudo docker ps -q --filter name=tts_redis-primary) \
  redis-cli INFO replication
```

## 기술 스택

- TypeScript, Node.js, discord.js, `@discordjs/voice`
- Python, FastAPI, MeloTTS, FFmpeg
- Redis Streams, Redis Pub/Sub, Redis Sentinel, ioredis
- Docker, Docker Swarm
- Terraform, Multipass
