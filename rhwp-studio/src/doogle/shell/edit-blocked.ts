/**
 * 편집 오류 경계 알림 — 명령 하나가 예외를 던져 문서 편집이 멈췄을 때(경계 상태 `blocked`) 문서 위에 남는 띠.
 *
 * upstream(core/command-error.ts)은 예외가 엔진 상태를 바꿨는지 확인할 수 없으면 문서 손상을 막으려
 * 그 문서 세션의 편집 명령을 모두 거절한다. 그 취지는 지키되, 종전에는 8초 토스트 한 번 뒤로 타자·되돌리기가
 * 조용히 무반응이 되어 사용자는 "화면이 죽었다"고 느꼈다. 이 띠는
 *  - 막히는 순간 무슨 일이 났고 무엇을 할 수 있는지 알리고(저장 · 다른 이름으로 저장 · 다시 불러오기),
 *  - 닫아도 막힌 문서에 편집을 시도하면(command-error 의 `rhwp-command-blocked-attempt`) 다시 나타나며,
 *  - 문서 탭을 옮기면 초점 문서의 상태를 따라 숨거나 나타난다.
 * "다시 불러오기"는 지금 내용을 직렬화해 같은 탭에 새로 여는 것이다 — 새 문서 세대가 되어 경계가 풀리고,
 * 되돌리기 기록은 비워진다(엔진 상태를 믿을 수 없어 기록을 이어 붙이지 않는다).
 */

export const BLOCKED_ATTEMPT_EVENT = 'rhwp-command-blocked-attempt';

export interface EditBlockedHooks {
  /** 초점 문서가 막혀 있는가 */
  isFocusedBlocked(): boolean;
  save(): void;
  saveAs(): void;
  /** 지금 내용으로 같은 탭에 다시 불러온다. 실패하면 던진다. */
  reload(): Promise<void>;
}

export interface EditBlockedNotice {
  /** 초점 문서 상태에 맞춰 띠를 보이거나 숨긴다. `reveal` 이면 닫혀 있어도 다시 보인다. */
  refresh(reveal?: boolean): void;
}

export const EDIT_BLOCKED_TEXT = '이 문서에서 편집 명령 하나가 실패해, 문서가 손상되지 않도록 편집을 멈췄습니다. '
  + '지금까지의 내용은 저장할 수 있습니다. "다시 불러오기"를 누르면 지금 내용 그대로 편집을 이어 갈 수 있습니다(되돌리기 기록은 비워집니다).';

export function installEditBlockedNotice(hooks: EditBlockedHooks): EditBlockedNotice {
  const bar = document.createElement('div');
  bar.className = 'dg-edit-blocked';
  bar.setAttribute('role', 'alert');
  bar.hidden = true;
  Object.assign(bar.style, {
    // 리본·문서 탭 줄 아래(문서 영역 위쪽)에 띄운다
    position: 'fixed', left: '50%', top: '180px', transform: 'translateX(-50%)', zIndex: '20500',
    maxWidth: 'min(720px, calc(100vw - 32px))', boxSizing: 'border-box',
    background: '#fff7ed', color: '#7c2d12', border: '1px solid #fdba74', borderRadius: '8px',
    boxShadow: '0 6px 18px rgba(0,0,0,0.18)', padding: '10px 12px', font: '13px/1.5 sans-serif',
    display: 'none', flexWrap: 'wrap', alignItems: 'center', gap: '8px',
  } satisfies Partial<CSSStyleDeclaration>);
  // 인라인 display 가 hidden 속성을 이기므로 둘을 함께 바꾼다
  const setVisible = (v: boolean): void => { bar.hidden = !v; bar.style.display = v ? 'flex' : 'none'; };

  const msg = document.createElement('div');
  msg.style.flex = '1 1 100%';
  msg.textContent = EDIT_BLOCKED_TEXT;
  bar.append(msg);

  let dismissed = false;
  let busy = false;
  const status = document.createElement('span');
  status.style.flex = '1 1 auto';

  const btn = (label: string, primary: boolean, onClick: () => void | Promise<void>): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    Object.assign(b.style, {
      font: 'inherit', cursor: 'pointer', borderRadius: '4px', padding: '3px 10px',
      border: primary ? '1px solid #c2410c' : '1px solid #fdba74',
      background: primary ? '#c2410c' : '#ffffff', color: primary ? '#ffffff' : '#7c2d12',
    } satisfies Partial<CSSStyleDeclaration>);
    b.addEventListener('click', () => { void onClick(); });
    return b;
  };

  bar.append(
    btn('저장', true, () => hooks.save()),
    btn('다른 이름으로 저장', false, () => hooks.saveAs()),
    btn('다시 불러오기', false, async () => {
      if (busy) return;
      busy = true;
      status.textContent = '다시 불러오는 중…';
      try {
        await hooks.reload();
        status.textContent = '';
      } catch (error) {
        console.error('[edit-blocked] 다시 불러오기 실패', error);
        status.textContent = '다시 불러오지 못했습니다. 저장하거나 다른 이름으로 저장한 뒤 그 파일을 다시 여세요.';
      } finally {
        busy = false;
        refresh();
      }
    }),
    status,
    btn('닫기', false, () => { dismissed = true; setVisible(false); }),
  );
  document.body.append(bar);

  function refresh(reveal = false): void {
    const blocked = hooks.isFocusedBlocked();
    if (!blocked) { dismissed = false; status.textContent = ''; setVisible(false); return; }
    if (reveal) dismissed = false;
    setVisible(!dismissed);
  }

  // 막힘 판정(보고)은 마이크로태스크 뒤에 나온다 — 보고 이벤트를 받아 그때 상태로 그린다.
  window.addEventListener('rhwp-command-error', () => refresh(true));
  window.addEventListener(BLOCKED_ATTEMPT_EVENT, () => refresh(true));
  return { refresh };
}
