#!/bin/sh
# 처음 한 번만: NAS 내장 sshd(호스트 별칭 nas)로 들어와 deploy 계정으로 실행한다.
#   deploy.ps1 -Bootstrap 이 src/ · .env · sshd/authorized_keys 를 올린 뒤 이 스크립트를 부른다.
# DSM 의 도커 소켓은 root 전용이라 이번 한 번은 sudo 가 필요하다. 비밀번호는 sudo 가 터미널에서
# 직접 묻는다 — 이 스크립트는 비밀번호를 받거나 저장하지 않는다.
# 이후 배포는 sshd 컨테이너(nas-pq, 포트 2222)로 sudo 없이 한다.
set -eu

ROOT=/volume1/docker/doogle-share
DOCKER=/usr/local/bin/docker
cd "$ROOT"

[ -f src/deploy/compose.yaml ] || { echo "src/ 가 없다 — deploy.ps1 -Bootstrap 으로 먼저 올릴 것" >&2; exit 1; }
[ -s sshd/authorized_keys ] || { echo "sshd/authorized_keys 가 비어 있다" >&2; exit 1; }
[ -s .env ] || { echo ".env 가 없다(PUBLIC_BASE_URL)" >&2; exit 1; }

# 폴더 주인(deploy) — root 로 실행해도(DSM 작업 스케줄러 등) 파일과 컨테이너는 root 가 아니다
OWN_UID=$(stat -c %u "$ROOT"); OWN_GID=$(stat -c %g "$ROOT")
[ "$OWN_UID" != 0 ] || { echo "$ROOT 주인이 root 다 — deploy 계정 폴더여야 한다" >&2; exit 1; }

cp src/deploy/compose.yaml compose.yaml
mkdir -p data sshd/hostkeys
chmod 700 data
chmod 644 sshd/authorized_keys
if [ "$(id -u)" = 0 ]; then chown -R "$OWN_UID:$OWN_GID" compose.yaml data sshd .env; fi

SOCK_GID=$(stat -c %g /var/run/docker.sock)
if ! grep -q '^DOCKER_SOCK_GID=' .env; then
  echo "DOCKER_SOCK_GID=$SOCK_GID" >> .env
fi
if ! grep -q '^SHARE_UID=' .env; then
  printf 'SHARE_UID=%s\nSHARE_GID=%s\n' "$OWN_UID" "$OWN_GID" >> .env
fi

SUDO=sudo
[ "$(id -u)" = 0 ] && SUDO=
echo
echo "== 두글 공유 서버 첫 기동 =="
[ -n "$SUDO" ] && echo "sudo 가 비밀번호를 물으면 DSM 의 $(id -un) 계정 비밀번호를 입력하세요."
echo
$SUDO "$DOCKER" compose -f "$ROOT/compose.yaml" --project-directory "$ROOT" up -d --build
$SUDO "$DOCKER" compose -f "$ROOT/compose.yaml" --project-directory "$ROOT" ps

# 호스트 키 지문 — 처음 nas-pq 로 접속할 때 이 값과 맞는지 확인한다.
i=0
while [ ! -s sshd/hostkeys/ssh_host_ed25519_key.pub ] && [ $i -lt 20 ]; do sleep 1; i=$((i + 1)); done
if [ -s sshd/hostkeys/ssh_host_ed25519_key.pub ]; then
  echo
  echo "배포용 sshd(2222) 호스트 키 지문:"
  ssh-keygen -lf sshd/hostkeys/ssh_host_ed25519_key.pub
fi
echo
echo "건강 확인:"
curl -fsS http://127.0.0.1:8787/api/health || echo "(아직 기동 중일 수 있다 — 잠시 뒤 다시)"
echo
