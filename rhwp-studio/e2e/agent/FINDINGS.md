# 에이전트 영역 E2E — 찾은 결함

영역: 에이전트 도구 · 검토(스테이징) · 되돌리기(문서 갈래·undo) · 첨부 · 여러 문서 탭 · 연결.
시험: `node rhwp-studio/e2e/agent/run.mjs` (포트 7725, 대본 provider — 실제 모델은 부르지 않는다). `run.mjs probes` 는 기준선 탐침.

## 먼저 알아 둘 사실

- **검토 단계는 지금 앱에 없다.** `src/doogle/index.ts` 가 hub 도구 호출을 모두 `mode: 'full'` 로 넘기고 사이드바도
  `mode = 'full'` 고정. `review/overlay.ts`(덮개·알약)·`review/list.ts` 는 어디서도 붙이지 않는다. 그래서 "검토 대기 →
  하나씩 적용/거절" 은 화면으로 일으킬 수 없다. 스테이징 기구(`agent/pending.ts`)는 실행기 API(`mode:'agent'`)로만 살아 있어
  그 길로 시험했다(`staging.test.mjs`). 되돌리기는 문서 갈래(`agent/checkpoints.ts`, 사이드바 "이 상태로"·갈래 판)가 맡는다.
- 옛 pkg(11-14)에서는 set_columns · 표 안의 표/머리말 표 `*ByPath` · importSnapshot 이 ENGINE_UNSUPPORTED 였다.
  12-02 01:33 새 pkg 에서 모두 통과(`tools`·`checkpoints`).

## 결함 (고침)

### D1. 머리말이 있는 문서에서 쪽 범위 읽기 `get_structure {pages}` 가 ENGINE_ERROR
- 증상: biz_plan.hwp `pages:[2,3]` → `getParagraphLength failed: 문단 인덱스 4294967295 범위 초과`, `[1,1]` → `문단 인덱스 93`.
  전체 읽기의 `-- page N --` 와 쓰기 결과 `after.reflow` 도 같은 값을 써서 틀렸다.
- 재현: biz_plan.hwp 열고 hub 로 `get_structure {pages:[2,3]}`.
- 원인: `collectPageStarts` 가 `getPageTextLayout` 첫 run 을 쪽의 첫 본문 문단으로 썼는데, 머리말·꼬리말 run 이 먼저 온다
  (머리말 글 run 은 paraIdx=u32::MAX, 머리말 안 표 칸 run 은 parentParaIdx=머리말 안 문단 번호).
- 수정: `src/doogle/agent/structure.ts:173-` 머리말·꼬리말 띠(getPageInfo) 안 run 과 본문 문단 수를 넘는 번호를 건너뛴다.
  `executor.ts:1174` range.fromPara 음수·끝 넘김을 INVALID_ARGS 로.
- 시험: `tools.test.mjs` biz_plan pages [2,3]/[1,1]/[5,5], table-001 range -2/40. 상태: 고침.

### D2. 응답 도중 고치던 문서 탭을 닫으면 남은 쓰기가 **다른 열린 문서**에 들어간다 (데이터 손상)
- 증상: table-001 을 고치던 턴 도중 그 탭을 닫으면, 이어지는 insert_text 가 biz_plan(남은 탭)에 들어갔다.
- 재현: 탭 둘(table-001, biz_plan) → table-001 에서 요청 → 첫 쓰기 뒤 table-001 탭 닫기 → 대본이 다음 쓰기.
- 원인: `runtime-wiring.ts` onClose 가 대화→문서 묶음을 지워, 다음 호출이 "묶이지 않은 대화"로 보여 초점 문서에 다시 묶였다
  (executeTool 의 NO_DOCUMENT 분기는 닿지 않는 코드였다).
- 수정: `src/doogle/ui/runtime-wiring.ts:164` 묶음을 지우지 않는다(닫힌 세션 id → NO_DOCUMENT). 다음 요청은 bindThread 가 다시 묶는다.
- 시험: `tabs.test.mjs` closeMidTurn(+ switchMidTurn). 상태: 고침.

### D3. 에이전트 편집을 많이 한 뒤 Ctrl+Z 가 `edit:undo StudioCommandError` 로 실패, "처음 상태" 지점 축출
- 증상: 지점 4개 + 쓰기 ~110번 뒤 Ctrl+Z 를 이어 누르면 27번 `[CommandDispatcher] 커맨드 실행 실패: edit:undo`. 갈래 "처음 상태" 는 스냅샷이 축출됨.
- 원인: 엔진 스냅샷 저장소는 상한 100 하나를 실행 취소(예산 98)와 두글(지점 ≤24·undo 지점 5·쓰기 중 2)이 나눠 쓴다.
  합이 100 을 넘으면 코어가 가장 오래된 스냅샷을 말없이 버린다(#2328 회귀).
- 수정: `src/core/wasm-bridge.ts:3646` `snapshotReserve`, `src/engine/history.ts:40-42` 예산에서 그 몫을 뺀다([doogle]),
  `src/doogle/agent/checkpoints.ts:67` `AGENT_SNAPSHOT_RESERVE=35`, `src/doogle/ui/runtime-wiring.ts:114-115` 문서별 실행기를 만들 때 설정.
  대가: 스냅샷형 실행 취소 깊이 98 → 63.
- 시험: `snapshots.test.mjs` (고치기 전 둘 다 실패, 뒤 통과). 상태: 고침.

### D4. 지점 되돌리기가 transaction 안에서 던져, 엔진 없음이 "바이트 깨짐"으로 잘못 판정 → 저장된 지점이 영구히 사라짐
- 증상: 새로고침 뒤(옛 pkg, importSnapshot 없음) "이 상태로" → "저장된 지점을 되살리지 못했습니다(Studio 편집 명령을 완료하지 못했습니다.)"
  그리고 그 지점이 `lost`, 저장 바이트 삭제.
- 원인: `restoreInto` 가 transaction 안에서 던지면 studio 가 `StudioCommandError` 로 감싸 ENGINE_UNSUPPORTED 판별이 빗나갔다.
  안에서 던지면 명령 실패 복구도 탄다(확인이 어긋나면 편집이 잠긴다 — executor 주석의 그 위험). 같은 꼴: `pending.ts` 거절·되돌림, `executor.ts` undoDirect.
- 수정: `checkpoints.ts:506-` 안에서 잡아 `tx.noChange()` 후 밖에서 처리, import 실패만 "깨짐", 그 밖은 CHECKOUT_FAILED.
  `pending.ts:382` `restoreIn`, `executor.ts` undoDirect 같은 방식.
- 시험: `checkpoints.test.mjs` afterReload, 단위 `__tests__/checkpoints.test.mjs` 새 3개. 상태: 고침.

### D5. 저장된 바이트로 되돌아가는 지점(오래됐거나 새로고침 뒤)을 누르면 무반응·실패는 콘솔에만
- 원인: `sidebar.ts` checkoutTo 가 `checkout()` 의 `{pending}` 을 버렸다(알림 없음, 오류는 console.warn). 읽는 동안 새 요청을 보내면
  응답 도중 문서가 통째로 바뀔 수 있었다.
- 수정: `src/doogle/ui/sidebar.ts:2752-` pending 을 기다려 성공/오류 알림, `checkingOut` 동안 보내기·갈래 판 막기(:502, :862, :2001).
- 시험: `checkpoints.test.mjs` trimmedCheckpoint(지점 27개 → 오래된 지점 → 알림), afterReload. 상태: 고침(새 pkg 에서 통과).

### D6. 편집 모드가 transaction 을 거절하면(머리말 편집 등) 지점 스냅샷을 버리고 잃은 것으로 적었다
- 원인: `restoreInto` 가 실패 종류를 가리지 않고 `target.snapshot = null` — 저장 키 없는 새 문서면 그 지점은 영구히 lost.
- 수정: `checkpoints.ts:514` restoreFailed — 복원 자체가 실패했을 때만 스냅샷을 버린다. 거절은 CHECKOUT_FAILED.
- 시험: 단위 `checkpoint: a refused transaction (edit mode) keeps the node usable`. E2E 로 머리말 편집 모드는 몰아 보지 못했다. 상태: 고침.

### D7. `get_page_geometry` 의 표 칸 안 그림 주소가 본문 주소처럼 나와 edit_object 가 헛돈다
- 증상: hwp-img-001.hwp 칸 안 그림이 `{paraIdx:0, controlIdx:0}` 로 보고됨 → edit_object "not a picture — take the address from get_page_geometry"
  (모델이 같은 주소로 되풀이). 본문 그 자리에 다른 그림이 있으면 엉뚱한 그림을 고칠 수 있다.
- 원인: `getPageGeometry` objects 가 엔진의 parentParaIdx·outerTableControlIdx·cellIdx·cellPath 를 버렸다.
- 수정: `executor.ts:1597-1603` cell·cellPath 를 싣고 paraIdx 는 칸 문단. (칸 안 edit_object 는 엔진이 지원하지 않아 ENGINE_UNSUPPORTED — 기능 공백)
- 시험: `tools.test.mjs` hwp-img get_page_geometry expect, edit_object(cell) → ENGINE_UNSUPPORTED. 상태: 고침.

### P1. 긴 문서에서 에이전트 쓰기 한 번이 화면을 ~2초 붙잡음 (성능)
- 77쪽(kps-ai)에서 쓰기마다 쪽 시작을 전·후 두 번 모은다(getPageTextLayout 77번 ≈ 1.1초씩).
- 수정: `executor.ts:442` 직전 쓰기의 after 쪽 시작을 다음 쓰기 기준으로 다시 쓴다(revision·문서·쪽 수 같을 때만, 쓰기 보고 전용).
  1.9–2.0s → 1.2–1.7s(경합 중 측정). 시험: `perf.test.mjs`. 상태: 줄임(여전히 쪽 수에 비례).

## 결함이 나오지 않은 흐름 (시험으로 굳힘)

- 스테이징 모두/중간부터/섞어 거절 뒤 구조·HWP 바이트가 편집 전과 같음, 대기 중 직접 타자·Ctrl+Z 뒤 거절, 다른 대화 DOCUMENT_WRITER_BUSY (`staging`)
- 멈추기 단추(8초 안, 멈춘 뒤 쓰기 없음, 부분 편집도 지점), 응답 도중 새 대화, hub 가 사라짐(응답 중 표시 풀림·편집 가능) (`connection`)
- 한글 조합 중 에이전트 쓰기, 사용자 타자 사이사이 에이전트 쓰기, 턴 사이 직접 고침 → "직접 고침" 지점, 사용자 편집 뒤 에이전트 undo → UNDO_BLOCKED (`concurrent`)
- 첨부 그림 → read_attachment → insert_image, docx/xlsx 글 → 문단·표, 처음 상태로 되돌리기 (`attach`), 질문 카드 (`ask`)
- 카드 자리표시자 채우기·민감 값 가림·render_page 막힘·없는 카드/항목 거절 (`cards`)
- hub 검증 한도: insert_text 10,000자, insert_paragraphs 100개, replace_all maxMatches 100 — 큰 인자로 화면이 멈추지 않음(수동 확인)

## 다른 영역 / 기준선

- `probes/desk-files.mjs` 실패 "확인 대화상자가 뜨지 않았습니다": 문서 탭 도입 뒤 열기는 새 탭이라 "저장 안 한 문서에서 열기 전 확인" 이 없고,
  4단계는 없어진 검토 대기를 쓴다 — 탐침이 지금 설계와 어긋남(파일 영역). 고치지 않음, `run.mjs probes` 에서 뺐다.
- `probes/attachments.mjs` 새로고침 뒤 복원 단계: 지금 설계는 시작 화면에서 지난 대화를 고르는 것 — 탐침을 대화 기록 메뉴로 열게 고침. 통과.
- `doogle-agent` `npm test` 의 `hub-models.test.mjs` "기동 시 갱신" 1건: 단독 실행은 통과, 전체 실행에서 간헐 실패(3초 대기 시간 초과 — CPU 100% 경합 때). 02:3x 재실행에서는 155/155 통과. 제품 결함 아님으로 봄.

## 설계 판단이 필요한 것 (고치지 않음)

- 첨부 그림을 문서에 넣는 길: `insert_image` 는 imagePath/imageBase64 만 받는다. 첨부는 디스크에 없고 그림은 read_attachment 결과로만 오므로
  모델이 수백 KB base64 를 그대로 다시 내야 한다(대본으로는 동작 — `attach.test.mjs`). 실제 모델에는 사실상 불가 → 첨부 id 로 넣는 인자가 필요.
- 웹(경로 없음)의 문서 갈래 키가 파일 이름(`name:<stem>`)이라, 이름이 같은 다른 파일이 갈래를 공유한다(다른 파일의 지점으로 "이 상태로" 가능).
  같은 이름을 두 탭에 열면 두 나무가 같은 키에 cp 번호가 겹쳐 저장 바이트를 덮어쓸 수 있다.
- 외부 MCP 도구 호출 알림이 대화 영역에 쌓이면 시작 화면(이 문서의 최근 대화)이 가려진다.
- replace_all 이 하나도 못 찾아도 ok + revision 올림 → 빈 실행 취소 단계·문서 dirty·턴 지점이 생길 수 있다.
- 칸 안 그림 edit_object 미지원(엔진).
