import { detectPlatformKind, type PlatformKind } from '../engine/navigation-keymap.ts';

/** 키보드 단축키 정의 */
export interface ShortcutDef {
  /** 키 문자 (소문자). 예: 'z', 'b', '=', '-' */
  key: string;
  /**
   * 물리 키 코드. IME 입력 중 key가 Process일 때 사용한다. 예: 'KeyJ'
   * key 가 라틴 글자 하나면 적지 않아도 같은 자리의 물리 키(`Key?`)로 보정한다.
   */
  code?: string;
  /** 참이면 글자가 아니라 물리 키(code)로만 맞춘다. 숫자판 키처럼 같은 글자를 내는 키를 가를 때 쓴다. */
  physical?: boolean;
  /** Ctrl (Windows) 또는 Meta (Mac) */
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
  /** 특정 플랫폼에서만 활성화해야 하는 단축키 */
  platform?: PlatformKind;
}

/** 기본 단축키 → 커맨드 ID 매핑 */
export const defaultShortcuts: [ShortcutDef, string][] = [
  // 편집
  [{ key: 'z', ctrl: true }, 'edit:undo'],
  [{ key: 'z', ctrl: true, shift: true }, 'edit:redo'],
  [{ key: 'y', ctrl: true }, 'edit:redo'],
  // 한글 IME에서는 e.key가 'ㅁ' 또는 조합 중 'Process'가 되므로 물리 KeyA로 보정한다.
  [{ key: 'a', code: 'KeyA', ctrl: true }, 'edit:select-all'],

  [{ key: 'e', code: 'KeyE', ctrl: true }, 'edit:delete'],
  [{ key: 'ㄷ', ctrl: true }, 'edit:delete'],
  // macOS Option+C가 문자 입력으로 해석되어도 물리 C 키를 한컴 호환 모양 복사로 처리한다.
  [{ key: 'c', code: 'KeyC', alt: true }, 'edit:format-copy'],
  [{ key: 'ㅊ', alt: true }, 'edit:format-copy'],

  // 파일
  [{ key: 'n', alt: true }, 'file:new-doc'],
  [{ key: 'ㅜ', alt: true }, 'file:new-doc'],
  [{ key: 'o', ctrl: true }, 'file:open'],
  [{ key: 'ㅐ', ctrl: true }, 'file:open'],
  [{ key: 's', ctrl: true }, 'file:save'],
  // [Task #833] Ctrl+Shift+S → 다른 이름으로 저장 (한글 IME 'ㄴ'/Process 도 함께).
  [{ key: 's', code: 'KeyS', ctrl: true, shift: true }, 'file:save-as'],
  [{ key: 'ㄴ', ctrl: true, shift: true }, 'file:save-as'],
  [{ key: 'p', ctrl: true }, 'file:print'],

  // 서식
  // [doogle] 한글 조합 중에는 e.key 가 'Process'(두벌식 한글 모드에서는 'ㅠ' 등)라 key 로는
  // 맞지 않는다 — 조합 중 Ctrl+B/I/U 가 소리 없이 버려졌다. 물리 키로도 받는다.
  [{ key: 'b', code: 'KeyB', ctrl: true }, 'format:bold'],
  [{ key: 'i', code: 'KeyI', ctrl: true }, 'format:italic'],
  [{ key: 'u', code: 'KeyU', ctrl: true }, 'format:underline'],
  [{ key: 'l', alt: true }, 'format:char-shape'],
  // [doogle] 두벌식에서 L 자리는 'ㅣ' 다. 예전에는 'ㄹ'(F 자리)로 적혀 한글 자판의 Alt+L 은 안 되고 Alt+F 가 글자 모양을 열었다.
  [{ key: 'ㅣ', alt: true }, 'format:char-shape'],
  [{ key: 't', alt: true }, 'format:para-shape'],
  [{ key: 'ㅅ', alt: true }, 'format:para-shape'],
  // [#3682] 개체 속성 — 커맨드(shortcutLabel 'P')는 정의돼 있었으나 단축키 매핑이
  // 없어 어떤 경로로도 실행되지 않았다(차트/그림/도형 공통). 개체 선택 상태에서만
  // canExecute 가 참이므로 본문 타이핑의 'p' 와 충돌하지 않는다.
  [{ key: 'p', code: 'KeyP' }, 'format:object-properties'],
  [{ key: 'ㅔ', code: 'KeyP' }, 'format:object-properties'],

  // 서식 – 스타일
  [{ key: 'f6' }, 'format:style-dialog'],

  // 쪽
  [{ key: 'f7' }, 'file:page-setup'],

  // 개요 수준 (한컴 호환) — 숫자판 +/- 만. 글자판 +/- 는 아래 줌이다.
  // [doogle] 차림표에는 Ctrl+Num -/+ 로 적혀 있었지만 매핑이 없어 숫자판도 줌으로 떨어졌다.
  [{ key: '-', code: 'NumpadSubtract', physical: true, ctrl: true }, 'format:level-increase'],
  [{ key: '+', code: 'NumpadAdd', physical: true, ctrl: true }, 'format:level-decrease'],

  // 줌
  [{ key: '=', ctrl: true }, 'view:zoom-in'],
  [{ key: '+', ctrl: true }, 'view:zoom-in'],
  [{ key: '+', ctrl: true, shift: true }, 'view:zoom-in'],
  [{ key: '-', ctrl: true }, 'view:zoom-out'],
  [{ key: '0', ctrl: true }, 'view:zoom-100'],

  // 도구 상자 (한글 2024 호환)
  [{ key: 'f1', ctrl: true }, 'view:toolbox-basic'],

  // 검색
  [{ key: 'f', ctrl: true }, 'edit:find'],
  [{ key: 'f2' }, 'edit:find'],              // 한컴
  [{ key: 'f2', ctrl: true }, 'edit:find-replace'],
  [{ key: 'h', ctrl: true }, 'edit:find-replace'], // 한컴
  [{ key: 'l', ctrl: true }, 'edit:find-again'],
  [{ key: 'v', alt: true, shift: true }, 'edit:compare-documents'],
  [{ key: 'h', ctrl: true, shift: true }, 'edit:document-history'],
  // macOS 영문 입력에서 Option+G의 key는 ©가 되지만 물리 키는 KeyG로 유지된다.
  [{ key: 'g', code: 'KeyG', alt: true }, 'edit:goto'],
  [{ key: 'ㅎ', alt: true }, 'edit:goto'],

  // 입력
  [{ key: 'f10', alt: true }, 'insert:symbols'],
  [{ key: 'f10', ctrl: true }, 'insert:symbols'], // 한컴의 원래 키

  // 쪽
  [{ key: 'enter', ctrl: true }, 'page:break'],
  [{ key: 'j', ctrl: true }, 'page:break'], // 한컴
  [{ key: 'enter', ctrl: true, shift: true }, 'page:column-break'],
  [{ key: 'enter', ctrl: true, alt: true }, 'page:col-settings'],

  // 줄간격
  [{ key: 'a', alt: true, shift: true }, 'format:line-spacing-decrease'],
  [{ key: 'ㅁ', alt: true, shift: true }, 'format:line-spacing-decrease'],
  [{ key: 'z', alt: true, shift: true }, 'format:line-spacing-increase'],
  [{ key: 'ㅋ', alt: true, shift: true }, 'format:line-spacing-increase'],

  // 글꼴 크기
  [{ key: 'e', alt: true, shift: true }, 'format:font-size-increase'],
  [{ key: 'ㄷ', alt: true, shift: true }, 'format:font-size-increase'],
  [{ key: 'r', alt: true, shift: true }, 'format:font-size-decrease'],
  [{ key: 'ㄱ', alt: true, shift: true }, 'format:font-size-decrease'],
  // 글꼴 크기 — Ctrl+]/[ (한컴 호환, 브라우저 충돌 없음)
  [{ key: ']', ctrl: true }, 'format:font-size-increase'],
  [{ key: '[', ctrl: true }, 'format:font-size-decrease'],

  // 장평/자간 (한컴 호환)
  [{ key: 'j', code: 'KeyJ', alt: true, shift: true }, 'format:char-ratio-decrease'],
  [{ key: 'ㅓ', alt: true, shift: true }, 'format:char-ratio-decrease'],
  [{ key: 'k', code: 'KeyK', alt: true, shift: true }, 'format:char-ratio-increase'],
  [{ key: 'ㅏ', alt: true, shift: true }, 'format:char-ratio-increase'],
  [{ key: 'n', code: 'KeyN', alt: true, shift: true }, 'format:char-spacing-decrease'],
  [{ key: 'ㅜ', alt: true, shift: true }, 'format:char-spacing-decrease'],
  [{ key: 'w', code: 'KeyW', alt: true, shift: true }, 'format:char-spacing-increase'],
  [{ key: 'ㅈ', alt: true, shift: true }, 'format:char-spacing-increase'],

  // 문단 정렬
  // Ctrl+Shift+L: 왼쪽 정렬 (브라우저 주소창 포커스이나 편집 영역에서 양보)
  [{ key: 'l', ctrl: true, shift: true }, 'format:align-left'],
  // Ctrl+Shift+M: 양쪽 정렬 (브라우저 충돌 없음)
  [{ key: 'm', ctrl: true, shift: true }, 'format:align-justify'],
  // Ctrl+Shift+R: 브라우저 강제새로고침 충돌 → Alt+Shift+H로 재매핑 (Alt+Shift+R은 글꼴크기축소)
  // Ctrl+Shift+C: 브라우저 요소검사 충돌 → Alt+Shift+C로 재매핑
  // Ctrl+Shift+T: 브라우저 탭복원 충돌 → Alt+Shift+T로 재매핑
  [{ key: 'h', alt: true, shift: true }, 'format:align-right'],   // 오른쪽 정렬 (재매핑, H=rigHt)
  [{ key: 'ㅗ', alt: true, shift: true }, 'format:align-right'],
  [{ key: 'c', alt: true, shift: true }, 'format:align-center'],  // 가운데 정렬 (재매핑)
  [{ key: 'ㅊ', alt: true, shift: true }, 'format:align-center'],
  [{ key: 'd', alt: true, shift: true }, 'format:align-distribute'], // 배분 정렬 (재매핑)
  [{ key: 'ㅇ', alt: true, shift: true }, 'format:align-distribute'],
  // [doogle] 한컴의 원래 키도 받는다 — 데스크탑 앱에는 브라우저가 가져가는 키가 없다.
  // (브라우저에서는 Ctrl+Shift+T 처럼 페이지에 오지 않는 키만 그대로 안 될 뿐이다.)
  [{ key: 'r', ctrl: true, shift: true }, 'format:align-right'],
  [{ key: 'c', ctrl: true, shift: true }, 'format:align-center'],
  [{ key: 't', ctrl: true, shift: true }, 'format:align-distribute'],

  // 표
  [{ key: 'enter', alt: true }, 'table:insert-row-col'],
  [{ key: 'insert', alt: true }, 'table:insert-row-col'], // 한컴의 원래 키
  [{ key: 'delete', alt: true }, 'table:delete-row-col'],
  [{ key: 'a', ctrl: true, shift: true }, 'table:block-avg'],
  [{ key: 'p', ctrl: true, shift: true }, 'table:block-product'],
];

/**
 * KeyboardEvent에 매칭되는 단축키가 있으면 커맨드 ID를 반환한다.
 * 없으면 null.
 */
export function matchShortcut(
  e: KeyboardEvent,
  shortcuts: [ShortcutDef, string][],
  platform: PlatformKind = detectPlatformKind(),
): string | null {
  const ctrlOrMeta = e.ctrlKey || e.metaKey;
  const eventKey = e.key.toLowerCase();
  const eventCode = (e.code ?? '').toLowerCase();

  for (const [def, cmdId] of shortcuts) {
    if (def.platform && def.platform !== platform) continue;
    if (def.ctrl && !ctrlOrMeta) continue;
    if (!def.ctrl && ctrlOrMeta) continue;
    if ((def.shift ?? false) !== e.shiftKey) continue;
    if ((def.alt ?? false) !== e.altKey) continue;
    if (def.physical) {
      if (def.code && eventCode === def.code.toLowerCase()) return cmdId;
      continue;
    }
    if (eventKey === def.key) return cmdId;
    // [doogle] 물리 키 보정은 key 가 라틴 글자가 아닐 때(IME 'Process', 한글 자모, macOS Option 기호)만.
    // 라틴 글자가 왔으면 그 글자가 사용자의 뜻이다 — Dvorak 의 Ctrl+X(물리 KeyB)가 굵게로 새지 않게.
    // code 를 적지 않은 글자 단축키도 같은 자리의 물리 키로 보정한다 — 한글 조합 중의 Ctrl+S·Ctrl+F 등이
    // 'Process' 로 와서 소리 없이 버려지던 것을 막는다(예전에는 code 를 적은 몇 개만 됐다).
    const code = def.code ?? (/^[a-z]$/.test(def.key) ? `key${def.key}` : undefined);
    if (code && !/^[a-z]$/.test(eventKey) && eventCode === code.toLowerCase()) return cmdId;
  }
  return null;
}
