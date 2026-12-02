# 파일 열기·저장·문서 탭·복구 — 찾은 결함

최종 실행(2026-12-02 02:49, 새 pkg): `node rhwp-studio/e2e/file/run.mjs` → **PASS 40 / FAIL 0** (시험 파일 12개).

실행: `node rhwp-studio/e2e/file/run.mjs` (포트 7724, `E2E_ONLY="이름 일부"`·파일 이름 낱말로 골라 돌림).
데스크탑 열기·저장은 `lib.mjs` 의 `createDesk`/`openDeskEditor` — Tauri `__TAURI_INTERNALS__.invoke` 다리를 Node 가
진짜 임시 파일로 처리한다(Rust 쪽 doogle-desk 코드는 돌지 않는다). 열기·저장 시간은 `screenshots/file/timings.json`,
왕복 비교는 `screenshots/file/roundtrip.json`.

## 고친 것

### F1. 저장 도중 다른 탭으로 바꾸면 저장 결과가 바꾼 탭의 문서에 붙는다 (데이터 손실)
- 증상: a.hwp 에서 Ctrl+S → 디스크에 쓰는 사이 b.hwp 탭을 누르면, **b 탭 이름이 a.hwp 로 바뀌고 저장 자리도 a.hwp,
  "저장됨"** 표시. a 는 "저장 안 됨"으로 남는다. b 의 편집은 저장 안 됐는데 깨끗해 보이고, b 에서 Ctrl+S 를 누르면 b 내용이 **a.hwp 를 덮는다**.
- 재현: a.hwp·b.hwp 열고 둘 다 편집 → a 에서 Ctrl+S → 쓰는 동안(큰 문서·느린 디스크) b 탭 누르기.
- 근본 원인: 명령 services 의 `wasm`·`documentState` 는 doc-hub 대리 객체(부를 때마다 "지금 문서"). `saveCurrentDocument`/
  `saveAsFormat` 이 `await` 뒤 `completeHandleSave` 에서 파일 이름·손잡이·markClean 을 그때의 지금 문서(바꾼 탭)에 적는다.
  세대 검사(`documentGeneration`)도 문서마다 0 부터 세는 값이라 우연히 같아 통과한다.
- 수정: `DocHub.pinServices()` (src/doogle/workspace/doc-hub.ts:294) — 시작할 때의 문서에 묶은 services.
  `saveAsFormat`·`saveCurrentDocument` 첫 줄에서 묶음 (src/command/commands/file.ts:335, :417).
  창/탭 닫기의 "저장" 기다림 `saveAndWait` 도 시작한 문서의 상태를 본다 (src/doogle/shell/close-guard.ts:53).
- 시험: `save.test.mjs › 저장(느린 디스크) 도중 다른 탭으로 바꿔도 저장 결과는 저장한 문서에만 간다`
  (수정을 빼고 돌리면 `'a.hwp' !== 'b.hwp'` 로 실패 확인).
- 상태: 고침.

### F2. HWP 를 HWPX 로(또는 반대로) 저장한 뒤 Ctrl+S 가 실패한다
- 증상: ktx.hwp → "HWPX 형식으로 저장" → ktx.hwpx → 편집 → Ctrl+S → "저장 실패: .hwp 확장자를 가진 파일을 선택해야 합니다",
  계속 "저장 안 됨". 형식을 바꾼 문서는 다시 저장할 수 없었다. (제목의 형식 표시도 HWP 로 남았다.)
- 근본 원인: `resolveSaveTarget` 이 저장 형식을 원본 형식(sourceFormat)으로만 정한다 → 자리(.hwpx)와 형식(hwp) 불일치로
  `assertValidSaveHandle` 이 던진다. HML·PDF 원본에는 "바꿔 저장한 자리" 표시가 있는데 HWP↔HWPX 에는 없었다.
- 수정: `markConvertedHwpSaveHandle` (src/command/save-target.ts:36, 판정 :90), `completeHandleSave` 에서 표시
  (file.ts:248), 「다른 이름으로 저장」 기본 형식도 같은 규칙 (file.ts:139). 제목 형식 표시는 이름의 확장자 우선
  (src/doogle/shell/doc-state.ts:52).
- 시험: `save.test.mjs › HWP → HWPX 로 바꿔 저장: …` (수정 전: Ctrl+S 시간 초과·실패 알림).
- 상태: 고침.

### F3. 문서 탭을 누른 뒤 바로 친 글자·Ctrl+S 가 문서에 가지 않는다
- 증상: 탭을 눌러 문서를 바꾼 직후 타자·Ctrl+S 가 무반응(초점이 `DIV.dg-doctab` 에 있다).
- 근본 원인: 탭 mousedown 처리기가 편집기에 초점을 준 뒤 mousedown 기본 동작이 초점을 탭 요소(tabIndex)로 옮긴다.
- 수정: 탭 click(누르기 끝)에서 초점 문서 편집기로 되돌림 (src/doogle/workspace/workspace.ts:440).
- 시험: `save.test.mjs › 저장(느린 디스크) …`(탭 누른 뒤 Ctrl+S — 수정 전 `초점: DIV.dg-doctab` 으로 실패),
  `tabs.test.mjs › 탭 전환 직후 바로 타자 …`
- 상태: 고침.

### F4. 문서를 여는 도중에 또 열면 그 파일이 열리지 않는다
- 증상: 탐색기에서 파일 여럿을 잇달아 열거나(요청이 하나씩 온다), 큰 문서를 여는 동안 열기를 또 하면
  "문서를 열지 못했습니다: 다른 문서를 여는 중입니다" — 그 파일은 버려진다. 같은 파일 요청이 여는 도중 두 번 오면 오류.
- 근본 원인: `DocHub.openInNewSession` 이 열기 중이면 던졌다. 같은 파일 검사도 열기 차례 전에 해서 겹치면 못 막는다.
- 수정: 열기를 줄 세운다 — `openInNewSession`/`openNow` (doc-hub.ts:437, :446), 같은 파일 검사(`reuse`)는 차례가 왔을 때
  (src/main.ts:2008 loadBytes).
- 시험: `misc.test.mjs › 여는 도중에 또 열기 …`, `misc.test.mjs › 같은 파일 열기 요청이 여는 도중에 두 번 오면 탭은 하나`
  (수정 전: 콘솔 `다른 문서를 여는 중입니다` 로 실패).
- 상태: 고침.

### F5. 문서 파일 여럿을 함께 끌어다 놓으면 첫 파일만 열린다
- 증상: 두 문서를 한꺼번에 놓으면 하나만 열리고 나머지는 말없이 버려진다.
- 근본 원인: 드롭 처리기가 `dataTransfer.files[0]` 만 본다.
- 수정: 문서 탭이면 놓은 문서 파일 모두를 차례로 연다 (src/main.ts:1290, `[doogle]`).
- 시험: `open-bad.test.mjs › 파일을 끌어다 놓아 열기 …` (수정 전: 3개 탭에서 멈춤).
- 상태: 고침.

### F6. Ctrl+S 직후 탭을 닫으면 "저장 실패: DOCUMENT_CHANGED_DURING_SAVE" 가 뜬다 / 쓰는 중인 문서를 닫는다
- 증상: Ctrl+S → 쓰는 동안 Ctrl+W → 확인 창 "저장" → 앞 저장이 끝나 깨끗해지자 닫기가 진행돼 문서를 풀고, 뒤 저장이
  끝나며 실패 알림(파일은 써졌는데 실패라고 알린다).
- 근본 원인: 닫기는 진행 중인 저장을 모른다. `saveAndWait` 가 앞 저장의 끝(깨끗해짐)을 제 저장의 끝으로 오인한다.
- 수정: 문서별 진행 중 저장 표시 `beginSave`/`isSaving`/`whenSaved` (doc-hub.ts:266~), 저장 함수의 시작·끝에서 표시
  (file.ts), 탭 닫기·창 닫기가 진행 중인 저장을 기다린 뒤 묻는다 (workspace.ts:354, :660), `saveAndWait` 는 저장 중이면
  깨끗하다고 보지 않는다 (close-guard.ts:53).
- 시험: `edge.test.mjs › 저장 직후 바로 탭 닫기 …` (수정 전: 콘솔 `[file:save] 저장 실패: DOCUMENT_CHANGED_DURING_SAVE`).
- 상태: 고침.

### F7. 「다른 이름으로 저장」 자리로 다른 탭에 열린 파일을 고르면 그 파일을 덮는다
- 증상: a.hwp·b.hwp 를 연 채 b 를 a.hwp 로 다른 이름 저장 → a.hwp 가 b 내용으로 덮이고 두 탭이 한 파일을 가리킨다.
  이후 a 탭을 저장하면 b 의 저장을 지운다.
- 근본 원인: 저장 자리 확인이 원본 자리만 막고 다른 탭의 자리는 보지 않는다.
- 수정: 데스크탑 저장 대화상자 손잡이에서 다른 탭이 연 경로면 거절하고 이유를 알린다 (src/doogle/shell/native-file.ts:109).
- 시험: `save.test.mjs › 다른 이름으로 저장할 자리로 다른 탭에 열린 파일을 고르면 거절 …` (수정 전: 파일이 덮여 실패).
- 상태: 고침.

### F8. 데스크탑에서 Ctrl+O·시작 화면 "열기…" 가 아무 일도 하지 않는다 (무반응)
- 증상: 두글 데스크탑에서 Ctrl+O 를 누르거나 시작 화면의 "열기…" 단추를 눌러도 열기 대화상자가 뜨지 않는다(콘솔 오류도 없음).
  (리본 백스테이지의 "열기" 는 다른 길이라 됐다.)
- 근본 원인: 플러그인 host 의 automation 감싸개가 `execute(id, params)` 로 options 를 버린다 → 두글이 넘긴 `allowDialog` 가
  빠져 대화상자 커맨드(`ext:doogle.open-native`)가 `needs-dialog` 로 말없이 거절된다.
- 수정: options 를 넘긴다 (src/plugin/host.ts:271, `[doogle]`).
- 시험: `edge.test.mjs › 단축키: Ctrl+O … · 문서 없을 때 Ctrl+O` (수정 전: 열기 대화상자 0회).
- 상태: 고침.

### F9. 암호 입력을 취소하면 콘솔에 "문서를 열지 못했습니다" 오류가 남는다
- 증상: 데스크탑 열기 → 암호 대화상자 → 취소 → `[doogle] 문서를 열지 못했습니다 DocumentOpenCancelledError` (console.error).
  사용자가 고른 취소를 실패로 기록한다(알림은 뜨지 않음).
- 근본 원인: `replaceDocument` 가 모든 오류를 실패로 기록한다.
- 수정: 취소(`DocumentOpenCancelledError`·`PDF_IMPORT_CANCELLED`)는 실패로 다루지 않는다 (src/doogle/shell/close-guard.ts replaceDocument).
- 시험: `password.test.mjs › 암호 문서: 취소 → 탭 없음 / …` (새 pkg 에서 수정 전 콘솔 오류로 실패).
- 상태: 고침.

## 못 고친 것 / 설계 판단 (고치지 않음)
- 엔진(형식 변환): `formatting_table.hml` 을 HWPX 로 저장하면 구역 정의 개체(`secd`)가 0 → 1 로 생긴다(HML 에는 없던 조판 부호를
  HWPX 저장이 채움). 글·문단·표·그림 수는 같다. 무해한 정규화로 보이나 엔진 범위라 고치지 않음.
- 최근 문서: 데스크탑 손잡이는 IndexedDB 에 넣을 수 없어 이름만 기록되고(`recent-store`), 경로는 파일 이름→경로 맵
  (`doc-state.ts rememberPath`)이다. **다른 폴더의 같은 이름 문서**는 한 줄로 합쳐지고 카드는 마지막으로 연 쪽을 연다. 경로 기준 키가 필요(설계).
- 복구 후보가 여럿일 때 하나를 복구하면 나머지는 다음 실행 때 다시 제안된다(잃지는 않음 — `recovery.test.mjs` 로 확인). 한컴처럼 이어서 보일지 설계 판단.
- HML 열기 경고 알림(지속 표시)이 그 탭을 닫은 뒤에도 남는다(사용자가 "확인"을 눌러야 사라짐). 사소.
- 창/탭 닫기에서 "저장" → OS 저장 대화상자 취소 시, 다음 사용자 입력(또는 2분)까지 닫기 결정을 기다린다(멈춤 아님).
- 배경 저장(F1 상황)의 경로 알림 `doogle:doc-path` 는 초점 문서 이름과 다르면 "대기 경로"로 남는다 — 그 뒤 같은 이름의 다른 문서를 열면 그 문서에 잘못 붙을 수 있다(저장 자체는 손잡이로 하므로 맞는 파일에 쓴다). 사소.

## 다른 영역
- (없음 — 이 영역 시험 중 그림·표·글 편집 결함은 보지 못했다)

## 새 pkg(12-02 01:33, release-test) 재확인
- 견본 19개 열기: 모두 쪽 수 > 0, 내용 있는 문서의 첫 쪽 빈 화면 없음, 콘솔 오류 없음.
  열기 시간: issue1949 9.2s(느림 표시 — 115쪽 거대 셀·중첩 표, 엔진 조판 비용), aift.hwpx 4.2s, kps-ai 2.8s, KTX 2.2s, 나머지 0.4~1.7s.
- 왕복: 같은 형식 18개 + 형식 바꿔 19개 모두 쪽·문단·글·개체 수 같음. 예외는 HML→HWPX 의 `secd` 0→1 (위 엔진 메모).
  비교하는 것은 쪽·구역·문단 수, 본문 글자(해시), 개체 종류별 수다 — 글자 모양·문단 모양·개체 속성의 세부 차이는 보지 않는다.
- 암호 문서(한글 2024 산출물): 취소·틀린 암호(다시 묻기)·맞는 암호·한글 암호+그림·편집 후 암호 저장 왕복·암호 문서 자동 저장 임시본이
  암호로 잠기고 복구 때 암호를 묻는 것 — 모두 통과.
- 열기·닫기 8회 되풀이(kps-ai): DOM 노드·캔버스·JS 힙(44MB)·WASM 메모리(20MB) 일정 — 누수 없음.

## 관찰했으나 재현하지 못한 것
- 02:15 전체 실행 중 `roundtrip.test.mjs` 에서 한 번: `para-head-num-2.hwp` 를 저장 → 닫기 → 다시 연 직후 `화면 멈춤(5000ms 무응답)`.
  같은 시험 단독 재실행(19문서 왕복) 통과, 그 문서만 열기·저장·닫기·다시 열기 12회 반복 — 응답 2~237ms 로 멈춤 없음.
  기계 CPU 100%(에이전트 5개가 브라우저·rustc 를 함께 돌림) 중이라 경합으로 인한 일시 정지인지 진짜 결함인지 가리지 못했다.

## 확인하지 못한 것
- 실제 Tauri 창: Rust 쪽 `doogle-desk/src/files.rs`(임시 파일 + 이름 바꾸기, 잠금 오류 문구)·네이티브 대화상자·창 닫기 이벤트는 흉내로만 시험했다.
- 내보내기(HTML·Word) 의 `<a download>` 와 인쇄/PDF 의 `window.print()` 가 WebView2 에서 실제로 파일·대화상자를 내는지(헤드리스는 막지 않고 지나간다).
- 브라우저(비데스크탑) 모드의 저장(File System Access 대화상자)은 시험하지 않았다(사용자는 데스크탑).

## 열기·저장 시간 (CPU 100% 경합 중 측정, 옛 pkg)
- 열기: issue1949_giant_cell_nested_tables_perf.hwp 9.4~12.7s(115쪽, 느림 표시), aift.hwpx 4.1~5.0s(74쪽), kps-ai.hwp 2.8~3.9s(77쪽), 나머지 0.4~2.7s.
- 저장(그대로): aift.hwpx 2.35s, 나머지 0.05~0.5s. 40MB 쓰레기 파일 실패 알림까지 18~20s(대부분 Node↔페이지 다리 전송 — 실제 Tauri 와 다름).
- 견본 19개 같은 형식 왕복·형식 바꿔 왕복: 쪽·문단·글·개체 수 모두 같음(옛 pkg 기준; 새 pkg 결과는 아래 갱신).
