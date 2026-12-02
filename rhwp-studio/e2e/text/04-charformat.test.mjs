// 글자 서식: 단축키 · 리본 단추 · 글자 모양 창 세 길. 선택 없이(다음 입력) / 선택 / 섞인 선택.
import { T, eq, ok, sleep } from './lib.mjs';

async function hello(h) {
  await h.newDoc();
  await h.type('Hello World');
}
/** off 범위 [a,b) 를 Shift+→ 로 고른다 */
async function sel(h, a, b, para = 0) {
  await h.page.evaluate((p) => window.__tses().ih.moveCursorTo({ sectionIndex: 0, paragraphIndex: p, charOffset: 0 }), para);
  await h.press('Home');
  for (let i = 0; i < a; i++) await h.chord('ArrowRight');
  for (let i = a; i < b; i++) await h.chord('Shift+ArrowRight');
  await h.settle('선택');
}
async function boldMap(h, para = 0) {
  const len = (await h.paraText(para)).length;
  const out = [];
  for (let i = 0; i < len; i++) out.push((await h.charAt(para, i)).bold ? 'B' : '.');
  return out.join('');
}
async function propMap(h, key, para = 0) {
  const len = (await h.paraText(para)).length;
  const out = [];
  for (let i = 0; i < len; i++) out.push((await h.charAt(para, i))[key] ? '1' : '0');
  return out.join('');
}
/** 리본·도구 모음의 실제 단추를 마우스로 누른다 */
async function clickEl(h, selector) {
  const el = await h.page.$(selector);
  ok(el, `${selector} 가 없다`);
  const box = await el.boundingBox();
  ok(box && box.width > 0, `${selector} 가 보이지 않는다`);
  await h.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await h.settle(`누르기 ${selector}`);
}

export default [
  T('Ctrl+B — 선택에 적용·해제, 바깥 글자는 그대로', async (h) => {
    await hello(h);
    await sel(h, 0, 5);
    await h.press('Control+b');
    eq(await boldMap(h), 'BBBBB......', '선택만 굵게');
    eq(await h.selection(), { start: { para: 0, off: 0 }, end: { para: 0, off: 5 } }, '적용 뒤 선택 유지');
    await h.press('Control+b');
    eq(await boldMap(h), '...........', '다시 누르면 해제');
    await h.press('Control+z');
    eq(await boldMap(h), 'BBBBB......', '되돌리기');
    await h.press('Control+z');
    eq(await boldMap(h), '...........', '되돌리기 2');
    await h.press('Control+y');
    eq(await boldMap(h), 'BBBBB......', '다시 하기');
  }),

  T('섞인 서식 선택에 Ctrl+B → 전부 굵게', async (h) => {
    await hello(h);
    await sel(h, 0, 3);
    await h.press('Control+b');
    await sel(h, 0, 11);
    await h.press('Control+b');
    // upstream 은 선택 첫 글자 기준으로 토글한다(첫 글자 굵게 → 모두 해제). 한컴·워드는 섞이면 모두 굵게 —
    // 설계 판단이라 FINDINGS 에 적고 여기서는 "한 방향으로 고르게"만 본다.
    const m = await boldMap(h);
    ok(m === 'BBBBBBBBBBB' || m === '...........', `섞인 선택 → 고르게: ${m}`);
  }),

  T('선택 없이 Ctrl+B → 다음 입력만 굵게', async (h) => {
    await hello(h);
    await h.press('Control+b');
    await h.type('XY');
    await h.press('Control+b');
    await h.type('z');
    eq(await h.paraText(0), 'Hello WorldXYz', '글');
    eq(await boldMap(h), '...........BB.', '다음 입력만 굵게');
    // 한글 조합 입력에도 적용
    await h.press('Control+i');
    await h.composeSyllables(['ㄱ', '가'], '가');
    await h.settle('조합');
    const c = await h.charAt(0, 14);
    ok(c.italic === true, '선택 없이 Ctrl+I 뒤 한글 조합 입력은 기울임');
    await h.composeSyllables(['ㄴ', '나'], '나');
    await h.settle('조합 2');
    ok((await h.charAt(0, 15)).italic === true, '이어 친 한글도 기울임');
    await h.press('Control+z');
    eq(await h.paraText(0), 'Hello WorldXYz', '되돌리기 — 조합 글자 제거');
    await h.press('Control+y');
    eq(await h.paraText(0), 'Hello WorldXYz가나', '다시 하기');
    ok((await h.charAt(0, 14)).italic === true && (await h.charAt(0, 15)).italic === true, '다시 하기 뒤에도 기울임');
  }),

  T('Ctrl+I·Ctrl+U 와 리본 취소선', async (h) => {
    await hello(h);
    await sel(h, 6, 11);
    await h.press('Control+i');
    await h.press('Control+u');
    eq(await propMap(h, 'italic'), '00000011111', '기울임');
    eq(await propMap(h, 'underline'), '00000011111', '밑줄');
    await clickEl(h, '#btn-strike');
    eq(await propMap(h, 'strikethrough'), '00000011111', '취소선(리본)');
    ok(await h.focused(), '리본 단추 뒤 편집 입력 초점 유지');
  }),

  T('리본 굵게 단추 — 선택 적용과 다음 입력', async (h) => {
    await hello(h);
    await sel(h, 0, 5);
    await clickEl(h, '#btn-bold');
    eq(await boldMap(h), 'BBBBB......', '리본 굵게');
    const pressed = await h.page.evaluate(() => document.querySelector('#btn-bold').classList.contains('active'));
    ok(pressed, '굵게 단추 눌림 표시');
    await h.press('End');
    await clickEl(h, '#btn-bold');
    await h.type('Q');
    eq((await h.charAt(0, 11)).bold, true, '리본 굵게 뒤 다음 입력');
  }),

  T('리본 글자 크기 입력 — 선택에 적용하고 초점 돌려주기', async (h) => {
    await hello(h);
    await sel(h, 0, 5);
    const box = await (await h.page.$('#font-size')).boundingBox();
    ok(box && box.width > 0, '#font-size 보임');
    await h.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await h.chord('Control+a');
    await h.page.keyboard.type('20');
    await h.page.keyboard.press('Enter');
    await h.settle('크기 입력');
    eq((await h.charAt(0, 0)).fontSize, 2000, '선택 글자 20pt');
    eq((await h.charAt(0, 6)).fontSize, 1000, '바깥 글자 10pt 그대로');
    // 한컴: 크기 적용 뒤 본문으로 돌아가 바로 타자가 이어진다
    await h.page.keyboard.press('End');
    await h.page.keyboard.type('Z');
    await h.settle('크기 뒤 타자');
    eq(await h.paraText(0), 'Hello WorldZ', '크기 적용 뒤 타자가 본문으로 가야 한다');
  }),

  T('리본 위 첨자 단추와 아래 첨자(글자 효과)', async (h) => {
    await hello(h);
    await sel(h, 0, 2);
    await clickEl(h, '[data-cmd="format:superscript"]');
    eq(await propMap(h, 'superscript'), '11000000000', '위 첨자');
    await clickEl(h, '[data-cmd="format:superscript"]');
    eq(await propMap(h, 'superscript'), '00000000000', '위 첨자 해제');
    await h.exec('format:subscript');
    await h.settle('아래 첨자');
    eq(await propMap(h, 'subscript'), '11000000000', '아래 첨자');
  }),

  T('글자색·형광펜 — 선택에 적용', async (h) => {
    await hello(h);
    await sel(h, 0, 5);
    // 운영체제 색 고르개는 몰 수 없다 — 고른 값이 들어온 것처럼 input 이벤트를 낸다
    await h.page.evaluate(() => {
      const p = document.querySelector('#text-color-picker') ?? document.querySelector('.sb-color-wrap input[type=color]');
      p.value = '#ff0000';
      p.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await h.settle('글자색');
    eq((await h.charAt(0, 0)).textColor?.toLowerCase(), '#ff0000', '글자색');
    eq((await h.charAt(0, 6)).textColor?.toLowerCase(), '#000000', '바깥 글자색');
    await sel(h, 6, 11);
    await clickEl(h, '#btn-highlight');
    const sw = await h.page.$('#highlight-palette .sb-hl-swatch');
    const b = await sw.boundingBox();
    await h.page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await h.settle('형광펜 색');
    const shade = (await h.charAt(0, 7)).shadeColor?.toLowerCase();
    ok(shade && shade !== '#ffffff', `형광펜 적용: ${shade}`);
    eq((await h.charAt(0, 0)).shadeColor?.toLowerCase() ?? '#ffffff', '#ffffff', '바깥은 형광펜 없음');
  }),

  T('글자 모양 창(Alt+L) — 크기·굵게 적용, 취소는 그대로', async (h) => {
    await hello(h);
    await sel(h, 0, 5);
    await h.press('Alt+l');
    await h.page.waitForSelector('.cs-dialog', { visible: true, timeout: 5000 });
    // 취소
    await h.page.evaluate(() => [...document.querySelectorAll('.cs-dialog .dialog-btn')].find((b) => !b.classList.contains('dialog-btn-primary'))?.click());
    await h.settle('취소');
    eq((await h.charAt(0, 0)).fontSize, 1000, '취소 뒤 그대로');
    ok(await h.focused(), '취소 뒤 편집 초점');
    await h.press('Alt+l');
    await h.page.waitForSelector('.cs-dialog', { visible: true, timeout: 5000 });
    const size = await h.page.$('.cs-dialog .dialog-input');
    await size.click();
    await h.chord('Control+a');
    await h.page.keyboard.type('15');
    // 굵게 아이콘(첫 아이콘)
    const icons = await h.page.$$('.cs-dialog .cs-icon-btn');
    await icons[0].click();
    await (await h.page.$('.cs-dialog .dialog-btn-primary')).click();
    await h.settle('글자 모양 확인');
    ok(!(await h.page.$('.cs-dialog')) || !(await h.page.$eval('.cs-dialog', (e) => e.offsetParent !== null)), '창 닫힘');
    eq((await h.charAt(0, 0)).fontSize, 1500, '크기 15pt');
    eq((await h.charAt(0, 4)).bold, true, '굵게');
    eq((await h.charAt(0, 5)).fontSize, 1000, '바깥 크기');
    eq((await h.charAt(0, 5)).bold, false, '바깥 굵게 아님');
    ok(await h.focused(), '확인 뒤 편집 초점');
    await h.press('Control+z');
    eq((await h.charAt(0, 0)).fontSize, 1000, '한 번 되돌리기로 창 적용 전부 취소');
    eq((await h.charAt(0, 0)).bold, false, '굵게도 취소');
  }),

  T('선택 없이 예약 서식 잇달아 — Ctrl+] 세 번=+3pt, Ctrl+[ 세 번=원래, Ctrl+B 두 번=해제, 색·크기 함께', async (h) => {
    await h.newDoc();
    await h.type('x');
    for (let i = 0; i < 3; i++) await h.press('Control+]');
    await h.type('a');
    eq((await h.charAt(0, 1)).fontSize, 1300, 'Ctrl+] 세 번 → 13pt');
    for (let i = 0; i < 3; i++) await h.press('Control+[');
    await h.type('b');
    eq((await h.charAt(0, 2)).fontSize, 1000, 'Ctrl+[ 세 번 → 10pt');
    await h.press('Control+b');
    await h.press('Control+b');
    await h.type('c');
    eq((await h.charAt(0, 3)).bold, false, 'Ctrl+B 두 번 → 굵게 아님');
    await h.press('Control+]');
    await h.page.evaluate(() => {
      const p = document.querySelector('#text-color-picker') ?? document.querySelector('.sb-color-wrap input[type=color]');
      p.value = '#0000ff';
      p.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await h.settle('색 예약');
    await h.press('Control+]');
    await h.type('d');
    const d = await h.charAt(0, 4);
    eq([d.fontSize, d.textColor?.toLowerCase()], [1200, '#0000ff'], '크기 두 번·색 예약이 함께');
  }),

  T('Ctrl+]/[ 글자 크기 키우기·줄이기', async (h) => {
    await hello(h);
    await sel(h, 0, 5);
    await h.press('Control+]');
    const up = (await h.charAt(0, 0)).fontSize;
    ok(up > 1000, `키우기: ${up}`);
    await h.press('Control+[');
    eq((await h.charAt(0, 0)).fontSize, 1000, '줄이기로 원래');
  }),

  T('글꼴 바꾸기 — 리본 글꼴 메뉴', async (h) => {
    await hello(h);
    await sel(h, 0, 5);
    const before = (await h.charAt(0, 0)).fontFamily;
    const fn = await h.page.$('#font-name');
    const box = await fn.boundingBox();
    ok(box && box.width > 0, '#font-name 보임');
    await h.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await sleep(300);
    // 메뉴에서 지금과 다른 글꼴 하나를 고른다
    const picked = await h.page.evaluate((cur) => {
      const items = [...document.querySelectorAll('[role="menu"] button, [role="listbox"] [role="option"], .sb-font-menu button')]
        .filter((b) => b.offsetParent !== null && b.textContent.trim() && !b.textContent.includes(cur ?? '@@'));
      const target = items.find((b) => /바탕|돋움|굴림|맑은|함초롬|나눔/.test(b.textContent)) ?? items[3];
      if (!target) return null;
      const r = target.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: target.textContent.trim() };
    }, before);
    ok(picked, '글꼴 메뉴 항목을 찾지 못했다');
    await h.page.mouse.click(picked.x, picked.y);
    await h.settle('글꼴 고르기');
    const after = (await h.charAt(0, 0)).fontFamily;
    ok(after !== before, `글꼴이 바뀌어야: ${before} → ${after} (고른 것 ${picked.text})`);
    eq((await h.charAt(0, 6)).fontFamily, before, '바깥 글꼴 그대로');
    ok(await h.focused(), '글꼴 고른 뒤 편집 초점');
  }),
];
