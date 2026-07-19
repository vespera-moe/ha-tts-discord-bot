# TTS Discord Bot

Discord 채팅을 음성 채널에서 읽어 주는 TTS 봇입니다.

Gateway가 잠시 죽더라도 Voice 서비스가 살아 있으면 봇은 음성 채널에 계속 남아 있습니다. TTS 작업도 Redis Streams에 보관하기 때문에 Worker나 Voice 서비스가 재시작되더라도 처리 중이던 작업을 다시 이어갈 수 있습니다.

## 주요 특징

- Discord 메시지를 받아 음성 채널에서 TTS로 재생
- Gateway, TTS Worker, Voice, MeloTTS를 독립 서비스와 이미지로 운영
- Gateway 장애나 롤링 배포 중에도 기존 음성 연결 유지
- Redis Streams consumer group을 이용한 작업 분배와 미처리 작업 복구
- 여러 TTS Worker를 실행해 음성 생성 작업을 수평 확장
- 길드별 재생 큐를 사용해 오디오를 순차 재생
- Redis AOF를 사용해 재시작 후 작업 데이터 복구
- Docker Compose와 Docker Swarm 배포 지원
- Terraform과 Multipass를 이용한 로컬 Swarm 클러스터 구성

기본 TTS 엔진은 별도 Python inference 서비스로 실행되는 MeloTTS입니다. 외부 모델 서비스 없이 실행해야 할 때는 `TTS_ENGINE=gtts`로 전환할 수 있습니다.

## 아키텍처

공통 TypeScript Clean Architecture 코드는 유지하면서 Gateway, Worker, Voice를 고정 엔트리포인트와 개별 이미지로 실행합니다. MeloTTS는 Python/FastAPI 이미지로 완전히 분리됩니다.

```mermaid
flowchart LR
    U[Discord 사용자] -->|!메시지| D[Discord]
    D --> G[Gateway]

    G -->|TTS 요청| Q[(tts:queue<br/>Redis Stream)]
    Q --> W[TTS Worker]
    W -->|HTTP| M[MeloTTS FastAPI]
    M -->|WAV| W
    W -->|오디오 임시 저장| A[(Redis Audio Store)]
    W -->|재생 작업| P[(tts:play<br/>Redis Stream)]

    P --> V[Voice Service]
    A --> V

    V -->|Voice Gateway payload| B[(Redis Voice Bridge)]
    B --> G
    G -->|Voice State Update| D
    D -->|Voice Server/State Update| G
    G --> B
    B --> V

    V -->|Voice WebSocket + UDP| DV[Discord Voice Server]
```

### Gateway
이 프로젝트는 역할이 다른 기능을 독립 서비스로 실행합니다.
Gateway는 `discord.js` 클라이언트를 실행하고 사용자의 메시지를 받습니다. 사용자가 음성 채널에 들어간 상태에서 접두사로 시작하는 메시지를 보내면 TTS 요청을 `tts:queue` Stream에 추가합니다.

음성 연결을 직접 소유하지는 않습니다. Voice 서비스가 보내는 Discord Voice Gateway payload를 Discord로 전달하고, Discord에서 받은 `VOICE_STATE_UPDATE`와 `VOICE_SERVER_UPDATE`를 Voice 서비스로 돌려주는 브리지 역할만 담당합니다.

덕분에 Gateway가 재시작되어도 Voice 서비스의 Voice WebSocket과 UDP 연결은 영향을 받지 않습니다.

### TTS Worker

Worker는 `tts:queue`의 consumer group에서 요청을 가져와 MeloTTS 서비스에 HTTP 요청합니다. 생성된 WAV는 TTL이 있는 Redis 키에 임시 저장하고, 재생에 필요한 정보를 `tts:play` Stream에 추가합니다.

Worker는 여러 replica로 실행할 수 있습니다. 한 Worker가 작업 중 종료되면 일정 시간 후 다른 Worker가 `XAUTOCLAIM`으로 pending 작업을 회수합니다.

### Voice Service

Voice 서비스는 Discord 음성 연결과 길드별 AudioPlayer를 소유합니다. `tts:play` Stream에서 작업을 읽고 생성된 오디오를 가져와 FFmpeg로 변환한 뒤 Discord Voice 서버로 전송합니다.

오디오는 실제 재생이 끝난 다음 삭제되며, 재생 작업도 그 시점에 ACK됩니다. 재생 전에 프로세스가 종료되면 작업과 오디오가 남아 있어 다음 Voice consumer가 다시 처리할 수 있습니다.

Voice 서비스는 같은 길드의 음성 연결을 중복 소유하면 안 되므로 현재 구성에서는 **1 replica**로 실행합니다.

### Redis

Redis는 단순 캐시가 아니라 서비스 사이의 작업 큐와 통신 계층으로 사용됩니다.

| 키 또는 채널 | 용도 |
|---|---|
| `tts:queue` | Gateway에서 Worker로 전달하는 TTS 요청 Stream |
| `tts:play` | Worker에서 Voice 서비스로 전달하는 재생 작업 Stream |
| `audio:*` | TTL이 적용된 오디오 임시 저장소 |
| `voice:gateway:out` | Voice 서비스에서 Gateway로 보내는 Voice payload |
| `voice:gateway:in` | Gateway에서 Voice 서비스로 보내는 Discord Voice 이벤트 |

Voice 제어 메시지는 실시간성이 중요하고 다시 처리할 작업이 아니므로 Pub/Sub를 사용합니다. 반면 TTS 생성과 오디오 재생은 유실되면 안 되므로 Redis Streams를 사용합니다.

## 요청 처리 흐름

사용자가 `!안녕하세요`를 보내면 다음 순서로 처리됩니다.

1. Gateway가 메시지와 사용자의 음성 채널을 확인합니다.
2. 요청을 `tts:queue`에 추가합니다.
3. TTS Worker 하나가 요청을 가져가 MeloTTS로 음성을 생성합니다.
4. 생성된 오디오를 Redis에 임시 저장하고 `tts:play`에 재생 작업을 추가합니다.
5. Voice 서비스가 작업을 가져갑니다.
6. 해당 길드의 음성 연결이 없다면 Gateway 브리지를 통해 Discord Voice 연결을 생성합니다.
7. FFmpeg가 오디오를 Discord에서 사용할 수 있는 스트림으로 변환합니다.
8. 재생이 끝나면 오디오를 삭제하고 Stream 작업을 ACK합니다.

## 서비스 구성

이 프로젝트는 역할이 다른 기능을 독립 서비스로 실행합니다.

- **Gateway**: Discord 메시지를 수신하고 TTS 요청을 등록합니다.
- **TTS Worker**: 대기 중인 요청을 가져와 음성 생성을 요청합니다.
- **MeloTTS**: 한국어 텍스트를 WAV 오디오로 변환합니다.
- **Voice**: 생성된 오디오를 Discord 음성 채널에서 재생합니다.
- **Redis**: 작업 큐, 임시 오디오 저장소, 서비스 간 이벤트 채널을 담당합니다.

각 서비스는 별도 Docker 이미지로 실행됩니다. TTS Worker는 처리량에 따라 여러 개로 확장할 수 있고, Discord 음성 연결을 소유하는 Voice 서비스는 중복 연결 방지를 위해 하나만 실행합니다.

## 요구 사항

로컬 개발에는 다음 도구가 필요합니다.

- Node.js 22
- pnpm 10
- Redis 7
- FFmpeg
- Discord Bot Token

Multipass Swarm 배포에는 다음 도구가 추가로 필요합니다.

- Docker
- Multipass
- Terraform

Discord Developer Portal에서 봇을 생성한 뒤 **Message Content Intent**를 활성화해야 합니다. 봇에는 메시지를 읽고 음성 채널에 연결하며 말할 수 있는 권한이 필요합니다.

## 환경변수

`.env.example`을 `.env`로 복사한 뒤 값을 설정합니다.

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

| 변수 | 기본값 | 설명 |
|---|---:|---|
| `DISCORD_TOKEN` | 없음 | Discord Bot Token |
| `REDIS_URL` | `redis://localhost:6379` | Redis 연결 주소 |
| `TTS_ENGINE` | `melotts` | 사용할 TTS 엔진 (`melotts`, `gtts`) |
| `MELOTTS_URL` | `http://melotts:8000` | MeloTTS 서비스 주소 |
| `MELOTTS_SPEED` | `1.0` | MeloTTS 발화 속도 |
| `MELOTTS_TIMEOUT_MS` | `120000` | MeloTTS HTTP 제한 시간(ms) |
| `BOT_PREFIX` | `!` | TTS 메시지 접두사 |
| `AUDIO_TTL` | `300` | 생성된 오디오의 Redis 보관 시간(초) |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` 중 하나 |

## 로컬에서 실행하기

### 1. 의존성 설치

```bash
pnpm install
```

### 2. Redis 실행

로컬 Redis가 없다면 Docker로 실행할 수 있습니다.

```bash
docker run -d \
  --name tts-redis \
  -p 6379:6379 \
  redis:7-alpine \
  redis-server --appendonly yes
```

### 3. 환경변수 설정

```bash
cp .env.example .env
```

`.env`의 `DISCORD_TOKEN`을 실제 토큰으로 변경합니다.

### 4. 서비스 실행

Gateway, Worker, Voice 서비스를 한 번에 실행합니다.

```bash
pnpm dev:all
```

각 역할을 별도 터미널에서 실행할 수도 있습니다.

```bash
pnpm dev:gateway
pnpm dev:worker
pnpm dev:voice
```

음성 채널에 들어간 뒤 Discord 텍스트 채널에서 다음과 같이 입력합니다.

```text
!안녕하세요
```

## Docker로 실행하기

프로젝트 루트에 `.env`를 준비한 다음 이미지를 빌드하고 서비스를 실행합니다.

```bash
docker compose up -d --build
```

상태와 로그는 다음 명령으로 확인할 수 있습니다.

```bash
docker compose ps
docker compose logs -f bot-gateway bot-voice tts-worker melotts
```

## Multipass Docker Swarm에 배포하기

이 저장소에는 macOS에서 네 개의 Ubuntu VM으로 Swarm 클러스터를 구성하는 Terraform 코드가 포함되어 있습니다.

기본 구성은 다음과 같습니다.

- `tts-manager-1`: Swarm manager 1대
- `tts-worker-1` ~ `tts-worker-3`: Worker 3대
- Gateway 1 replica
- Voice 1 replica
- TTS Worker 4 replica
- Redis 1 replica

### 1. VM과 Swarm 클러스터 생성

```bash
cd infra
terraform init
terraform apply -auto-approve -parallelism=1
cd ..
```

Multipass는 VM을 동시에 여러 대 생성할 때 로컬 소켓 오류가 발생할 수 있으므로 `-parallelism=1`을 사용합니다.

클러스터 상태를 확인합니다.

```bash
multipass list
multipass exec tts-manager-1 -- sudo docker node ls
```

### 2. 환경변수 준비

```bash
cp .env.example .env
```

`.env`에 실제 Discord Bot Token을 입력합니다. 이 파일은 Git에 커밋하지 않습니다.

### 3. 이미지 빌드 및 전송

```bash
./infra/scripts/build-and-push.sh
```

스크립트는 호스트에서 Gateway, Worker, Voice, MeloTTS 이미지를 빌드하고 Multipass 노드에 전달합니다. 별도 이미지 레지스트리 없이 로컬 Swarm을 테스트하기 위한 방식입니다.

### 4. Stack 배포

```bash
./infra/scripts/deploy.sh
```

배포 후 상태를 확인합니다.

```bash
./infra/scripts/status.sh
```

개별 서비스 로그는 manager에서 확인할 수 있습니다.

```bash
multipass exec tts-manager-1 -- \
  sudo docker service logs -f tts_bot-gateway

multipass exec tts-manager-1 -- \
  sudo docker service logs -f tts_bot-voice

multipass exec tts-manager-1 -- \
  sudo docker service logs -f tts_tts-worker
```

### 같은 태그로 다시 배포할 때

로컬 Swarm은 레지스트리 대신 각 서비스 이미지를 노드에 직접 적재합니다. 이미지 내용이 바뀌어도 서비스 명세의 태그가 같으면 Swarm이 기존 task를 유지할 수 있습니다.

새 이미지를 전송한 뒤 서비스가 교체되지 않았다면 강제 갱신합니다.

```bash
multipass exec tts-manager-1 -- \
  sudo docker service update --force tts_bot-gateway

multipass exec tts-manager-1 -- \
  sudo docker service update --force tts_bot-voice

multipass exec tts-manager-1 -- \
  sudo docker service update --force tts_tts-worker

multipass exec tts-manager-1 -- \
  sudo docker service update --force tts_melotts
```

### 클러스터 제거

```bash
cd infra
terraform destroy -auto-approve -parallelism=1
```

## 장애 복구

각 프로세스를 분리한 이유는 한 역할의 장애가 전체 봇으로 번지는 것을 줄이기 위해서입니다.

| 장애 | 동작 |
|---|---|
| Gateway 종료 | Swarm이 Gateway를 다시 실행합니다. 기존 Voice task가 살아 있으면 봇은 음성 채널에 남습니다. |
| TTS Worker 종료 | 30초 이상 pending인 작업을 다른 Worker가 `XAUTOCLAIM`으로 회수합니다. |
| Voice 서비스 종료 | Swarm이 Voice 서비스를 다시 실행하고 pending 재생 작업을 회수합니다. Voice 연결 자체는 다시 생성해야 합니다. |
| Redis 일시 중단 | ioredis가 재연결을 시도합니다. AOF에 기록된 Stream과 오디오 데이터는 Redis 재시작 후 복구됩니다. |
| 재생 중 프로세스 종료 | 재생 작업은 ACK되지 않고 오디오도 즉시 삭제되지 않아 재시도할 수 있습니다. |

실제 Multipass 환경에서 Gateway 컨테이너를 강제 종료한 결과, Gateway는 다른 Worker 노드에서 재시작됐고 Voice task와 Discord 음성 연결은 유지됐습니다. Gateway 복구 후 새 TTS 요청도 기존 Voice 연결에서 정상 재생되는 것을 확인했습니다.

## Redis 작업 상태 확인

재생이 지연될 때는 `tts:play` consumer group의 `pending`과 `lag`를 확인하면 현재 상태를 빠르게 파악할 수 있습니다.

```bash
redis_id=$(multipass exec tts-manager-1 -- \
  sudo docker ps -q \
  --filter label=com.docker.swarm.service.name=tts_redis)

multipass exec tts-manager-1 -- \
  sudo docker exec "$redis_id" redis-cli XINFO GROUPS tts:play
```

- `pending`: Voice consumer가 가져갔지만 아직 재생 완료 및 ACK하지 않은 작업 수
- `lag`: 아직 consumer에게 전달되지 않은 작업 수

정상적으로 모든 재생이 끝난 상태라면 둘 다 `0`입니다.

## 기술 스택

- MeloTTS / FastAPI / gTTS / FFmpeg
- discord.js / `@discordjs/voice`
- Redis Streams / Redis Pub/Sub / ioredis
- gTTS / FFmpeg
- Docker / Docker Swarm
- Terraform / Multipass
