// 문단 서식: 정렬, 들여쓰기·내어쓰기, 줄 간격, 문단 간격, 글머리표·번호, 스타일, 문단 모양 창, 탭.
import { T, eq, ok, sleep } from './lib.mjs';

async function three(h) {
  await h.newDoc();
  await h.type('first paragraph');
  await h.press('Enter');
  await h.type('second paragraph');
  await h.press('Enter');
  await h.type('third paragraph');
}
async function clickEl(h, selector) {
  const el = await h.page.$(selector);
  ok(el, `${selector} 가 없다`);
  const box = await el.boundingBox();
  ok(box && box.width > 0, `${selector} 가 보이지 않는다`);
  await h.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await h.settle(`누르기 ${selector}`);
}
const align = async (h, p) => (await h.paraAt(p)).alignment;

export default [
  T('정렬 — 단축키와 리본, 여러 문단 선택', async (h) => {
    await three(h);
    const base = await align(h, 2);
    await h.press('Alt+Shift+c');
    eq(await align(h, 2), 'center', 'Alt+Shift+C 가운데');
    eq(await align(h, 1), base, '다른 문단 그대로');
    await clickEl(h, '#btn-align-right');
    eq(await align(h, 2), 'right', '리본 오른쪽');
    // 여러 문단 선택(첫 문단 가운데쯤 ~ 둘째 문단 가운데쯤)
    await h.press('Control+Home');
    await h.press('ArrowRight');
    await h.press('Shift+ArrowDown');
    await clickEl(h, '#btn-align-center');
    eq([await align(h, 0), await align(h, 1), await align(h, 2)], ['center', 'center', 'right'], '선택이 걸친 문단 모두');
    await h.press('Control+z');
    eq([await align(h, 0), await align(h, 1)], [base, base], '되돌리기');
    ok(await h.focused(), '편집 초점');
  }),

  T('줄 간격 — 리본 목록과 단축키', async (h) => {
    await three(h);
    const before = (await h.paraAt(2)).lineSpacing;
    await h.page.select('#linespacing-select', '200');
    await h.settle('줄 간격 200');
    eq((await h.paraAt(2)).lineSpacing, 200, '줄 간격 200%');
    eq((await h.paraAt(1)).lineSpacing, before, '다른 문단 그대로');
    await h.press('Alt+Shift+z');
    ok((await h.paraAt(2)).lineSpacing > 200, '줄 간격 늘림');
    await h.press('Alt+Shift+a');
    await h.press('Alt+Shift+a');
    ok((await h.paraAt(2)).lineSpacing < 200, '줄 간격 줄임');
    ok(await h.focused(), '편집 초점');
  }),

  T('글머리표·문단 번호 켜고 끄기', async (h) => {
    await three(h);
    await h.press('Control+Home');
    await h.press('Shift+ArrowDown');
    await clickEl(h, '#tb-numbering');
    const n0 = await h.paraAt(0); const n1 = await h.paraAt(1); const n2 = await h.paraAt(2);
    eq([n0.headType, n1.headType], ['Number', 'Number'], '번호 켜기');
    ok(n2.headType !== 'Number', '선택 밖 문단은 번호 없음');
    await clickEl(h, '#tb-numbering');
    eq([(await h.paraAt(0)).headType, (await h.paraAt(1)).headType], ['None', 'None'], '번호 끄기');
    await h.press('Control+End');
    await clickEl(h, '#tb-bullet');
    const cell = await h.page.waitForSelector('.bullet-popup button', { visible: true, timeout: 3000 });
    const b = await cell.boundingBox();
    await h.page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await h.settle('글머리표 고르기');
    eq((await h.paraAt(2)).headType, 'Bullet', '글머리표');
    // 글머리 문단 끝에서 Enter → 다음 문단도 글머리표
    await h.press('End');
    await h.press('Enter');
    await h.type('fourth');
    eq((await h.paraAt(3)).headType, 'Bullet', 'Enter 뒤 새 문단도 글머리표');
    // 빈 글머리 문단에서 Enter → 글머리표 해제(한컴은 빈 번호 문단 Enter 로 번호를 끈다)
    await h.press('Enter');
    await h.press('Control+z');
    await h.press('Control+z');
    eq((await h.texts()).length, 4, '되돌리기');
  }),

  T('수준 증가·감소(한 수준)', async (h) => {
    await three(h);
    await clickEl(h, '#tb-numbering');
    eq((await h.paraAt(2)).paraLevel ?? 0, 0, '번호 켠 뒤 1수준');
    // 한컴: 한 수준 감소(Ctrl+Num +) = 아래 수준(1. → 가.), 한 수준 증가(Ctrl+Num -) = 위 수준
    await clickEl(h, '[data-cmd="format:level-decrease"]');
    eq((await h.paraAt(2)).paraLevel, 1, '한 수준 감소 → 2수준');
    eq((await h.paraAt(2)).headType, 'Number', '번호 유지');
    await clickEl(h, '[data-cmd="format:level-decrease"]');
    eq((await h.paraAt(2)).paraLevel, 2, '한 수준 더 감소 → 3수준');
    await clickEl(h, '[data-cmd="format:level-increase"]');
    eq((await h.paraAt(2)).paraLevel, 1, '한 수준 증가 → 2수준');
    await h.press('Control+z');
    eq((await h.paraAt(2)).paraLevel, 2, '되돌리기');
    eq((await h.paraAt(1)).headType, 'None', '다른 문단 그대로');
    // 번호 없는 문단에서는 아무 일 없다
    await h.press('Control+Home');
    await clickEl(h, '[data-cmd="format:level-decrease"]');
    eq((await h.paraAt(0)).headType, 'None', '번호 없는 문단은 그대로');
  }),

  T('스타일 고르기 — 리본 스타일 목록', async (h) => {
    await three(h);
    const opts = await h.page.$$eval('#style-name option', (os) => os.map((o) => ({ v: o.value, t: o.textContent.trim() })));
    ok(opts.length > 2, `스타일 목록: ${opts.length}`);
    const target = opts.find((o) => /개요\s*1|Outline 1/.test(o.t)) ?? opts[2];
    const before = await h.page.evaluate(() => window.__tses().ih.getCurrentStyleId());
    await h.page.select('#style-name', target.v);
    await h.settle('스타일 적용');
    const after = await h.page.evaluate(() => window.__tses().ih.getCurrentStyleId());
    eq(after, Number(target.v), `스타일 ${target.t} 적용`);
    ok(after !== before, '스타일이 바뀌어야');
    ok(await h.focused(), '스타일 적용 뒤 편집 초점');
    await h.type('X');
    eq(await h.paraText(2), 'third paragraphX', '바로 타자 이어짐');
    await h.press('Control+z');
    await h.press('Control+z');
    eq(await h.page.evaluate(() => window.__tses().ih.getCurrentStyleId()), before, '되돌리기로 스타일 원래');
  }),

  T('문단 모양 창(Alt+T) — 왼쪽 여백·정렬 적용과 되돌리기', async (h) => {
    await three(h);
    const before = await h.paraAt(2);
    await h.press('Alt+t');
    await h.page.waitForSelector('.ps-dialog', { visible: true, timeout: 5000 });
    const inputs = await h.page.$$('.ps-dialog input[type=number], .ps-dialog .dialog-input');
    ok(inputs.length > 3, '문단 모양 입력칸');
    await inputs[0].click();
    await h.chord('Control+a');
    await h.page.keyboard.type('20');
    await (await h.page.$('.ps-dialog .dialog-btn-primary')).click();
    await h.settle('문단 모양 확인');
    const after = await h.paraAt(2);
    ok(after.marginLeft > (before.marginLeft ?? 0) + 20, `왼쪽 여백 20pt: ${before.marginLeft} → ${after.marginLeft}`);
    eq((await h.paraAt(1)).marginLeft, before.marginLeft, '다른 문단 그대로');
    ok(await h.focused(), '확인 뒤 편집 초점');
    await h.press('Control+z');
    eq((await h.paraAt(2)).marginLeft, before.marginLeft, '되돌리기');
  }),

  T('Tab 탭 문자와 문단 첫 줄 들여쓰기 유지(Enter 뒤 문단 모양 상속)', async (h) => {
    await h.newDoc();
    await h.press('Alt+Shift+c');
    await h.type('centered');
    await h.press('Enter');
    eq(await align(h, 1), 'center', 'Enter 로 만든 문단은 앞 문단 모양을 잇는다');
    await h.press('Tab');
    await h.type('x');
    eq(await h.paraText(1), '\tx', '탭');
  }),
];
