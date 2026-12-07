#!/bin/sh
# 배포용 sshd 시작: 호스트 키(볼륨에 보존), authorized_keys 복사, 도커 소켓 권한 점검.
set -eu

KEY=/etc/ssh/hostkeys/ssh_host_ed25519_key
if [ ! -s "$KEY" ]; then
  echo "[sshd] ed25519 호스트 키를 새로 만든다"
  ssh-keygen -q -t ed25519 -N '' -C "doogle-deploy-sshd" -f "$KEY"
fi
chmod 600 "$KEY"
echo "[sshd] 호스트 키 지문: $(ssh-keygen -lf "$KEY.pub")"

SRC=/config/authorized_keys
if [ ! -s "$SRC" ]; then
  echo "[sshd] $SRC 가 비어 있거나 없다 — 접속할 수 있는 키가 없다" >&2
  exit 1
fi
# StrictModes: 키 파일과 상위 디렉터리가 root 소유·남이 못 쓰게. 마운트한 파일은 NAS 쪽 uid 라 그대로 못 쓴다.
mkdir -p /run/ssh-auth
chmod 0755 /run/ssh-auth
# 공개키 줄만 남긴다(옵션 없는 ed25519 / sk-ed25519).
grep -E '^(ssh-ed25519|sk-ssh-ed25519@openssh\.com) ' "$SRC" > /run/ssh-auth/deploy || true
chown root:root /run/ssh-auth/deploy
chmod 0644 /run/ssh-auth/deploy
echo "[sshd] 허용 키 $(wc -l < /run/ssh-auth/deploy)개"

if [ -S /var/run/docker.sock ]; then
  SG=$(stat -c %g /var/run/docker.sock)
  if ! id -G deploy | tr ' ' '\n' | grep -qx "$SG"; then
    echo "[sshd] 경고: docker.sock gid=$SG 인데 deploy 가 그 그룹이 아니다 — DOCKER_SOCK_GID=$SG 로 다시 빌드할 것" >&2
  fi
fi

mkdir -p /run/sshd /home/deploy
chown deploy: /home/deploy

# 출처 제한: SSHD_ALLOW_FROM="192.168.0.0/24,100.64.0.0/10" → AllowUsers deploy@192.168.0.0/24 deploy@100.64.0.0/10
ALLOW="deploy"
if [ -n "${SSHD_ALLOW_FROM:-}" ]; then
  ALLOW=""
  for net in $(echo "$SSHD_ALLOW_FROM" | tr ',' ' '); do ALLOW="$ALLOW deploy@$net"; done
  ALLOW="${ALLOW# }"
fi
echo "[sshd] AllowUsers $ALLOW"
exec /usr/sbin/sshd -D -e -f /etc/ssh/sshd_config -o "AllowUsers=$ALLOW"
