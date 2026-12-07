#Requires -Version 7
<#
.SYNOPSIS
  두글 공유 서버를 시놀로지 NAS 에 배포한다(Windows 개발 PC 에서 실행).

.DESCRIPTION
  1. rhwp-studio 웹 편집기를 빌드한다(npm run build → rhwp-studio/dist). -SkipWebBuild 로 건너뜀.
  2. 임시 폴더에 빌드 컨텍스트를 모은다: share-server/ (node_modules·dist 제외) + web/ (= rhwp-studio/dist).
  3. tar 로 묶어 ssh 로 NAS 의 /volume1/docker/doogle-share/src 에 풀어 넣는다.
  4. NAS 에서 이미지를 빌드하고 띄운다(이 PC 의 도커 엔진은 필요 없다).

  처음 한 번(-Bootstrap): 내장 DSM sshd(별칭 nas)로 올리고, bootstrap.sh 가 sudo docker compose up 을
  한다 — sudo 비밀번호는 사용자가 터미널에서 직접 친다. 이 스크립트는 비밀번호를 다루지 않는다.
  그 뒤로는 기본값(별칭 nas-pq = sshd 컨테이너, 2222)으로 sudo 없이 배포한다.

.EXAMPLE
  # 처음 한 번
  pwsh share-server/deploy/deploy.ps1 -Bootstrap -PublicBaseUrl https://doogle.example.synology.me

.EXAMPLE
  # 이후 배포(웹 편집기 다시 빌드 + share-server 재기동)
  pwsh share-server/deploy/deploy.ps1

.EXAMPLE
  # 서버 코드만 바꿨을 때
  pwsh share-server/deploy/deploy.ps1 -SkipWebBuild
#>
[CmdletBinding()]
param(
  [switch]$Bootstrap,
  [string]$PublicBaseUrl,
  [string]$HostAlias,
  [switch]$SkipWebBuild,
  # sshd 컨테이너(2222)에 넣을 공개키. 기본: ~/.ssh/nas_deploy.pub
  [string]$PublicKeyPath = (Join-Path $HOME '.ssh/nas_deploy.pub'),
  # sshd 컨테이너 자신도 다시 빌드·교체한다(분리된 도우미 컨테이너가 교체 — 접속이 끊겨도 끝까지 진행).
  [switch]$UpdateSshd,
  # 이 PC 에 도커 엔진이 돌고 있으면 올리기 전에 이미지가 빌드되는지 미리 확인한다.
  [switch]$LocalBuildCheck,
  # -Bootstrap 에서 올리기·설정까지만 하고 sudo 첫 기동은 건너뛴다(나중에 직접 bootstrap.sh)
  [switch]$NoStart
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$Remote = '/volume1/docker/doogle-share'
$ShareDir = Resolve-Path (Join-Path $PSScriptRoot '..')
$RepoRoot = Resolve-Path (Join-Path $ShareDir '..')
$StudioDir = Join-Path $RepoRoot 'rhwp-studio'
if (-not $HostAlias) { $HostAlias = if ($Bootstrap) { 'nas' } else { 'nas-pq' } }

function Step($msg) { Write-Host "`n== $msg" -ForegroundColor Cyan }

# ~/.ssh/config 의 KexAlgorithms(mlkem768x25519-sha256)를 아는 ssh 를 고른다.
# Windows 내장 C:\Windows\System32\OpenSSH\ssh.exe(9.5)는 이 설정을 읽지 못하고 멈춘다.
function Find-PqSsh {
  $cands = @(
    (Join-Path $env:ProgramFiles 'OpenSSH\ssh.exe')
  ) + @(Get-Command ssh -All -ErrorAction SilentlyContinue | ForEach-Object Source)
  foreach ($c in $cands | Select-Object -Unique) {
    if (-not $c -or -not (Test-Path $c)) { continue }
    $kex = & $c -Q kex 2>$null
    if ($kex -contains 'mlkem768x25519-sha256') { return $c }
  }
  throw 'mlkem768x25519-sha256 을 아는 ssh 가 없다 — Win32-OpenSSH 10.x 를 C:\Program Files\OpenSSH 에 설치할 것(winget install Microsoft.OpenSSH.Preview)'
}

# 원격 명령을 실행하며 로컬 파일을 표준 입력으로 흘린다(PowerShell 파이프는 바이트를 건드릴 수 있어 쓰지 않는다).
function Invoke-SshStdin([string]$Ssh, [string]$Alias, [string]$Command, [string]$InputFile) {
  $psi = [System.Diagnostics.ProcessStartInfo]::new($Ssh)
  foreach ($a in @('-o', 'BatchMode=yes', $Alias, $Command)) { $psi.ArgumentList.Add($a) }
  $psi.UseShellExecute = $false
  $psi.RedirectStandardInput = $true
  $p = [System.Diagnostics.Process]::Start($psi)
  $fs = [System.IO.File]::OpenRead($InputFile)
  try { $fs.CopyTo($p.StandardInput.BaseStream) } finally { $fs.Dispose(); $p.StandardInput.Close() }
  $p.WaitForExit()
  if ($p.ExitCode -ne 0) { throw "ssh $Alias 실패(종료 코드 $($p.ExitCode)): $Command" }
}

function Invoke-Ssh([string]$Ssh, [string]$Alias, [string]$Command, [switch]$Tty) {
  $sshArgs = if ($Tty) { @('-t', $Alias, $Command) } else { @('-o', 'BatchMode=yes', $Alias, $Command) }
  & $Ssh @sshArgs
  if ($LASTEXITCODE -ne 0) { throw "ssh $Alias 실패(종료 코드 $LASTEXITCODE): $Command" }
}

$ssh = Find-PqSsh
Write-Host "ssh: $ssh → $HostAlias"

# ── 1. 웹 편집기 빌드 ──────────────────────────────────────
$dist = Join-Path $StudioDir 'dist'
if (-not $SkipWebBuild) {
  Step 'rhwp-studio 빌드 (npm run build = tsc && vite build; WASM 은 저장소 루트 pkg/ 를 쓴다)'
  if (-not (Test-Path (Join-Path $RepoRoot 'pkg/rhwp_bg.wasm'))) {
    throw 'pkg/rhwp_bg.wasm 이 없다 — 먼저 저장소 루트에서 .\scripts\wasm-pack-locked.cmd --target web --out-dir pkg'
  }
  Push-Location $StudioDir
  # 서비스 워커를 넣지 않는다(이미 깔린 것은 지운다) — 공유 링크(/s/<id>)를 sw 가 index.html(rhwp 화면)로
  # 바꿔 내주고, 링크를 처음 여는 사람에게 34MB 를 미리 받게 해서다. 데스크탑 빌드와 같은 스위치.
  $env:DOOGLE_DESKTOP = '1'
  try {
    npm run build
    if ($LASTEXITCODE -ne 0) { throw 'rhwp-studio 빌드 실패' }
  } finally { Pop-Location; Remove-Item Env:DOOGLE_DESKTOP -ErrorAction SilentlyContinue }
}
if (-not (Test-Path (Join-Path $dist 'index.html'))) { throw "$dist/index.html 이 없다 — -SkipWebBuild 를 빼고 다시" }

# ── 2. 빌드 컨텍스트 모으기 ───────────────────────────────
Step '빌드 컨텍스트 준비'
$stage = Join-Path ([System.IO.Path]::GetTempPath()) ("doogle-share-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $stage | Out-Null
try {
  robocopy $ShareDir $stage /E /NFL /NDL /NJH /NJS /NP /XD node_modules dist web .git | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "robocopy 실패($LASTEXITCODE)" }
  robocopy $dist (Join-Path $stage 'web') /E /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "robocopy 실패($LASTEXITCODE)" }
  $global:LASTEXITCODE = 0

  if ($LocalBuildCheck) {
    Step '로컬 이미지 빌드 확인'
    docker version --format '{{.Server.Version}}' 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) { Write-Warning '이 PC 의 도커 엔진이 꺼져 있다 — 로컬 확인은 건너뛴다' }
    else {
      docker build -t doogle-share-server:check $stage
      if ($LASTEXITCODE -ne 0) { throw 'share-server 이미지 빌드 실패' }
      docker build -t doogle-deploy-sshd:check (Join-Path $stage 'deploy/sshd')
      if ($LASTEXITCODE -ne 0) { throw 'sshd 이미지 빌드 실패' }
    }
  }

  $tar = "$stage.tar"
  tar.exe -cf $tar -C $stage .
  if ($LASTEXITCODE -ne 0) { throw 'tar 실패' }
  $mb = [math]::Round((Get-Item $tar).Length / 1MB, 1)

  # ── 3. 올리기 ──────────────────────────────────────────
  Step "NAS 로 올리기 ($mb MB)"
  $unpack = @"
set -e
R=$Remote
mkdir -p `$R
rm -rf `$R/src.new && mkdir -p `$R/src.new
tar -xf - -C `$R/src.new
rm -rf `$R/src.old
if [ -d `$R/src ]; then mv `$R/src `$R/src.old; fi
mv `$R/src.new `$R/src
rm -rf `$R/src.old
cp `$R/src/deploy/compose.yaml `$R/compose.yaml
"@ -replace "`r", ''
  Invoke-SshStdin $ssh $HostAlias $unpack $tar

  if ($Bootstrap) {
    Step '첫 설정 파일(공개키, .env)'
    if (-not (Test-Path $PublicKeyPath)) { throw "공개키가 없다: $PublicKeyPath" }
    $pub = (Get-Content $PublicKeyPath -Raw).Trim()
    if ($pub -notmatch '^(ssh-ed25519|sk-ssh-ed25519@openssh\.com) ') { throw '공개키는 ed25519 여야 한다' }
    $tmpKey = "$stage.pub"
    [System.IO.File]::WriteAllText($tmpKey, "$pub`n")
    Invoke-SshStdin $ssh $HostAlias "mkdir -p $Remote/sshd && cat > $Remote/sshd/authorized_keys && chmod 644 $Remote/sshd/authorized_keys" $tmpKey

    if ($PublicBaseUrl) {
      if ($PublicBaseUrl -notmatch '^https://[A-Za-z0-9.-]+(:\d+)?$') { throw 'PublicBaseUrl 은 https://호스트 형식(끝 / 없이)' }
      $envFile = "$stage.env"
      [System.IO.File]::WriteAllText($envFile, "PUBLIC_BASE_URL=$PublicBaseUrl`n")
      # 이미 있으면 PUBLIC_BASE_URL 줄만 바꾼다(DOCKER_SOCK_GID 등 다른 줄은 둔다).
      Invoke-SshStdin $ssh $HostAlias "cd $Remote && cat > .env.new && touch .env && grep -v '^PUBLIC_BASE_URL=' .env >> .env.new || true; mv .env.new .env" $envFile
    }

    if ($NoStart) {
      Write-Host "`n올리기 끝. 첫 기동: ssh -t nas sh $Remote/src/deploy/bootstrap.sh (sudo 비밀번호 직접 입력)" -ForegroundColor Green
      return
    }
    Step '첫 기동 — sudo 비밀번호는 아래에서 직접 입력'
    Invoke-Ssh $ssh $HostAlias "sh $Remote/src/deploy/bootstrap.sh" -Tty
    Write-Host "`n다음: README 의 nas-pq 별칭을 ~/.ssh/config 에 넣고, 위 지문과 맞는지 확인하며 'ssh nas-pq docker ps' 로 접속해 본다." -ForegroundColor Green
    return
  }

  # ── 4. 빌드·재기동(sshd 컨테이너 안에서, sudo 없음) ──────
  Step 'NAS 에서 빌드·재기동'
  $compose = "docker compose -f $Remote/compose.yaml --project-directory $Remote"
  Invoke-Ssh $ssh $HostAlias "$compose up -d --build share-server && $compose ps"
  if ($UpdateSshd) {
    Step 'sshd 컨테이너 교체(분리된 도우미 컨테이너가 진행 — 접속이 끊길 수 있다)'
    Invoke-Ssh $ssh $HostAlias ("$compose build sshd && docker run -d --rm --name doogle-sshd-updater " +
      "-v /var/run/docker.sock:/var/run/docker.sock -v ${Remote}:${Remote} -w $Remote " +
      "--entrypoint docker doogle-deploy-sshd:latest compose -f $Remote/compose.yaml --project-directory $Remote up -d --no-deps sshd")
  }
  Invoke-Ssh $ssh $HostAlias 'i=0; until wget -qO- http://127.0.0.1:8787/api/health 2>/dev/null; do i=$((i+1)); [ $i -ge 30 ] && exit 1; sleep 1; done'
  Write-Host "`n배포 완료" -ForegroundColor Green
}
finally {
  Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
  Remove-Item -Force "$stage.tar", "$stage.pub", "$stage.env" -ErrorAction SilentlyContinue
}
