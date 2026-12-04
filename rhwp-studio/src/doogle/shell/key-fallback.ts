/**
 * 창 전체 단축키의 마지막 그물.
 *
 * 1) 초점이 편집 입력 밖(사이드바 입력·리본·빈 곳)에 있어 아무도 받지 않은 저장·찾기·인쇄 키를
 *    같은 커맨드로 보낸다. upstream 의 단축키는 편집 입력에 초점이 있을 때만 돈다 — 사이드바에
 *    글을 쓰다 Ctrl+S 를 누르면 저장이 안 되고, 데스크탑 앱에서는 Ctrl+P·Ctrl+F 가 WebView 의
 *    인쇄 창·찾기 막대를 띄웠다.
 * 2) 데스크탑 앱에서 WebView 가 스스로 처리하는 키(F5·Ctrl+R 새로 고침, F3·Ctrl+G 찾기 막대,
 *    F7 캐럿 브라우징, Ctrl+J 내려받기 등)를 막는다. 새로 고침은 열어 둔 문서를 모두 내린다.
 *    편집기가 같은 키를 쓰는 경우(F5 칸 블록, F7 편집 용지, Ctrl+G 코드 단축키)는 그대로 돈다 —
 *    기본 동작만 막고 전파는 건드리지 않는다.
 *
 * 판정은 순수 함수(resolve*)로 두고 설치만 DOM 을 만진다.
 */
export interface FallbackKeyLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** 라틴 글자가 왔으면 그 글자, 아니면(IME 'Process'·한글 자모) 물리 키의 글자. */
function letterOf(e: FallbackKeyLike): string | null {
  const key = e.key.toLowerCase();
  if (/^[a-z]$/.test(key)) return key;
  const match = /^Key([A-Z])$/.exec(e.code ?? '');
  return match ? match[1].toLowerCase() : null;
}

/** 아무도 받지 않은 키가 가리키는 커맨드. 없으면 null. */
export function resolveFallbackCommand(e: FallbackKeyLike): string | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const letter = letterOf(e);
  if (letter === 's') return e.shiftKey ? 'file:save-as' : 'file:save';
  if (e.shiftKey) return null;
  if (letter === 'p') return 'file:print';
  if (letter === 'f') return 'edit:find';
  return null;
}

/** 데스크탑 WebView 가 스스로 처리하는 키인가 — 기본 동작을 막아야 한다. */
export function isWebviewOwnKey(e: FallbackKeyLike, allowReload = false): boolean {
  const ctrl = e.ctrlKey || e.metaKey;
  if (e.key === 'F5') return !allowReload;                 // 새로 고침 (Ctrl·Shift 포함)
  if (e.key === 'F3' || e.key === 'F7') return !e.altKey;  // 찾기 막대 · 캐럿 브라우징
  if (!ctrl || e.altKey) return false;
  const letter = letterOf(e);
  if (letter === 'r') return !allowReload;                 // 새로 고침 (Ctrl+Shift+R 포함)
  if (letter === 'p' || letter === 'f') return true;       // 인쇄 창 · 찾기 막대
  if (e.shiftKey) return false;
  return letter === 'g' || letter === 'j' || letter === 'u'; // 다음 찾기 · 내려받기 · 소스 보기
}

function hasOpenModal(): boolean {
  return !!document.querySelector('.modal-overlay, dialog[open], .dg-backstage');
}

let installed = false;

export function installKeyFallback(options: {
  desk: boolean;
  run: (commandId: string) => boolean;
}): void {
  if (installed) return;
  installed = true;
  // 개발 중에는 새로 고침을 남겨 둔다
  const allowReload = import.meta.env.DEV;
  // 아래 capture 단계에서 우리가 기본 동작을 막은 이벤트 — 남이 받은 것(defaultPrevented)과 가른다
  const blocked = new WeakSet<Event>();
  if (options.desk) {
    window.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || !isWebviewOwnKey(e, allowReload)) return;
      blocked.add(e);
      e.preventDefault();
    }, true);
  }
  window.addEventListener('keydown', (e) => {
    // 편집 입력이 초점이면 편집기가 주인이다(받고도 기본 동작을 막지 않는 경우가 있다).
    const target = e.target as HTMLElement | null;
    if (target?.closest?.('[aria-label="문서 편집 입력"]')) return;
    if (e.defaultPrevented && !blocked.has(e)) return;
    const commandId = resolveFallbackCommand(e);
    if (!commandId || hasOpenModal()) return;
    e.preventDefault();
    options.run(commandId);
  });
}
