# 두글 E2E

실제 편집기 화면(헤드리스 Chrome)을 진짜 입력(마우스·키보드·파일·클립보드)으로 몰아 사용자 흐름을 검증한다.

```
node rhwp-studio/e2e/<영역>/run.mjs      # 한 영역 전체
```

| 경로 | 내용 |
|---|---|
| `lib/harness.mjs` | 공용 하네스 — 감시 꺼진 개발 서버, 브라우저, 편집기 열기, 멈춤 감지(`alive`) |
| `vite.e2e.config.mjs` | 파일 감시·HMR 을 끈 Vite 설정 |
| `<영역>/*.test.mjs` | 시험 |
| `<영역>/run.mjs` | 그 영역 시험을 차례로 돌리고 시험별 PASS/FAIL 을 찍는다. 하나라도 실패하면 종료 코드 1 |
| `run-all.mjs` | 모든 영역을 차례로 돌린다(약 2시간). 영역별 출력은 `screenshots/_logs/` |
| `REPORT.md` | 2026-12-02 밤샘 점검 결과 — 고친 결함, 못 고친 것, 판단이 필요한 것 |
| `PLAN-2026-12-06.md` · `REPORT-2026-12-06.md` | 0.7.1 기능별 정밀 점검 계획과 결과(도형·그림 자리) |
| `file/desk-real*.mjs` | 실제 Tauri 창에 CDP 로 붙어 도는 시험(시험용 빌드 필요 — 파일 머리 주석) |
| `screenshots/<영역>/` | 캡처 (git 이 무시한다) |

## 영역과 포트

| 영역 | 폴더 | 포트 |
|---|---|---|
| 그림(넣기·옮기기·속성) | `picture/` | 7721 |
| 글 편집·서식 | `text/` | 7722 |
| 표 | `table/` | 7723 |
| 파일 열기·저장·문서 탭 | `file/` | 7724 |
| 에이전트 도구·검토 | `agent/` | 7725 |
| 명령 전수·도형·쪽 구성 | `layout/` | 7726 |
| 편집 오류 경계·교차 결함 | `guard/` | 7727 |
| 환경 조건 행렬(화면 배율·확대·스크롤·사이드바·테마 × 개체 자리, 픽셀 판정) | `env/` | 7728 |
| 도형 전수(11종·다각형·연결선·순서·뒤집기·글상자·경계) | `shapes2/` | 7729 |

포트는 `E2E_PORT` 환경 변수로 바꿀 수 있게 한다. 자기 포트 밖의 서버·브라우저는 건드리지 않는다.

## 시험 작성 규칙

1. **사용자가 하는 그대로 몬다.** `page.mouse`·`page.keyboard`·메뉴/리본 단추 누르기·파일 고르기·끌어다 놓기·붙여 넣기.
   엔진 API 를 바로 부르는 것은 준비(문서 상태 만들기)와 확인(결과 읽기)에만 쓴다. 한글 조합은 CDP
   `Input.imeSetComposition` / `Input.insertText` 로 일으킨다.
2. **동작 하나마다 확인 셋.** (a) `ed.alive('무엇을 한 뒤')` — 화면이 멈추지 않았다, (b) `ed.takeConsoleErrors()` 가 비었다,
   (c) 엔진 상태(문서 구조·개체 속성·선택)가 기대와 같다. 필요하면 캡처해 픽셀로도 본다(`pixelmatch`·`pngjs` 가 있다).
3. **되돌리기·다시 하기, 저장 → 다시 열기**를 주요 동작마다 붙인다.
4. 시험은 서로 독립 — 시험마다 `openEditor` 로 새 화면을 연다. 브라우저·서버는 `finally` 에서 반드시 닫는다.
5. 기대값은 한컴 한글의 동작이 기준이다. 시험을 통과시키려고 기대를 낮추지 않는다.

## 소스를 고칠 때

- TypeScript(`rhwp-studio/src`)를 고치면 개발 서버를 다시 띄워야 실린다(감시가 꺼져 있다 — `startStudio` 는 매번 새로 띄운다).
- Rust 엔진(`src/`, `crates/`)을 고치면 저장소 루트에서
  `cargo check --lib --target wasm32-unknown-unknown` 뒤
  `powershell -NoProfile -File scripts\wasm-pack-locked.ps1 --target web --out-dir pkg --profile release-test --no-opt` 로
  `pkg/` 를 다시 만든다. `release-test` 프로필은 LTO 가 없고 codegen 을 16갈래로 나눠 몇 분이면 끝난다 — 시험할 때는 이것을 쓴다.
  배포와 같은 정식 빌드(`--profile` 없이, LTO·codegen-units=1)는 한 스레드로 수십 분이 걸리니 마지막 확인 때만 돌린다.
- 에이전트(hub)까지 필요한 시험은 `doogle-agent/eval/lib/session.mjs` 의 `openSession` 에 `startStudio` 가 준 주소를 넘긴다.
  실제 모델 provider 는 부르지 않는다 — 대본(scripted) provider 만 쓴다(`doogle-agent/eval/probes/` 참고).
