# 두글 공유 편집 서버 (share-server)

두글에서 **공유**를 누르면 문서가 이 서버로 올라가고 링크가 생긴다. 링크를 받은 사람은 브라우저(이 서버가
내려주는 웹 편집기)나 두글 데스크톱 앱에서 열어 함께 고친다.

## 구조

```
 두글 데스크톱 ─┐                        ┌──────── 시놀로지 DS220+ ─────────────────────────┐
 브라우저 ──────┼─ HTTPS/WSS 443 ─▶ DSM 리버스 프록시 ─▶ 127.0.0.1:8787  share-server 컨테이너 │
                │                       │                     ├─ /api/*   REST + WebSocket      │
                │                       │                     ├─ /        웹 편집기(rhwp-studio) │
                │                       │                     └─ /data    문서·연산 로그        │
 개발 PC ───────┴─ SSH 2222 (PQ KEX) ──▶ sshd 컨테이너 ─ docker.sock ─▶ docker compose        │
                                        └───────────────────────────────────────────────────────┘
```

**일관성 모델**: 서버가 편집 연산에 전체 순서(seq)를 매기고, 모든 클라이언트가 그 순서대로 다시 적용한다.
서버는 연산 내용(`{m:"insertText", a:[...]}` 같은 JSON)을 해석하지 않는다. 낙관적 적용·리베이스는 클라이언트 몫.

- 받은 연산은 즉시 `seq = head+1` 을 받고, 모아서(group commit) 한 번의 `write + fdatasync` 로 로그에 적은
  **뒤에** 보낸 사람을 포함한 모두에게 방송한다 — 방송된 연산은 반드시 디스크에 있다.
- 클라이언트 상태 = 스냅숏(`X-Doogle-Seq` 까지 반영) + 그 뒤 연산.
- 의존성은 `ws` 하나. HTTP 는 `node:http` 로 직접 — 경로가 여섯 개뿐이고, 큰 바이트를 흘려보내는 스트리밍과
  WebSocket 업그레이드를 직접 쥐는 편이 Express/Fastify 보다 단순하고 공급망도 작다.

### 디스크 배치 (`DATA_DIR`)

```
shares/<shareId>/meta.json           이름·형식·토큰 SHA-256 해시·현재 스냅숏 seq·로그 세대·마지막 활동
shares/<shareId>/snapshot-<seq>.bin  문서 바이트
shares/<shareId>/ops-<gen>.jsonl     연산 로그(추가만). 한 줄 = {"seq","clientId","clientOpId","op"}
shares/<shareId>/blobs/<seq>.json    1 MB 넘는 연산 본문(줄에는 "opBlob":true)
tmp/  trash/                         업로드 임시·삭제 중(기동 시 비움)
```

- 토큰은 원문을 저장하지 않는다(해시만). 비교는 상수 시간, 세 역할을 모두 비교한다.
- 스냅숏을 올리면 그 seq 이하 연산을 새 로그 세대로 옮겨 지운다(압축). 읽는 중인 옛 파일은 다 읽은 뒤 지운다.
- 쓰다가 꺼져 로그 끝 줄이 깨졌으면 기동 때 잘라 낸다.
- `SHARE_TTL_DAYS`(기본 30일) 넘게 활동이 없는 공유는 6시간마다 도는 GC 가 지운다.

## 계약(클라이언트용)

### HTTP (`/api`)

| 요청 | 권한 | 응답 |
|---|---|---|
| `GET /api/health` | — | `{ok:true, version}` |
| `POST /api/shares` 본문=문서 바이트, `X-Doogle-Filename`(URL 인코딩), `X-Doogle-Format: hwp\|hwpx` | — (IP별 제한) | `201 {shareId, editToken, viewToken, ownerToken, editUrl, viewUrl}` |
| `GET /api/shares/:id/snapshot` | 아무 토큰 | 바이트 + `X-Doogle-Seq`, `X-Doogle-Format`, `X-Doogle-Filename`(URL 인코딩) |
| `GET /api/shares/:id/ops?after=N` | 아무 토큰 | `{ops:[{seq, clientId, clientOpId, op}]}` (seq > N, 스트리밍) |
| `PUT /api/shares/:id/snapshot?seq=N` 본문=문서 바이트 | edit/owner | `{ok:true, stored, snapshotSeq}` |
| `DELETE /api/shares/:id` | owner | `{ok:true}` — 소켓을 4410 으로 닫고 데이터 삭제 |

- 토큰: `Authorization: Bearer <token>`. 토큰이 없거나 틀리거나 권한이 모자라면 공유가 있든 없든 **404**.
- 토큰 32바이트·shareId 16바이트 무작위(base64url). 링크: `${PUBLIC_BASE_URL}/s/${shareId}#t=${token}`
  (토큰이 `#` 뒤라 서버·프록시 로그에 남지 않는다).
- 문서 최대 `MAX_DOC_BYTES`(50 MB, 넘으면 413). HWP5(OLE)·HWPX(ZIP)·HWP3 시그니처가 아니면 415.
- `GET /ops` 에서 `after < 현재 스냅숏 seq` 이면 **410** `{error:"pruned", snapshotSeq}` — 스냅숏부터 다시 받을 것.
  `after > head` 면 409 `{error:"ahead", headSeq}`.
- `PUT /snapshot`: `seq > head` 면 409 `ahead`. `seq <= 현재 스냅숏 seq` 면 다른 참가자가 이미 더 새 것을 올린 것 —
  본문을 버리고 `200 {ok:true, stored:false}`.
- CORS: 기본 `Access-Control-Allow-Origin: *`(Bearer 토큰만 쓰고 쿠키가 없다 — 두글 데스크톱 `tauri://localhost`,
  로컬 개발용). `CORS_ORIGINS` 로 좁힐 수 있다. 사전 요청(OPTIONS) 204, max-age 600.

### WebSocket `GET /api/shares/:id/ws`

토큰은 URL 이 아니라 첫 메시지로. Origin 은 보지 않는다(토큰 인증).

| 방향 | 메시지 |
|---|---|
| C→S (10초 안에) | `{type:"hello", token, clientId?, resume?, name, afterSeq}` |
| S→C | `{type:"welcome", role:"edit"\|"view"\|"owner", headSeq, peers:[{clientId,name}], clientId, resume}` 그 뒤 `afterSeq` 이후 연산을 차례로 |
| C→S | `{type:"op", clientOpId, baseSeq, op}` (edit/owner) |
| S→C | `{type:"reject", clientOpId, headSeq}` — `baseSeq` 가 서버가 매긴 마지막 seq 보다 작다(낡은 문서 기준). 클라이언트가 그 사이 연산에 맞춰 위치를 고친 뒤 같은 clientOpId 로 다시 보낸다. `baseSeq` 가 없으면 예전처럼 받는다 |
| S→모두 | `{type:"op", seq, clientId, clientOpId, op}` — 보낸 사람 포함, seq 빈틈·순서 바뀜 없음 |
| C→S / S→다른 사람 | `{type:"presence", data}` → `{type:"presence", clientId, data}` (저장 안 함, 초당 20개, 32 KB) |
| S→C | `{type:"peer-join"\|"peer-leave", clientId, name}` |
| S→C | `{type:"error", code, clientOpId?}` — `readonly`, `too-large`, `bad-op`, `bad-json`, `storage-error`, `storage-full`, `rate-limited`, `pruned`, `ahead` |

- **clientId 는 서버가 정한다.** welcome 이 `clientId` 와 증표 `resume`(= HMAC(데이터 폴더의 비밀, 공유 id:clientId))을
  준다. 다시 붙을 때 둘을 hello 에 내면 같은 clientId 를 돌려받는다. 증표가 없거나 틀리면 새 id 를 준다 —
  남의 id 를 대서 남의 op 를 중복으로 막거나 남의 연결을 끊을 수 없다. 비밀은 `DATA_DIR/client-id.secret`(0600).

- **중복 제거**: 같은 공유에서 **같은 clientId 가** 이미 seq 를 받은 `clientOpId` 는 무시한다(재접속 뒤 재전송). 원래 메아리는
  `hello.afterSeq` 뒤 따라잡기에 들어 있다. 로그에서 다시 만들어지므로 재시작 뒤에도 유지된다.
  (압축으로 지워진 구간의 id 는 재시작 뒤 잊히지만, 그런 클라이언트는 `pruned` 로 스냅숏부터 다시 받는다.)
- 연산 메시지 최대 `MAX_OP_BYTES`(기본 = `MAX_DOC_BYTES`×4/3 + 2 MB — 문서 통째 연산은 base64). 넘으면 `too-large`;
  한도+1 MB 를 넘으면 ws 가 1009 로 끊는다. 인증 전과 보기 전용 연결은 64 KB 까지만 받는다(크기는 JSON 풀기 전에 본다).
- 연결마다 초당 `RATE_OPS_PER_SECOND` 개(순간 4배)까지 — 넘으면 `rate-limited`(클라이언트가 잠시 뒤 다시 보낸다).
- 전체 데이터가 `MAX_TOTAL_BYTES` 를 넘으면 새 공유는 507 `storage-full`, 새 op 는 `storage-full`.
- 두글 클라이언트는 스냅숏을 올리지 않는다(`PUT /snapshot` 은 남아 있다). 내보낸 파일을 다시 열면 모델의 숨은
  부분이 달라져, 중간 스냅숏으로 들어온 사람과 처음부터 있던 사람의 모델이 어긋날 수 있어서다. 새 참가자는
  처음 스냅숏 + 모든 연산을 따라 실행한다.
- 하트비트: 25초마다 ping, 응답 없으면 끊는다. 송신 버퍼가 256 MB 넘게 밀린 소켓도 끊는다.
- `afterSeq < 스냅숏 seq`(또는 > head) 이면 `{type:"error", code:"pruned"|"ahead", snapshotSeq, headSeq}` 후 4409.
- 닫기 코드: `4404` 인증 실패/없음, `4408` 인증 시간 초과, `4400` 프로토콜 위반, `4409` 다시 동기화 필요,
  `4410` 공유 종료, `4001` 같은 clientId 로 새 연결이 들어옴, `1011` 저장소 오류, `1012` 서버 재시작.

## 환경 변수

| 이름 | 기본값 | 설명 |
|---|---|---|
| `PORT` / `HOST` | `8787` / `0.0.0.0` | 듣는 주소 |
| `DATA_DIR` | `/data` | 저장소 |
| `WEB_ROOT` | `/app/web` | 웹 편집기(rhwp-studio `dist/`). 없으면 정적 경로는 404, API 는 동작 |
| `PUBLIC_BASE_URL` | (빈 값 → 요청 Host 로 짐작) | 링크 앞부분, 예 `https://doogle.example.synology.me`. https 면 HSTS 도 붙인다 |
| `TRUST_PROXY` | (없음) | `X-Forwarded-*` 를 믿을 프록시 IP/CIDR 목록. `loopback`, `private` 단축어 |
| `SHARE_TTL_DAYS` | `30` | 활동 없는 공유 보존 기간 |
| `MAX_DOC_BYTES` | `52428800` | 문서 업로드 한도 |
| `MAX_OP_BYTES` | `MAX_DOC_BYTES`×4/3+2MB | 연산 메시지 한도 |
| `MAX_TOTAL_BYTES` | `21474836480` (20 GB) | 공유 데이터 전체 한도 |
| `RATE_OPS_PER_SECOND` | `50` | 연결당 연산(순간 최대 4배) |
| `INLINE_OP_MAX_BYTES` | `1048576` | 이보다 큰 연산은 blobs/ 로 |
| `RATE_CREATE_PER_HOUR` | `30` | IP당 공유 생성(순간 최대 = 1/4) |
| `RATE_WS_PER_MINUTE` | `60` | IP당 WebSocket 연결 |
| `RATE_PRESENCE_PER_SECOND` | `20` | 소켓당 presence |
| `CSP_CONNECT_EXTRA` | (없음) | CSP `connect-src` 추가(예: 웹에서 AI 도우미를 쓰려면 `https://api.anthropic.com`) |
| `CORS_ORIGINS` | `*` | API CORS 허용 출처(쉼표) |
| `AUTH_TIMEOUT_MS` / `HEARTBEAT_MS` | `10000` / `25000` | |

### 웹 편집기 보안 헤더

`Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:; font-src 'self' data: blob: https://cdn.jsdelivr.net; connect-src 'self' wss://<도메인>
https://cdn.jsdelivr.net; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none';
frame-ancestors 'none'` + `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `nosniff`, COOP/CORP same-origin.

- 인라인 스크립트는 없다 — rhwp-studio 가 이미 `theme-init.js`/`locale-init.js` 로 뺐다.
- `style-src 'unsafe-inline'`: index.html 과 편집기가 `style` 속성을 쓴다.
- `cdn.jsdelivr.net`: 한글 웹폰트(HCR돋움, 함초롬바탕 등). `RHWP_DISABLE_EXTERNAL_WEBFONTS=1` 로 빌드하면 뺄 수 있다.
- 번들에 AI 제공자 SDK(api.anthropic.com 등)가 들어 있지만 기본 CSP 는 막는다 — 필요하면 `CSP_CONNECT_EXTRA`.

## 로컬 실행·테스트

```sh
cd share-server
npm ci
npm test                      # tsc 빌드 + node:test 11개
npm run build
PORT=8787 DATA_DIR=./.data WEB_ROOT=../rhwp-studio/dist PUBLIC_BASE_URL=http://127.0.0.1:8787 node dist/src/index.js
```

## NAS 배포

NAS 쪽 디렉터리: `/volume1/docker/doogle-share/` (`compose.yaml`, `.env`, `src/`, `data/`, `sshd/`).
이미지는 **NAS 에서** 빌드한다(이 PC 의 도커 엔진 불필요). `deploy/deploy.ps1` 이 rhwp-studio 를 빌드하고
`share-server/` + `web/`(= rhwp-studio/dist) 를 tar 로 묶어 ssh 로 올린 뒤 compose 를 돌린다.

필요: PowerShell 7, `C:\Program Files\OpenSSH\ssh.exe` 10.x(내장 `System32\OpenSSH` 9.5 는 `~/.ssh/config` 의
mlkem 설정을 못 읽는다 — 스크립트가 알아서 고른다), 저장소 루트 `pkg/` 의 WASM 빌드.

### 1. 처음 한 번 (내장 DSM sshd + sudo)

저장소 루트에서 **한 줄**:

```powershell
pwsh share-server/deploy/deploy.ps1 -Bootstrap -PublicBaseUrl https://<DDNS 도메인>
```

웹 편집기 빌드 → 업로드(`nas` 별칭, 포트 25565) → `~/.ssh/nas_deploy.pub` 를 `sshd/authorized_keys` 로 →
`.env` 작성 → `bootstrap.sh` 가 `sudo docker compose up -d --build` 를 실행한다. **sudo 비밀번호는 그때
터미널에서 직접 입력**한다(스크립트는 비밀번호를 받지도 저장하지도 않는다). 끝나면 sshd 호스트 키 지문이 출력된다.

### 2. `nas-pq` 별칭 추가 (`~/.ssh/config`, 직접 편집)

```
Host nas-pq
    HostName <NAS 의 LAN IP>
    Port 2222
    User deploy
    IdentityFile ~/.ssh/nas_deploy
    IdentitiesOnly yes
    KexAlgorithms mlkem768x25519-sha256,sntrup761x25519-sha512
    HostKeyAlgorithms ssh-ed25519

Host nas-pq-ts
    HostName <NAS 의 Tailscale IP>
    Port 2222
    User deploy
    IdentityFile ~/.ssh/nas_deploy
    IdentitiesOnly yes
    KexAlgorithms mlkem768x25519-sha256,sntrup761x25519-sha512
    HostKeyAlgorithms ssh-ed25519
```

처음 접속 `ssh nas-pq docker ps` 에서 호스트 키 지문이 bootstrap 출력과 같은지 확인한다.
접속 후 `ssh -v nas-pq true 2>&1 | grep 'kex: algorithm'` → `mlkem768x25519-sha256` 이 보여야 한다.

### 3. 이후 배포 (sudo 없음)

```powershell
pwsh share-server/deploy/deploy.ps1                 # 웹 편집기 다시 빌드 + share-server 재기동
pwsh share-server/deploy/deploy.ps1 -SkipWebBuild   # 서버만
pwsh share-server/deploy/deploy.ps1 -UpdateSshd     # sshd 컨테이너도 교체(분리된 도우미 컨테이너가 진행)
pwsh share-server/deploy/deploy.ps1 -HostAlias nas-pq-ts   # 밖에서 Tailscale 로
```

### 4. DSM 리버스 프록시 (HTTPS → localhost:8787)

제어판 → 로그인 포털 → 고급 → 역방향 프록시 → 생성:

- 소스: 프로토콜 **HTTPS**, 호스트 이름 `<DDNS 도메인>`, 포트 **443**, (선택) HSTS 사용
- 대상: 프로토콜 **HTTP**, 호스트 이름 **localhost**, 포트 **8787**
- 사용자 지정 머리글 → 생성 → **WebSocket** (Upgrade/Connection 두 줄이 들어간다).
  `X-Forwarded-For`(`$proxy_add_x_forwarded_for`), `X-Forwarded-Proto`(`$scheme`) 도 없으면 추가.
- 고급 설정: 프록시 읽기 시간 초과는 기본 60초면 충분(서버가 25초마다 ping).
- 제어판 → 보안 → 인증서: DDNS 도메인의 Let's Encrypt 인증서를 이 역방향 프록시 항목에 지정.
- 문서 업로드(최대 50 MB)가 413 으로 막히면 DSM nginx 의 본문 크기 제한을 확인.

### 5. 방화벽 (제어판 → 보안 → 방화벽 → 규칙 편집, "모든 인터페이스")

| 순서 | 포트 | 출처 | 동작 |
|---|---|---|---|
| 1 | TCP 2222 | 192.168.0.0/24 | 허용 |
| 2 | TCP 2222 | 100.64.0.0/10 (Tailscale) | 허용 |
| 3 | TCP 443 | 모두 | 허용 (공유 사이트) |
| … | (기존 DSM 규칙 유지) | | |
| 끝 | 모두 | 모두 | 거부 ("일치하는 규칙이 없으면 액세스 거부") |

- 공유기에서는 **443 만** NAS 로 포워딩한다. 2222·8787 은 포워딩하지 않는다.
- sshd 컨테이너는 `network_mode: host` 라 DSM 방화벽을 그대로 탄다(도커 포트 게시는 방화벽을 비껴간다).
  sshd 자체도 `AllowUsers deploy@192.168.0.0/24 deploy@100.64.0.0/10` 으로 출처를 한 번 더 막는다(`SSHD_ALLOW_FROM`).
- share-server 는 `127.0.0.1:8787` 에만 묶여 밖에서 직접 닿지 않는다.

### 6. 내장 DSM SSH 끄기

`ssh nas-pq docker ps` 가 LAN 과 Tailscale 양쪽에서 되는 것을 확인한 뒤:
제어판 → 터미널 및 SNMP → 터미널 → **SSH 서비스 활성화** 해제 → 적용.
(비상시 DSM 웹 화면에서 다시 켤 수 있다. 끈 뒤에는 `-Bootstrap` 대신 기본 배포만 쓴다.)

## 보안 메모

- **sshd 컨테이너에 도커 소켓을 마운트한다 = NAS root 권한과 같다.** deploy 는 소켓 그룹(gid 0)에 들어 있어
  sudo 없이 도커를 쓴다. 이를 받아들이는 근거: 공개키 전용(ed25519, 비밀번호·키보드 인증 없음), PQ 하이브리드
  KEX 만(고전 KEX 로 떨어지지 않음), root 로그인 금지, 포워딩 전부 금지, LAN/Tailscale 출처만(방화벽 + AllowUsers).
  개인 키가 새면 NAS 전체가 위험하다 — 키를 하드웨어 키(`sk-ssh-ed25519`)로 바꾸는 것을 권한다(그대로 받는다).
- sshd: Alpine 3.25, OpenSSH 10.6p2. 빌드할 때 `ssh -Q kex` 로 두 PQ 알고리즘을 확인하고 `sshd -t` 로 설정을
  검사한다 — 어긋나면 이미지 빌드가 실패한다. 호스트 키는 `sshd/hostkeys/` 에 보존된다.
- share-server: 비 root(uid 1034), 읽기 전용 루트, `cap_drop: ALL`, no-new-privileges, 메모리 1 GB.
- 링크를 가진 사람은 누구나 편집할 수 있다(보기 링크는 읽기만). 링크를 끝내려면 소유자 토큰으로 DELETE.
