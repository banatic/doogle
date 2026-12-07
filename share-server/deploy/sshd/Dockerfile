# 배포 전용 SSH 컨테이너 — 양자내성(PQ) 하이브리드 키 교환만 받는 OpenSSH.
#
# OpenSSH 10.6p2 를 공식 소스에서 직접 빌드한다(ML-KEM 은 9.9 부터). Alpine 패키지를 쓰지 않는 까닭:
# 시놀로지 DSM 7 의 커널(4.4)은 Alpine openssh 의 seccomp 샌드박스를 받지 않아
# (prctl(PR_SET_SECCOMP): Invalid argument) 접속마다 sshd-session 이 죽는다. 리눅스에서 rlimit 샌드박스는
# 빌드되지 않으므로 시스템 호출 샌드박스 없이 빌드한다(--with-sandbox=no). 권한 분리(privsep)는 그대로라
# 인증 전 단계 프로세스는 권한 없는 sshd 사용자로 /var/empty 에 chroot 된다. 컨테이너도 읽기 전용·no-new-privileges.
# docker CLI + compose/buildx 플러그인을 넣어 deploy 사용자가 NAS 의 도커를 다룬다.

ARG OPENSSH_VERSION=10.6p2
ARG OPENSSH_SHA256=9ae44872090cf2f06b3cf9ff147e7f16f309671340763ed2f99248398ae29d5b

FROM alpine:3.25 AS openssh
ARG OPENSSH_VERSION
ARG OPENSSH_SHA256
RUN apk add --no-cache build-base linux-headers openssl-dev zlib-dev curl
WORKDIR /build
# 소스 무결성: 받은 tar 의 SHA-256 이 위 고정값과 다르면 빌드가 멈춘다.
RUN curl -fsSLo openssh.tar.gz "https://cdn.openbsd.org/pub/OpenBSD/OpenSSH/portable/openssh-${OPENSSH_VERSION}.tar.gz" \
 && echo "${OPENSSH_SHA256}  openssh.tar.gz" | sha256sum -c - \
 && tar -xzf openssh.tar.gz --strip-components=1 \
 && ./configure --prefix=/usr --sysconfdir=/etc/ssh --libexecdir=/usr/lib/ssh \
      --with-privsep-path=/var/empty --with-privsep-user=sshd --with-pid-dir=/run \
      --with-sandbox=no --without-pam --without-kerberos5 \
 && make -j"$(nproc)" \
 && make install-nokeys DESTDIR=/out \
 && rm -rf /out/usr/share/man /out/etc/ssh/moduli.out

FROM alpine:3.25

# 호스트 /var/run/docker.sock 의 gid. 시놀로지 DSM 7 은 root:root 0660 이라 0.
ARG DOCKER_SOCK_GID=0
# NAS 의 deploy 와 같은 uid/gid — 올린 파일의 소유자가 호스트에서도 deploy 가 된다.
ARG DEPLOY_UID=1034
ARG DEPLOY_GID=100

COPY --from=openssh /out/usr/bin/ /usr/bin/
COPY --from=openssh /out/usr/sbin/sshd /usr/sbin/sshd
COPY --from=openssh /out/usr/lib/ssh/ /usr/lib/ssh/

# 빌드 중 확인: OpenSSH 10.x 이고 두 PQ 키 교환을 안다 — 아니면 빌드가 실패한다.
# 잠긴 계정('!')은 sshd 가 공개키로도 막으므로 deploy 의 비밀번호 칸을 '*'(비밀번호 없음)로 둔다.
# 비밀번호 로그인은 sshd_config 에서 꺼져 있다.
RUN apk add --no-cache \
      libcrypto3 zlib \
      docker-cli docker-cli-compose docker-cli-buildx \
      tar gzip tini \
 && ssh -V 2>&1 | grep -q 'OpenSSH_1[0-9]' \
 && ssh -Q kex | grep -qx 'mlkem768x25519-sha256' \
 && ssh -Q kex | grep -qx 'sntrup761x25519-sha512' \
 && mkdir -p /var/empty && chmod 0755 /var/empty \
 && (id sshd >/dev/null 2>&1 || adduser -S -D -H -h /var/empty -s /sbin/nologin sshd) \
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
