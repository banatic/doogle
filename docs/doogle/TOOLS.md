# 두글 에이전트 tool 설계 — rhwp-x에서 가져온 것

출처: https://github.com/banatic/rhwp-x (MIT; © banatic, Hataewook/Rauhwpx, Edward Kim/rhwp)
- 스키마: `rhwp/rhwp-agent/tools.mjs` (2,127줄, zod)
- 공통 규칙: `rhwp/rhwp-agent/tool-rules.mjs` (`RHWP_TOOL_RULES`)
- 실행기: `rhwp/rhwp-studio/src/agent/tool-executor.ts` (8,110줄)
- 검토/스테이징: `rhwp/rhwp-studio/src/agent/pending-edits.ts`(4,284), `pending-overlay.ts`, `revision.ts`, `edit-journal.ts`, `turn-checkpoints.ts`
- MCP 노출: `rhwp/rhwp-agent/mcp-stdio.mjs`
- Provider: `agents/claude.mjs`(Agent SDK `query`), `agents/codex-app-server.mjs`
- 스킬: `rhwp-agent/skills/` (proofread-korean, humanize-korean, rewrite-tone, summarize-document, draft-document …)

MIT이므로 저작권 표시(LICENSE 3줄)만 유지하면 코드 그대로 가져와도 됨.

---

## 1. 설계 원칙 (가장 가치 있는 부분)

| 원칙 | 내용 | 두글 적용 |
|---|---|---|
| **공통 규칙 1회 기술** | 주소·리비전·배치·앵커·스테이징 규칙을 `RHWP_TOOL_RULES` 한 곳에 쓰고, 각 tool 설명엔 `"Write (rhwp tool rules)."` 포인터만 | 그대로 채택. MCP `instructions` + provider 시스템 프롬프트에 둘 다 실음 → 토큰 절약 |
| **리비전 낙관적 잠금** | 모든 read가 `revision` 반환, 모든 write는 `expectedRevision` 필수. 불일치 시 `REVISION_MISMATCH` + 현재 revision + 복구 안내. 서로 다른 문단 편집은 자동 rebase(`rebasedParaShift`) | 채택 (PLAN의 블록 hash 방식 대체 — 더 단순) |
| **좌표 + 텍스트 앵커 이중 지정** | `sectionIdx/paraIdx/charOffset` 또는 `find:"정확한 텍스트"` (+`occurrence`, `position: before/after/replace`). 실행 시점에 해석, 공백 차이 허용, 0개/다수 매치는 후보 5개와 함께 실패. 여러 문단 범위는 `anchor{text, occurrence, within{sectionIdx, paraRange, cell}}` | 채택 |
| **배치** | `apply_edits` 최대 32개 원자적(하나 실패 시 전체 롤백, 실패 항목 전부 보고), `read_batch` 최대 16개(항목별 독립) | 채택 |
| **다문단 서식** | `paras: [48, [51,53]]` — 인덱스 또는 구간 | 채택 |
| **write 결과 피드백** | `after {paragraphs(바뀐 텍스트), pageCountBefore, pageCount, pages, warnings}`; `render:"crop"`이면 바뀐 영역 PNG | 채택 — 모델이 결과를 눈으로 확인 |
| **스테이징 검토** | "에이전트 모드": 모든 write가 즉시 라이브 프리뷰로 적용(읽기/렌더도 반영된 상태), 턴 종료 시 사용자 검토로 보류, 조용히 롤백 안 함. "전체 모드": 바로 적용, write 1회 = undo 1단계 | 채택 (PLAN §4의 "스냅샷 임시 적용" 방식보다 낫다 — 모델이 자기 편집 결과를 이어서 읽을 수 있음) |
| **표 셀 주소** | `cell {paraIdx, controlIdx, cellIdx}` (cellIdx = 병합 셀 1개로 센 행 우선 인덱스), 중첩은 `cellPath [{controlIndex, cellIndex, cellParaIndex}]` | 채택 |
| **오프셋 정의** | `charOffset`은 텍스트 문자만 셈, 인라인 객체(수식/그림/표)는 오프셋 없음 | 채택 → PLAN Phase 0 "charOffset 단위" 검증 항목 해결 |
| **단위** | mm, pt, `#RRGGBB` | 채택 |
| **escape hatch** | `get_engine_edit_capabilities` → `apply_engine_edits {method, args}` 로 WASM 엔진 메서드 직접 호출(최대 32, 원자적) | 채택 (semantic tool로 안 되는 편집 대비) |
| **스키마 크기 절약** | 반복 스키마는 느슨하게(record) 두고 검증은 executor에서, 에러 메시지로 올바른 형태 안내 | 채택 |

## 2. 가져올 tool 목록 (v1)

### 읽기
| tool | 핵심 인자 | 비고 |
|---|---|---|
| `get_structure` | `pages[first,last]`, `range{sectionIdx,fromPara,toPara}`, `text: preview\|full`, `sinceRevision`, `format: text\|json` | **진입점.** 주소 + 텍스트 + 쪽 나눔 + 제목/굵게 태그, 표는 앵커 문단 뒤 cellIdx 그리드. `sinceRevision`이면 바뀐 문단만 |
| `get_outline` | – | 개요 |
| `get_text_range` | `sectionIdx, paraIdx, charOffset?, count?, cell?, cellPath?` | |
| `get_selection` | – | 사용자 커서/선택 (셀 주소 포함) |
| `find_text` | `query, caseSensitive?, maxResults?` | 결과를 그대로 write 인자로 사용 가능 |
| `get_document_info` | `fontQuery?` | documentId, digest, dirty, 쪽/구역 수, 사용 가능 폰트 |
| `get_fields` | – | 누름틀 목록 |
| `get_para_format` / `get_char_format` | 주소 | 서식 상속 규칙: 삽입 텍스트는 **삽입 지점 앞 글자** 서식 상속 |
| `get_table_properties` / `get_table_layout` | `paraIdx, controlIdx, cellIdx?` | layout은 페이지 넘침(`overflowsBody`) 감지 + 해결법 안내 |
| `list_styles` / `list_numberings` / `list_footnotes` / `list_bookmarks` | – | |
| `render_page` | `pageIndex, format: png\|svg, scale, regionMm` | 모델이 시각 확인 |
| `get_page_geometry` | `pageIndex, include[lines,runs,objects], regionMm` | 배치 작업용 |
| `verify_changes` | – | 선택적 검토 요약 |
| `read_batch` | `reads[{tool,args}]` ≤16 | |

### 쓰기 (모두 `expectedRevision`, `render?` 공통)
| tool | 핵심 인자 |
|---|---|
| `insert_text` | 좌표 또는 `find`+`position`; `"\n"`은 문단 분리 |
| `replace_range` | `find` 또는 좌표 범위, `text` (`""`=삭제). **서식 유지 — delete+insert보다 우선** |
| `delete_range` | `find` 또는 좌표 범위 (표를 가로지를 수 없음) |
| `replace_all` | 전체 치환 |
| `apply_char_format` | `find` / 범위 / 문단 / `paras`; `bold, italic, underline, strikethrough, fontSizePt, textColor, fontFamily, widthPercent(장평), letterSpacingPercent(자간)` … 절대값 |
| `apply_para_format` | 정렬, 간격, 줄간격, 들여쓰기, 탭, 테두리 … |
| `apply_style` / `apply_list` | 스타일, 번호/글머리 |
| `insert_paragraphs` / `delete_paragraphs` / `move_paragraphs` | **두글 추가.** 문단을 통째로 넣고·지우고·옮긴다 (표 뒤·문서 끝 삽입, `formatFrom` 서식 복사, 이동 시 서식·표 유지). 글자 좌표로 문단을 잇고 끊는 방식은 표를 지우는 사고를 냈다 — [AGENT_EVAL.md](AGENT_EVAL.md) |
| `create_table` / `edit_table` / `set_table_props` / `set_cell_props` / `set_zone_borders` / `delete_table` | `edit_table`에 행/열 삽입삭제, 병합/분할, `fit_to_page`, `set_column_widths`, `set_row_heights`. 중첩 표·머리말/꼬리말 안 표는 `cellPath` (아래 "두글에서 바꾼 점") |
| `set_field_value` | 누름틀 채우기 |
| `insert_page_break` / `set_page_layout` / `edit_header_footer` | `edit_header_footer` 는 머리말·꼬리말을 지우고 새로 만든다 — 안에 표가 있으면 `discardObjects:true` 없이는 거절 |
| `set_columns` | **두글 추가.** 다단을 문서 일부에만 건다. `paraIdx`(+`charOffset`), `count`, `scope`: `zone`(기본, 그 문단이 든 다단) · `from_here`(그 자리부터 새 다단 — 앞 문단은 그대로) · `section` · `document`, `type`: `normal` · `distribute` · `parallel`, `sameWidth`(기본 true), `gapMm`(기본: 지금 다단 간격, 0 이면 8mm). "표지 1단 · 본문 2단" = 본문 첫 문단에서 `{count:2, scope:"from_here"}`. 엔진 `applyColumnDef`/`getColumnDefAt` — 그 export 가 없는 엔진 빌드에서는 `ENGINE_UNSUPPORTED`(엔진을 다시 빌드하라는 안내). `set_page_layout` 의 `columns` 는 구역의 첫 다단만 바꾼다 |
| `insert_footnote` / `edit_footnote` / `set_bookmark` | |
| `insert_image` / `insert_equation` / `preview_equation` / `insert_shape` / `edit_object` | image는 비동기라 배치 불가. 그림 원본은 `attachment`(대화에 붙인 그림 이름, 한 파일에 그림이 여럿이면 `attachmentImage`) · `imagePath` · `imageBase64`+`extension` 중 정확히 하나. `insert_chart`는 엔진 경로가 없어 뺐다 |
| `apply_edits` | `edits[{tool, …인자}]` ≤32, 원자적 |
| `apply_engine_edits` / `prepare_engine_edit_session` | escape hatch |
| `undo` | **두글 추가.** `count?`(기본 1, 최대 20) — 에이전트가 자기 마지막 쓰기 N 개를 되돌린다(사용자가 Ctrl+Z 를 누르지 않아도 된다). 에이전트 모드: 이 대화의 검토 대기 행 중 마지막 N 개를 거절과 같은 기구(`PendingStaging.rejectFrom`, 그 행 직전 스냅샷)로 되돌리고 목록에서 뺀다 — "사용자가 거절" 보고는 붙지 않는다. 사용자가 ✓ 로 적용한 행은 되돌리지 않는다. 전체 모드: 쓰기마다 남긴 직전 스냅샷(최근 5개)으로 돌아간다 — 그 복원도 transaction 이라 사용자는 Ctrl+Z 로 되살릴 수 있다. 그 사이 사용자가 문서를 고쳤으면 `UNDO_BLOCKED`(아무것도 바꾸지 않음), 되돌릴 것이 없으면 `NOTHING_TO_UNDO`. apply_edits 에 넣을 수 없다 |

### 대화 제어
| tool | 인자 | 비고 |
|---|---|---|
| `ask_user_question` | `question, options[{label, description?}] (2~4), allowOther?` | 사이드바에 질문 카드(선택 단추 + "직접 입력")를 띄우고 **곧바로** `{shown:true}` 를 돌려준다. 답을 기다리지 않는다 — 모델은 턴을 끝내고, 사용자의 선택은 다음 메시지로 온다. `kind:'control'` 이라 외부 MCP 에는 싣지 않는다 |

### 참고 파일 (사용자가 대화에 붙인 파일)
| tool | 인자 | 비고 |
|---|---|---|
| `list_attachments` | (없음) | 이 대화에 붙은 참고 파일: 이름, 종류, 글자 수, 그림 수 |
| `read_attachment` | `name, offset?, maxChars?(기본 12000, 최대 40000), find?, image?` | 글은 조각으로 읽는다(`nextOffset` 으로 이어 읽기). `find` 는 낱말의 자리와 앞뒤 글(20곳까지). `image`(0부터)는 그림 자체를 돌려준다 — 그림 파일, 글이 없는 PDF 쪽 |

- `kind:'hub'` — **hub 가 직접 처리한다.** 화면(studio)으로 보내지 않으므로 문서가 열려 있지 않아도 된다. 그 대화의 파일만 보이고, 외부 MCP 에는 싣지 않는다(`NOT_AVAILABLE`).
- 올린 파일은 화면에서 글·그림으로 바꿔 보낸다(`rhwp-studio/src/doogle/attach/`). 원본 바이트는 hub 로 가지 않는다.
  - 글 파일(txt · md · csv · json …): UTF-8 → EUC-KR 순으로 인코딩을 푼다.
  - docx · xlsx · pptx: zip 안의 XML 에서 글만. 표는 행마다 `| 칸 | 칸 |`, 엑셀 날짜는 `YYYY-MM-DD`, 슬라이드는 발표 순서대로.
  - hwp · hwpx: 문서 엔진으로 따로 열어 본문 문단과 표를 읽는다. 열린 문서의 주소(`s0 p12`)는 붙이지 않는다 — 읽기 전용 자료라서다. 머리말·꼬리말·각주·글상자는 싣지 않는다.
  - pdf: 엔진이 연 쪽 배치에서 글을 읽는다(`[N쪽]` 은 원본 쪽 번호). 글이 없는 쪽(스캔본)은 앞에서 8쪽까지 그림으로 보낸다.
  - 그림(png · jpg · webp · gif · bmp): 긴 변 1568px 로 줄여 보낸다.
  - 읽지 못하는 것: 옛 Office 형식(doc · xls · ppt), 암호가 걸린 파일, 30MB 를 넘는 파일.
- 매 턴 사용자 글 앞에 `<doogle_attachments>` 블록으로 목록을 알린다. 새로 붙인 글이 6,000자 이하면 통째로(한 턴에 20,000자까지), 길면 앞 1,200자만 싣고 나머지는 tool 로 읽게 한다. 앞서 붙인 파일은 이름만 다시 알린다.
- 한 번에 10개, 대화 하나에 40개까지. 파일 하나에서 600,000자까지 보관한다.
- 내용은 대화 파일 옆 `threads/<대화>.files/<id>.json` 에 둔다(대화 파일에는 목록만). 대화를 지우면 함께 지운다.

`request_permission`, `present_implementation_plan`, `update_todos` — **v1 에서는 싣지 않는다.**
hub·사이드바에 응답 화면이 없어 부르면 반드시 실패했다(`NOT_HANDLED_IN_STUDIO`).

### 두글에서 바꾼 점 (rhwp-x 대비)
- `get_structure` 범례는 결과마다 싣지 않고 `TOOL_RULES` 의 "Structure text" 에 한 번만 둔다. 중첩 표를 `▦` 와 `nested table in [n] … cellPath […]` 줄로 보인다.
- 글 범위 도구(`delete_range`, `replace_range`)는 표·그림·수식이 걸린 범위를 `RANGE_HAS_OBJECTS` 로 거절한다.
- `apply_char_format` / `apply_para_format` 의 `cells:{paraIdx,controlIdx,cellIdxs}`, `set_cell_props` 의 `cellIdxs` — 여러 셀을 한 번에.
- `edit_table` 의 `insert_row` / `insert_col` 은 새 셀 번호(`newRow` / `newCol`)를 돌려준다. `set_caption` 은 엔진 경로가 없어 뺐다.
- **붙인 그림 넣기**: `insert_image {attachment:"이름"}` — 허브가 그 대화의 첨부 저장소에서 그림을 꺼내 `imageBase64`+`extension` 으로 바꿔 화면에 보낸다(모델이 base64 를 옮겨 적지 않는다). 편집기가 보낼 때 이미 줄인 그림(긴 변 1568px 이하 PNG/JPEG)이 들어간다. 대화 밖 호출(외부 MCP)은 `NOT_AVAILABLE`, 그림이 없는 첨부는 `NO_IMAGE`.
- **글상자**: 글이 든 도형은 걸린 문단 바로 뒤에 `  textbox c<controlIdx> · cell {paraIdx,controlIdx,cellIdx:0}` 줄과 그 문단 `    p<n> (<길이>) 글` 로 보인다. 주소는 머리말·꼬리말과 같은 꼴(칸 0 하나짜리)이라 셀 글 도구가 그대로 쓴다. 엔진 `getObjects` 의 `listId` 가 있는 도형만 글상자로 본다.
- **머리말·꼬리말**: `get_structure` 끝에 `footer s0 (both) · cell {paraIdx,controlIdx,cellIdx:0}` 줄, 그 문단 `  p<n> (<길이>) 글`, 그 안 표 `  table in footer p<n> RxC · cell {…} + cellPath […]` 와 셀 그리드가 붙는다(range·sinceRevision 읽기에는 없다). 주소는 중첩 표와 같다 — 머리말·꼬리말 컨트롤을 셀 0 하나짜리 칸으로 보고, 그 안 표 셀은 `cell + cellPath [{controlIndex:머리말, cellIndex:0, cellParaIndex:머리말 문단}, {표…}]`. 엔진 `*ByPath` API 가 머리말·꼬리말 마디를 안다. 머리말·꼬리말 문단 자체(표 밖)의 쓰기는 `insertTextInHeaderFooter` · `replaceRangeInHeaderFooter` · `deleteTextInHeaderFooter` · `applyCharFormatInHeaderFooter` 로 보낸다(엔진의 한 단계 셀 경로 쓰기는 표만 안다). `find_text` 와 `find` 앵커도 머리말·꼬리말을 찾는다(엔진 `searchAllText` 는 찾지 않아 실행기가 따로 훑는다).
- **중첩 표·머리말/꼬리말 안 표**: `edit_table` · `set_table_props` · `set_cell_props` · `set_zone_borders` · `delete_table` · `get_table_properties` 가 `cellPath`(구조 줄의 경로, 마지막 `cellIndex` 는 `n` 그대로도 된다)를 받는다. 행·열 넣기/지우기, 병합·나누기, 셀 속성(채우기·세로 정렬·안 여백·크기 …), 영역 테두리·채우기, 표 속성, 표 지우기가 엔진 `*ByPath` API(`insertTableRowByPath` · `insertTableColumnByPath` · `deleteTableRowByPath` · `deleteTableColumnByPath` · `mergeTableCellsByPath` · `splitTableCellIntoByPath` · `setCellPropertiesByPath` · `setCellZonePropertiesByPath` · `setTablePropertiesByPath` · `setTableColumnWidthsByPath` · `deleteTableByPath`)로 간다. `fit_to_page` 는 품은 셀 안쪽 폭 / 머리말·꼬리말이면 본문 폭에 맞춰 줄이기만 한다. 안 되는 것: `apply_formula`, 표 캡션(`set_table_props` 의 `caption*`) — `ENGINE_UNSUPPORTED`. 그 export 가 없는 낡은 엔진 빌드(pkg/)에서는 크기 조절(`resizeTableCellsByPath`)과 표 지우기(`deleteCellTableControlByPath`)만 되고, 나머지는 어느 메서드가 없는지와 "엔진을 다시 빌드" 안내를 담은 `ENGINE_UNSUPPORTED` 로 거절한다.
- **빈 줄 글자 크기**: `apply_char_format` 이 빈 문단(글자 0개)도 바꾼다(`paras`·`cells`·단일 `paraIdx` 모두) — 엔진은 0..0 범위를 그 문단 끝 모양으로 받아 줄 높이를 다시 잰다. 결과의 `emptyParagraphs` 가 그런 문단 수다(전에는 `skippedEmpty` 로 건너뛰었다).
- **낡은 문단 번호(STALE_INDEX)**: 문단을 넣거나 지우거나 옮긴 쓰기의 `after.indexShift` = `[{sectionIdx, fromParaIdx, delta} | {sectionIdx, reordered:[a,b]}]`(지금 `fromParaIdx` 이후 문단은 이 쓰기 전 `번호 − delta` 였다). 실행기는 스레드별 마지막 번호 읽기(get_structure · find_text · get_text_range · get_selection 등)의 revision 을 기억하고, 그 뒤 이 실행기의 쓰기가 번호를 민 자리를 좌표 쓰기가 가리키면(expectedRevision 은 최신이어도) 편집 저널(`EditJournal.shiftSince`)로 알아채 `STALE_INDEX` 로 한 번 멈춘다 — 지금 그 번호의 문단 글과, 읽을 때의 번호가 지금 어디로 갔는지(`data.nowAt`)를 보여 준다. 같은 호출을 다시 보내거나 다시 읽으면 통과한다. 넣은 문단 자체(쓰기 결과로 알려진 문단)와 바뀐 자리 앞쪽은 걸리지 않고, apply_edits 묶음 안의 항목 순서 규칙(뒤 항목은 앞 항목이 남긴 문서 기준)도 그대로다. 문단 번호로 범위를 좁힌 `find` 앵커도 같은 검사를 거친다. 에이전트 `undo` 가 문단 수를 바꾼 편집을 되돌리면 다음 좌표 쓰기 전에 다시 읽게 한다.
- 쓰기 결과의 쪽 넘김은 `after.reflow`(참고), 이번 쓰기가 만든 문제만 `after.warnings`.
- `get_engine_edit_capabilities` 는 시그니처를 주고, `apply_engine_edits` 는 인자를 시그니처와 대조한 뒤 부른다(틀린 인자는 엔진을 죽인다).

## 3. v1에서 제외
| 영역 | tool | 이유 |
|---|---|---|
| 브라우저 자동화 | `browser_*`, `request_secret`, `browser_fill_*` | Playwright 의존, 범위 밖, 보안 표면 큼 |
| 프로젝트/참고자료 | `project_*`, `search_reference_files`, `read_reference_*`, `find_home_files` | v2 (RAG) |
| 서식 틀 | `template_*`, `get_active_template` | v1.1 |
| 레이아웃 복제 | `*copy_layout*` | Python 헬퍼 의존, v2 |
| 다중 문서/버전 | `list_documents`, `open_document`, `commit_version`, `materialize_document_snapshot` | v1.1 |
| 스킬 편집 | `update_agent_instructions`, `commit_product_skill` | v1.1 |

## 4. ⚠ 가져오면 안 되는 코드 (Anthropic 정책)
rhwp-x는 Claude 로그인 토큰을 직접 읽고 복제한다:
- `claude-credentials.mjs` — `~/.claude/.credentials.json` / macOS Keychain `Claude Code-credentials`에서 `claudeAiOauth.accessToken` 파싱
- `credential-mirror.mjs`, `oauth-credential-transaction.mjs` — 격리 홈으로 자격증명 미러링
- `provider-limits.mjs` — Keychain을 읽어 사용량 조회
- `agents/claude.mjs`의 `prepareClaudeHome` / `flushClaudeCredentialMirrors`

legal 페이지: *"developers may not collect, store, or intermediate Claude.ai credentials or session tokens"* → **두글은 이 파일들을 가져오지 않는다.** Agent SDK는 사용자의 기본 `~/.claude`로 그대로 실행하고(격리 홈 X), 사용량은 SDK가 주는 이벤트/에러로만 표시.

## 5. 이식 순서
1. `tool-rules.mjs` + `tools.mjs`의 문서 tool 정의만 추출 → `doogle-agent/tools/`
2. `tool-executor.ts`, `revision.ts`, `pending-edits.ts`, `pending-overlay.ts`, `write-report.ts`를 두글 studio로 이식, 업스트림 rhwp WASM API와 시그니처 대조 (rhwp-x는 자체 rhwp 사본 사용 — 차이 확인 필요)
3. `mcp-stdio.mjs` → 라이브 문서 MCP 브리지
4. `agents/claude.mjs`에서 SDK `query` 루프만 (자격증명 코드 제거)
5. `agents/codex-app-server.mjs` → Codex 경로
6. `skills/proofread-korean`, `humanize-korean`, `rewrite-tone`, `summarize-document`, `draft-document` (humanize-korean은 자체 LICENSE.txt 확인)
