// 환경 조건 행렬 — 조건(배율·확대·스크롤·사이드바·창 크기·테마) × 동작.
// 모든 동작을 도는 기준 조건은 DPR 1.5 + 확대 150%(흉내·진짜 배율 둘 다), 나머지 조건은 줄인 동작 묶음을 돈다.
import {
  drawConnector, drawShapeAction, insertClick, shapeBesideText, insertDrag, movePicture, resizePicture, zoomThenHit,
  clickAndType, dragSelectText, headerDoubleClick,
} from './actions.mjs';

export const ACTIONS = {
  '1 누른 자리 넣기': insertClick,
  '2 끌어 넣기': insertDrag,
  '3 끌어 옮기기·손잡이': movePicture,
  '4 모서리 크기': resizePicture,
  '5 도형 4종': drawShapeAction(['rectangle', 'ellipse', 'line', 'polygon']),
  '5r 사각형': drawShapeAction(['rectangle']),
  '5c 연결선': drawConnector,
  '5w 글 옆 도형': shapeBesideText,
  '6 확대 뒤 맞히기': zoomThenHit,
  '7 눌러 타자': clickAndType,
  '8 글 끌어 고르기': dragSelectText,
  '9 머리말 두 번 누르기': headerDoubleClick,
};

const TEXT = ['7 눌러 타자', '8 글 끌어 고르기', '9 머리말 두 번 누르기'];
const FULL = ['1 누른 자리 넣기', '2 끌어 넣기', '3 끌어 옮기기·손잡이', '4 모서리 크기', '5 도형 4종', '5c 연결선', '5w 글 옆 도형', '6 확대 뒤 맞히기', ...TEXT];
const REDUCED = ['1 누른 자리 넣기', '3 끌어 옮기기·손잡이', '5r 사각형', '6 확대 뒤 맞히기', ...TEXT];
// 7. 스크롤한 상태 — 넣은 개체가 보이는 쪽에 들어가는지(1·2·5 가 쪽 번호까지 본다)
const SCROLLED = ['1 누른 자리 넣기', '2 끌어 넣기', '3 끌어 옮기기·손잡이', '5 도형 4종', '5c 연결선', ...TEXT];

const BIG = { w: 1920, h: 1080 };
const SMALL = { w: 1280, h: 720 };

function C(name, o, actions) {
  return { name, cond: { scroll: 'top', sidebar: false, theme: 'light', ...o }, actions };
}

export const CONDITIONS = [
  C('기준 DPR1.5 150% 1920', { dpr: 1.5, zoom: 150, ...BIG }, FULL),
  C('진짜배율 DPR1.5 150% 1920', { dpr: 1.5, zoom: 150, realDpr: true, ...BIG }, FULL),
  C('DPR1 100% 1920', { dpr: 1, zoom: 100, ...BIG }, REDUCED),
  C('DPR1.25 100% 1920', { dpr: 1.25, zoom: 100, ...BIG }, REDUCED),
  C('DPR2 100% 1920', { dpr: 2, zoom: 100, ...BIG }, REDUCED),
  C('DPR1.25 50% 1280', { dpr: 1.25, zoom: 50, ...SMALL }, REDUCED),
  C('DPR1.25 200% 1920', { dpr: 1.25, zoom: 200, ...BIG }, REDUCED),
  C('DPR1.5 쪽맞춤 1280', { dpr: 1.5, zoom: 'fit-page', ...SMALL }, REDUCED),
  C('DPR1.5 폭맞춤 1920', { dpr: 1.5, zoom: 'fit-width', ...BIG }, REDUCED),
  C('DPR2 150% 1280', { dpr: 2, zoom: 150, ...SMALL }, REDUCED),
  C('3쪽 DPR1 100% 1920', { dpr: 1, zoom: 100, scroll: 'page3', ...BIG }, SCROLLED),
  C('3쪽 DPR1.5 150% 1920', { dpr: 1.5, zoom: 150, scroll: 'page3', ...BIG }, SCROLLED),
  C('3쪽 DPR2 200% 1280', { dpr: 2, zoom: 200, scroll: 'page3', ...SMALL }, SCROLLED),
  C('사이드바 DPR1.5 100% 1280', { dpr: 1.5, zoom: 100, sidebar: true, ...SMALL }, REDUCED),
  C('사이드바 DPR1 폭맞춤 1920', { dpr: 1, zoom: 'fit-width', sidebar: true, ...BIG }, REDUCED),
  C('사이드바 3쪽 DPR1.25 150% 1920', { dpr: 1.25, zoom: 150, sidebar: true, scroll: 'page3', ...BIG }, SCROLLED),
  C('어둡게 DPR1.5 100% 1920', { dpr: 1.5, zoom: 100, theme: 'dark', ...BIG }, ['1 누른 자리 넣기', '5r 사각형']),
];
