/**
 * 코드 단축키(두 번 누르는 단축키: Ctrl+K,H · Ctrl+M,M · Ctrl+G,C · Alt+V,T)의 둘째 키 → 커맨드 ID.
 *
 * 둘째 키는 수정자 없이 누르는 글자라, 한글 자판에서는 IME 가 먼저 가져가 e.key 가 'Process'
 * (또는 자모)로 온다. 그래서 글자가 아니라 물리 키(e.code)로 푼다 — 예전에는 자모를 하나씩
 * 표에 적어 두었는데, 조합으로 들어오는 키('Process')는 맞지 않아 한글 자판에서 K·G·V 계열이
 * 통째로 죽고 자모가 문서에 들어갔다. 순수 모듈.
 */
export type ChordPrefix = 'K' | 'M' | 'N' | 'G' | 'V';

export const chordMaps: Record<ChordPrefix, Record<string, string>> = {
  // Ctrl+K,?
  K: {
    h: 'insert:hyperlink',
    b: 'insert:bookmark',
    n: 'format:para-num-shape',
    e: 'insert:field',
  },
  // Ctrl+M,? — 한컴의 Ctrl+N,? 계열 가운데 일부. 브라우저는 Ctrl+N(새 창)을 페이지에 주지 않아 Ctrl+M 으로 옮겼다.
  // 한컴에서 Ctrl+M,? 는 글자 색이라 여기는 더 늘리지 않는다 — 새 항목은 아래 N 에만 넣는다.
  M: {
    a: 'table:split',
    z: 'table:attach',
    n: 'insert:footnote',
    s: 'page:hide',
    m: 'insert:equation',
    f: 'table:formula',
    k: 'field:edit',
  },
  // Ctrl+N,? — 한컴의 원래 머리 키. 데스크탑 앱에만 들어온다. 아래에서 M 표를 물려받고 여기 것을 더한다.
  N: {
    t: 'table:create',
    i: 'insert:image',
    b: 'insert:textbox',
    e: 'insert:endnote',
    g: 'page:section-settings',
  },
  // Ctrl+G,? — 보기·조판
  G: {
    c: 'view:ctrl-mark',
    t: 'view:para-mark',
    p: 'view:zoom-fit-page',
    w: 'view:zoom-fit-width',
    q: 'view:zoom-100',
  },
  // Alt+V,? — 보기
  V: {
    t: 'view:border-transparent',
  },
};

Object.assign(chordMaps.N, { ...chordMaps.M, ...chordMaps.N });

export interface ChordKeyLike {
  key: string;
  code?: string;
}

/** 수정자만 눌린 keydown — 코드 단축키의 둘째 키를 기다리는 동안 무시한다. */
export function isModifierOnlyKey(e: ChordKeyLike): boolean {
  return e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta'
    || e.key === 'CapsLock' || e.key === 'HangulMode' || e.key === 'HanjaMode';
}

/**
 * 눌린 키의 라틴 글자(소문자). 라틴 글자가 왔으면 그 글자가 사용자의 뜻이고(Dvorak 등),
 * 아니면(IME 'Process'·한글 자모·macOS Option 기호) 물리 키로 본다.
 */
export function chordLetter(e: ChordKeyLike): string | null {
  const key = e.key.toLowerCase();
  if (/^[a-z]$/.test(key)) return key;
  const match = /^Key([A-Z])$/.exec(e.code ?? '');
  return match ? match[1].toLowerCase() : null;
}

/** 머리 키 뒤에 눌린 키가 가리키는 커맨드 ID. 없으면 null. */
export function resolveChord(prefix: ChordPrefix, e: ChordKeyLike): string | null {
  const letter = chordLetter(e);
  return letter ? chordMaps[prefix][letter] ?? null : null;
}

/** Ctrl/Cmd 와 함께 눌려 코드 단축키를 시작하는 키. Alt+V 는 Alt 조합 경로가 따로 받는다. */
export function chordPrefixForCtrlKey(e: ChordKeyLike): ChordPrefix | null {
  switch (chordLetter(e)) {
    case 'k': return 'K';
    case 'm': return 'M';
    case 'n': return 'N';
    case 'g': return 'G';
    default: return null;
  }
}
