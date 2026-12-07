# 배포 전용 SSH 컨테이너 — 양자내성(PQ) 하이브리드 키 교환만 받는 OpenSSH.
#
# Alpine 3.25 의 openssh 10.6_p2 를 쓴다(2026-12 확인: sshd / sshd-session / sshd-auth 바이너리에
# mlkem768x25519-sha256 과 sntrup761x25519-sha512 가 들어 있다). ML-KEM 은 OpenSSH 9.9 부터.
# docker CLI + compose/buildx 플러그인을 넣어 deploy 사용자가 NAS 의 도커를 다룬다.
FROM alpine:3.25

# 호스트 /var/run/docker.sock 의 gid. 시놀로지 DSM 7 은 root:root 0660 이라 0.
ARG DOCKER_SOCK_GID=0
# NAS 의 deploy 와 같은 uid/gid — 올린 파일의 소유자가 호스트에서도 deploy 가 된다.
ARG DEPLOY_UID=1034
ARG DEPLOY_GID=100

# 빌드 중 확인: OpenSSH 10.x 이고 두 PQ 키 교환을 안다 — 아니면 빌드가 실패한다.
# 잠긴 계정('!')은 sshd 가 공개키로도 막으므로 deploy 의 비밀번호 칸을 '*'(비밀번호 없음)로 둔다.
# 비밀번호 로그인은 sshd_config 에서 꺼져 있다.
RUN apk add --no-cache \
      openssh-server openssh-keygen openssh-client-default \
      docker-cli docker-cli-compose docker-cli-buildx \
      tar gzip tini \
 && ssh -V 2>&1 | grep -q 'OpenSSH_1[0-9]' \
 && ssh -Q kex | grep -qx 'mlkem768x25519-sha256' \
 && ssh -Q kex | grep -qx 'sntrup761x25519-sha512' \
 && (getent group "$DEPLOY_GID" >/dev/null || addgroup -g "$DEPLOY_GID" deploy) \
 && adduser -D -u "$DEPLOY_UID" -G "$(getent group "$DEPLOY_GID" | cut -d: -f1)" -h /home/deploy -s /bin/sh deploy \
 && echo 'deploy:*' | chpasswd -e \
 && if [ "$DOCKER_SOCK_GID" = "0" ]; then addgroup deploy root; \
    else (getent group "$DOCKER_SOCK_GID" >/dev/null || addgroup -g "$DOCKER_SOCK_GID" dockersock) \
         && addgroup deploy "$(getent group "$DOCKER_SOCK_GID" | cut -d: -f1)"; fi \
 && rm -f /etc/ssh/ssh_host_* \
 && mkdir -p /etc/ssh/hostkeys

COPY sshd_config /etc/ssh/sshd_config
COPY entrypoint.sh /usr/local/bin/entrypoint.sh

# 설정 문법 확인(임시 호스트 키로). 줄바꿈이 CRLF 로 들어왔으면 고친다(Windows 체크아웃 대비).
RUN sed -i 's/\r$//' /etc/ssh/sshd_config /usr/local/bin/entrypoint.sh \
 && chmod 0644 /etc/ssh/sshd_config && chmod 0755 /usr/local/bin/entrypoint.sh \
 && ssh-keygen -q -t ed25519 -N '' -f /tmp/hk \
 && mkdir -p /run/sshd \
 && sshd -t -f /etc/ssh/sshd_config -o HostKey=/tmp/hk \
 && rm -f /tmp/hk /tmp/hk.pub

EXPOSE 2222
VOLUME ["/etc/ssh/hostkeys"]
HEALTHCHECK --interval=60s --timeout=5s --retries=3 CMD pgrep -x sshd >/dev/null || exit 1
ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/entrypoint.sh"]
