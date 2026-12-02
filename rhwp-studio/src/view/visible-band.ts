/**
 * [doogle] 스크롤 영역에서 실제로 보이는 세로 띠(client 좌표).
 *
 * 유리 리본(doogle/workspace/glass.ts)은 스크롤 영역을 리본·상태 표시줄 뒤까지 깔고, 가려지는 만큼 위·아래
 * 안쪽 여백을 둔 뒤 그 요소의 `clientHeight` 를 "보이는 높이"(여백을 뺀 값)로 바꿔 내놓는다. 요소 상자
 * (`getBoundingClientRect().top`)에 그 줄인 높이를 더하면 띠가 리본 높이만큼 위로 어긋난다 — 상자 위 끝은
 * 리본 뒤(창 맨 위)이기 때문이다. 상자 위 끝에 테두리와 위쪽 안쪽 여백을 더한 곳이 보이는 띠의 위 끝이다.
 *
 * upstream(안쪽 여백 0, clientHeight 를 덮어쓰지 않음)에서는 상자 위 끝 + clientHeight 와 같다.
 */
export function visibleBandY(el: HTMLElement): { top: number; bottom: number; height: number } {
  const rect = el.getBoundingClientRect();
  const padTop = parseFloat(getComputedStyle(el).paddingTop) || 0;
  const top = rect.top + el.clientTop + padTop;
  const height = el.clientHeight;
  return { top, bottom: top + height, height };
}
