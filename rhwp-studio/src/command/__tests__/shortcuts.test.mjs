// 단축키 표·코드 단축키·창 전체 그물의 판정 — 순수 함수만.
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.__rhwpTestPlatformKind = 'other';
const { matchShortcut, defaultShortcuts } = await import('../shortcut-map.ts');
const { resolveChord, chordPrefixForCtrlKey, isModifierOnlyKey, chordMaps } = await import('../chord-map.ts');
const { resolveFallbackCommand, isWebviewOwnKey } = await import('../../doogle/shell/key-fallback.ts');

const ev = (key, code, mods = '') => ({
  key, code,
  ctrlKey: mods.includes('c'), metaKey: false, altKey: mods.includes('a'), shiftKey: mods.includes('s'),
});
const match = (key, code, mods) => matchShortcut(ev(key, code, mods), defaultShortcuts);

test('글자 단축키는 글자로 맞는다', () => {
  assert.equal(match('s', 'KeyS', 'c'), 'file:save');
  assert.equal(match('S', 'KeyS', 'cs'), 'file:save-as');
  assert.equal(match('z', 'KeyZ', 'c'), 'edit:undo');
  assert.equal(match('p', 'KeyP', 'c'), 'file:print');
});

test('한글 조합 중(Process)의 Ctrl 단축키는 물리 키로 맞는다', () => {
  assert.equal(match('Process', 'KeyS', 'c'), 'file:save');
  assert.equal(match('Process', 'KeyF', 'c'), 'edit:find');
  assert.equal(match('Process', 'KeyO', 'c'), 'file:open');
  assert.equal(match('Process', 'KeyB', 'c'), 'format:bold');
  assert.equal(match('Process', 'KeyL', 'cs'), 'format:align-left');
});

test('라틴 글자가 오면 물리 키로 보정하지 않는다 (Dvorak)', () => {
  // Dvorak 의 x 는 물리 KeyB 자리
  assert.equal(match('x', 'KeyB', 'c'), null);
});

test('한글 자판의 Alt 단축키 — Alt+L 은 ㅣ, Alt+F(ㄹ)는 비어 있다', () => {
  assert.equal(match('ㅣ', 'KeyL', 'a'), 'format:char-shape');
  assert.equal(match('ㄹ', 'KeyF', 'a'), null);
  assert.equal(match('ㅅ', 'KeyT', 'a'), 'format:para-shape');
});

test('숫자판 +/- 는 개요 수준, 글자판 +/- 는 줌', () => {
  assert.equal(match('-', 'NumpadSubtract', 'c'), 'format:level-increase');
  assert.equal(match('+', 'NumpadAdd', 'c'), 'format:level-decrease');
  assert.equal(match('-', 'Minus', 'c'), 'view:zoom-out');
  assert.equal(match('=', 'Equal', 'c'), 'view:zoom-in');
  assert.equal(match('+', 'Equal', 'cs'), 'view:zoom-in');
});

test('한컴의 원래 키 — 찾기·문자표·쪽 나누기·줄/칸 추가', () => {
  assert.equal(match('F2', 'F2', ''), 'edit:find');
  assert.equal(match('F2', 'F2', 'c'), 'edit:find-replace');
  assert.equal(match('h', 'KeyH', 'c'), 'edit:find-replace');
  assert.equal(match('H', 'KeyH', 'cs'), 'edit:document-history');
  assert.equal(match('F10', 'F10', 'c'), 'insert:symbols');
  assert.equal(match('F10', 'F10', 'a'), 'insert:symbols');
  assert.equal(match('j', 'KeyJ', 'c'), 'page:break');
  assert.equal(match('Insert', 'Insert', 'a'), 'table:insert-row-col');
  assert.equal(match('Insert', 'Insert', ''), null);
});

test('한컴의 원래 정렬 키', () => {
  assert.equal(match('R', 'KeyR', 'cs'), 'format:align-right');
  assert.equal(match('C', 'KeyC', 'cs'), 'format:align-center');
  assert.equal(match('T', 'KeyT', 'cs'), 'format:align-distribute');
  assert.equal(match('H', 'KeyH', 'as'), 'format:align-right');
});

test('같은 키 조합이 서로 다른 커맨드에 두 번 묶이지 않는다', () => {
  const seen = new Map();
  for (const [def, id] of defaultShortcuts) {
    const sig = `${def.physical ? `code:${def.code}` : def.key}|${!!def.ctrl}|${!!def.shift}|${!!def.alt}`;
    if (seen.has(sig)) assert.equal(seen.get(sig), id, `겹침: ${sig}`);
    seen.set(sig, id);
  }
});

test('코드 단축키 둘째 키 — 영문·한글 자모·조합(Process) 모두 같은 커맨드', () => {
  assert.equal(resolveChord('K', { key: 'h', code: 'KeyH' }), 'insert:hyperlink');
  assert.equal(resolveChord('K', { key: 'ㅗ', code: 'KeyH' }), 'insert:hyperlink');
  assert.equal(resolveChord('K', { key: 'Process', code: 'KeyH' }), 'insert:hyperlink');
  assert.equal(resolveChord('K', { key: 'Process', code: 'KeyE' }), 'insert:field');
  assert.equal(resolveChord('G', { key: 'Process', code: 'KeyP' }), 'view:zoom-fit-page');
  assert.equal(resolveChord('V', { key: 'Process', code: 'KeyT' }), 'view:border-transparent');
  assert.equal(resolveChord('M', { key: 'f', code: 'KeyF' }), 'table:formula');
  assert.equal(resolveChord('M', { key: 'K', code: 'KeyK' }), 'field:edit');
  assert.equal(resolveChord('M', { key: 'Escape', code: 'Escape' }), null);
});

test('코드 단축키 머리 키 — Ctrl+N 은 Ctrl+M 과 같은 표', () => {
  assert.equal(chordPrefixForCtrlKey({ key: 'k', code: 'KeyK' }), 'K');
  assert.equal(chordPrefixForCtrlKey({ key: 'm', code: 'KeyM' }), 'M');
  assert.equal(chordPrefixForCtrlKey({ key: 'n', code: 'KeyN' }), 'N');
  assert.equal(resolveChord('N', { key: 'm', code: 'KeyM' }), 'insert:equation');
  assert.equal(resolveChord('N', { key: 'Process', code: 'KeyT' }), 'table:create');
  assert.equal(resolveChord('N', { key: 'i', code: 'KeyI' }), 'insert:image');
  // 한컴의 Ctrl+M,B 는 글자 색 — 글상자로 새지 않는다
  assert.equal(resolveChord('M', { key: 'b', code: 'KeyB' }), null);
  assert.equal(chordPrefixForCtrlKey({ key: 'Process', code: 'KeyG' }), 'G');
  assert.equal(chordPrefixForCtrlKey({ key: 's', code: 'KeyS' }), null);
  assert.equal(isModifierOnlyKey({ key: 'Shift' }), true);
  assert.equal(isModifierOnlyKey({ key: 'h' }), false);
});

test('코드 단축키 머리 키는 단축키 표의 Ctrl 단축키와 겹치지 않는다', () => {
  for (const [letter, code] of [['k', 'KeyK'], ['m', 'KeyM'], ['n', 'KeyN'], ['g', 'KeyG']]) {
    assert.equal(match(letter, code, 'c'), null, `Ctrl+${letter}`);
  }
  assert.ok(Object.keys(chordMaps.M).length >= 7);
});

test('창 전체 그물 — 저장·찾기·인쇄', () => {
  assert.equal(resolveFallbackCommand(ev('s', 'KeyS', 'c')), 'file:save');
  assert.equal(resolveFallbackCommand(ev('Process', 'KeyS', 'c')), 'file:save');
  assert.equal(resolveFallbackCommand(ev('S', 'KeyS', 'cs')), 'file:save-as');
  assert.equal(resolveFallbackCommand(ev('p', 'KeyP', 'c')), 'file:print');
  assert.equal(resolveFallbackCommand(ev('f', 'KeyF', 'c')), 'edit:find');
  assert.equal(resolveFallbackCommand(ev('f', 'KeyF', 'ca')), null);
  assert.equal(resolveFallbackCommand(ev('c', 'KeyC', 'c')), null);
});

test('데스크탑 WebView 의 기본 키', () => {
  assert.equal(isWebviewOwnKey(ev('F5', 'F5')), true);
  assert.equal(isWebviewOwnKey(ev('F5', 'F5'), true), false);
  assert.equal(isWebviewOwnKey(ev('r', 'KeyR', 'c')), true);
  assert.equal(isWebviewOwnKey(ev('R', 'KeyR', 'cs')), true);
  assert.equal(isWebviewOwnKey(ev('F7', 'F7')), true);
  assert.equal(isWebviewOwnKey(ev('g', 'KeyG', 'c')), true);
  // 글 편집의 기본 동작은 그대로
  for (const [k, c] of [['c', 'KeyC'], ['v', 'KeyV'], ['x', 'KeyX'], ['a', 'KeyA'], ['z', 'KeyZ']]) {
    assert.equal(isWebviewOwnKey(ev(k, c, 'c')), false, k);
  }
  assert.equal(isWebviewOwnKey(ev('r', 'KeyR')), false);
});
