// 편집 오류 경계 — 명령 하나가 예외를 던져 문서 세션이 `blocked` 가 된 뒤 사용자가 겪는 것.
//
// 예외는 페이지에서 세션 WasmBridge 의 글 넣기 메서드를 한 번만 던지게 바꿔 끼워 일으킨다(armThrowOnce).
// 기대(한컴 기준 + 경계 취지): 문서 손상을 막으려 편집은 멈추되, ① 막히는 순간 무슨 일인지·무엇을 할 수 있는지
// 분명한 알림이 남고, ② 막힌 뒤 편집을 시도하면 조용히 무반응이 아니라 알림이 다시 눈에 띄고,
// ③ 저장·다른 이름으로 저장으로 작업물을 지킬 수 있고, ④ "다시 불러오기"로 지금 내용을 살린 채 편집을 이어 갈 수 있고,
// ⑤ 다른 탭 문서는 영향이 없다.
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openEditor } from '../lib/harness.mjs';
import {
  armThrowOnce, armedFired, blockedNotice, bodyText, boundaryState, Checks, clickInDocument, clickNoticeButton, key, newDoc,
  realErrors, shot, sleep, tabs, typeText, waitFor, waitTabCount, T, inPage, hasModal, clickModal, modalButtons,
} from './lib.mjs';

const INSERT_RE = '^(insertText|replaceBodyTextLocal|insertTextInCell)';

async function tmp(tag) { return fs.mkdtemp(path.join(os.tmpdir(), `doogle-e2e-guard-${tag}-`)); }

/** 저장한 파일을 새 탭으로 열어 본문 글을 읽는다(파일 고르기 — 손잡이가 없어 저장한 탭을 재사용하지 않는다). */
async function readSavedText(browser, url, file) {
  // 따로 연 화면에서 읽는다 — 같은 화면은 저장한 탭을 재사용하거나 깨끗한 빈 탭을 갈아 끼울 수 있다
  const other = await openEditor(browser, url);
  try {
    await other.openDocument(file);
    await waitFor(() => other.page.evaluate((n) => { const s = window.__docHub.focused; return !!s?.ready && s.wasm.fileName === n; }, path.basename(file)), 60_000, `${path.basename(file)} 가 열리지 않음`);
    return await bodyText(other);
  } finally { await other.close(); }
}

// 엔진이 글을 넣은 **뒤에** 던진다 — 문서가 바뀐 채 명령이 실패했으니 결과를 알 수 없다(막혀야 한다).
// 엔진을 부르기 전에 난 실패는 문서 지문으로 "그대로"임이 증명되면 막지 않는다(아래 "막힘 아님" 시험).
async function blockByTyping(ed) {
  const armed = await armThrowOnce(ed, INSERT_RE, { mutateFirst: true });
  if (!armed.length) throw new Error('글 넣기 메서드를 찾지 못했습니다');
  await typeText(ed, 'X');
  await waitFor(async () => (await boundaryState(ed)) !== 'recovering', 5000, '경계 판정이 끝나지 않음');
  if (!(await armedFired(ed))) throw new Error('주입한 예외가 일어나지 않았습니다(타자가 다른 길로 갔다)');
}

export default [
  T('막힘: 알림이 남고, 편집 시도는 조용히 죽지 않고, 다른 탭은 멀쩡하다', async ({ ed }) => {
    const c = new Checks();
    await newDoc(ed);
    await typeText(ed, 'abc');
    c.eq(await bodyText(ed), 'abc', '준비 글');
    c.ok(!(await blockedNotice(ed)), '막히기 전에는 막힘 알림이 보이면 안 된다');
    await blockByTyping(ed);
    const state = await boundaryState(ed);
    console.log(`      [관찰] 예외 뒤 경계 상태=${state}, 본문=${JSON.stringify(await bodyText(ed))}`);
    c.eq(state, 'blocked', '글 넣기 예외(엔진 상태 미상) 뒤 문서는 막혀야 한다(손상 방지 취지)');
    await ed.alive('막힌 뒤');
    const notice = await blockedNotice(ed);
    console.log(`      [관찰] 막힘 알림=${JSON.stringify(notice)}`);
    c.ok(notice, '막히는 순간 지속형 알림(.dg-edit-blocked)이 떠야 한다 — 8초 뒤 사라지는 토스트만으로는 부족');
    if (notice) {
      for (const b of ['저장', '다른 이름으로 저장', '다시 불러오기']) c.ok(notice.buttons.includes(b), `막힘 알림에 "${b}" 단추가 있어야 한다: ${JSON.stringify(notice.buttons)}`);
    }
    // 알림을 닫아도, 막힌 채 타자를 치면 알림이 다시 나와야 한다(조용한 무반응 금지)
    if (notice) await clickNoticeButton(ed, '닫기');
    c.ok(!(await blockedNotice(ed)), '닫기를 누르면 알림이 숨는다');
    await clickInDocument(ed, 300, 110);
    await typeText(ed, 'Y');
    const text2 = await bodyText(ed);
    console.log(`      [관찰] 막힌 뒤 타자 → 본문=${JSON.stringify(text2)}`);
    c.ok(!text2.includes('Y'), '막힌 문서에 글이 들어가면 안 된다(경계 취지)');
    c.ok(await blockedNotice(ed), '막힌 문서에 타자하면 알림이 다시 보여야 한다');
    await key(ed, 'Control+KeyZ');
    await sleep(200);
    console.log(`      [관찰] 막힌 뒤 Ctrl+Z → 본문=${JSON.stringify(await bodyText(ed))}, 상태=${await boundaryState(ed)}`);
    await ed.alive('막힌 뒤 Ctrl+Z');
    // 다른 탭 문서는 정상 편집
    await newDoc(ed);
    await typeText(ed, 'other');
    c.eq(await bodyText(ed), 'other', '다른 탭 문서 편집');
    c.eq(await boundaryState(ed), 'ready', '다른 탭 문서 경계 상태');
    c.ok(!(await blockedNotice(ed)), '다른 탭으로 가면 막힘 알림은 숨어야 한다');
    // 막힌 탭으로 돌아오면 다시 보인다
    const t = await tabs(ed);
    await ed.page.evaluate((id) => window.__docHub.focus(window.__docHub.byId(id)), t.sessions[0].id);
    await sleep(400);
    c.eq(await boundaryState(ed), 'blocked', '돌아온 탭은 여전히 막힘');
    c.ok(await blockedNotice(ed), '막힌 탭으로 돌아오면 알림이 다시 보여야 한다');
    const errs = realErrors(ed.takeConsoleErrors(), [/E2E 주입 예외/, /StudioCommandError/]);
    c.eq(errs, [], '콘솔 오류');
    await shot(ed, '막힘-알림');
    c.done();
  }),

  T('막힘: Ctrl+S·다른 이름으로 저장이 되고 저장본에 막히기 전 글이 그대로 있다', async ({ ed, desk, browser, url }) => {
    const c = new Checks();
    const dir = await tmp('save');
    await newDoc(ed);
    await typeText(ed, 'keepme');
    await blockByTyping(ed);
    c.eq(await boundaryState(ed), 'blocked', '막힘');
    const a = path.join(dir, 'a.hwp');
    desk.nextSave = a;
    await key(ed, 'Control+KeyS');
    await waitFor(async () => desk.writes().includes(a), 15_000, 'Ctrl+S 가 막힌 문서를 저장하지 않음').catch((e) => c.ok(false, e.message));
    await ed.alive('막힌 문서 저장');
    // 알림의 "다른 이름으로 저장"
    const b = path.join(dir, 'b.hwp');
    desk.nextSave = b;
    const notice = await blockedNotice(ed);
    if (notice) {
      await clickNoticeButton(ed, '다른 이름으로 저장');
      // 이름·형식을 묻는 창이 먼저 뜨면 사용자처럼 확인한다
      await waitFor(async () => desk.count('pick_save_file') > 1 || (await hasModal(ed)), 10_000, '다른 이름으로 저장을 눌렀는데 아무 일도 없음').catch((e) => c.ok(false, e.message));
      if (await hasModal(ed)) { console.log(`      [관찰] 다른 이름으로 저장 창: ${JSON.stringify(await modalButtons(ed))}`); await clickModal(ed, /^(저장|확인)$/); }
      await waitFor(async () => desk.writes().includes(b), 15_000, '알림의 다른 이름으로 저장이 쓰지 않음').catch((e) => c.ok(false, e.message));
    } else c.ok(false, '막힘 알림 없음');
    for (const f of [a, b]) {
      const ok = await fs.access(f).then(() => true, () => false);
      if (!ok) { c.ok(false, `저장본 없음: ${f}`); continue; }
      const text = await readSavedText(browser, url, f);
      c.ok(text.startsWith('keepme'), `저장본(${path.basename(f)})에 막히기 전 글이 있어야 한다: ${JSON.stringify(text)}`);
    }
    c.eq(realErrors(ed.takeConsoleErrors(), [/E2E 주입 예외/, /StudioCommandError/]), [], '콘솔 오류');
    c.done();
  }),

  T('막힘: 알림의 "다시 불러오기"로 지금 내용을 살린 채 편집을 이어 간다', async ({ ed }) => {
    const c = new Checks();
    await newDoc(ed);
    await typeText(ed, 'hello');
    await blockByTyping(ed);
    c.eq(await boundaryState(ed), 'blocked', '막힘');
    const before = await bodyText(ed);
    const sessionsBefore = (await tabs(ed)).sessions.length;
    if (!(await blockedNotice(ed))) { c.ok(false, '막힘 알림 없음'); c.done(); }
    await clickNoticeButton(ed, '다시 불러오기');
    // 경계 ready 는 불러오기 초반에 이미 참이 된다 — 끝은 띠가 사라지는 것으로 본다
    await waitFor(async () => (await boundaryState(ed)) === 'ready' && !(await blockedNotice(ed)), 20_000, '다시 불러오기가 끝나지 않음(막힘 또는 띠 남음)').catch((e) => c.ok(false, e.message));
    c.ok(await inPage(ed, (ih) => document.activeElement === ih.textarea), '다시 불러온 뒤 초점은 편집기에 있어야 한다');
    await ed.alive('다시 불러오기');
    c.eq((await tabs(ed)).sessions.length, sessionsBefore, '같은 탭에서 다시 불러와야 한다(탭이 늘면 안 됨)');
    c.eq(await bodyText(ed), before, '다시 불러온 글이 막히기 전과 같아야 한다');
    c.ok(!(await blockedNotice(ed)), '다시 불러오면 막힘 알림이 사라져야 한다');
    c.ok(await ed.page.evaluate(() => !!window.__docHub.focused?.documentState.isDirty()), '다시 불러온 문서는 저장 안 한 상태(dirty)로 남아야 한다');
    await inPage(ed, (ih) => ih.moveCursorTo?.({ sectionIndex: 0, paragraphIndex: 0, charOffset: 0 }));
    await clickInDocument(ed, 400, 110);
    await key(ed, 'End');
    await typeText(ed, 'Z');
    c.ok((await bodyText(ed)).endsWith('Z'), `다시 불러온 뒤 타자가 들어가야 한다: ${JSON.stringify(await bodyText(ed))}`);
    c.eq(realErrors(ed.takeConsoleErrors(), [/E2E 주입 예외/, /StudioCommandError/]), [], '콘솔 오류');
    c.done();
  }),

  T('막힘: 저장된 파일을 다시 불러온 뒤 Ctrl+S 는 묻지 않고 같은 파일에 쓴다', async ({ ed, desk, browser, url }) => {
    const c = new Checks();
    const dir = await tmp('reload');
    await newDoc(ed);
    await typeText(ed, 'first');
    const a = path.join(dir, 'a.hwp');
    desk.nextSave = a;
    await key(ed, 'Control+KeyS');
    await waitFor(async () => desk.writes().includes(a), 15_000, '첫 저장');
    await clickInDocument(ed, 400, 110);
    await key(ed, 'End');
    await typeText(ed, 'Z');
    await blockByTyping(ed);
    c.eq(await boundaryState(ed), 'blocked', '막힘');
    await clickNoticeButton(ed, '다시 불러오기');
    // 끝났다는 신호는 띠가 사라지는 것이다. 경계 상태는 새 문서 세대가 생기는 순간(불러오기 초반) 이미 ready 가 되므로
    // 그것만 기다리면 아직 불러오는 중(초점도 띠 단추)에 Ctrl+S 를 누르게 된다 — 종전 시험이 그 경합으로 흔들렸다.
    await waitFor(async () => (await boundaryState(ed)) === 'ready' && !(await blockedNotice(ed)), 20_000, '다시 불러오기가 끝나지 않음');
    c.ok(await inPage(ed, (ih) => document.activeElement === ih.textarea), '다시 불러온 뒤 초점은 편집기에 있어야 한다');
    c.ok(await ed.page.evaluate(() => !!window.__docHub.focused?.documentState.isDirty()), '저장 안 한 변경(Z)이 있으니 dirty');
    const picks = desk.count('pick_save_file');
    await key(ed, 'Control+KeyS');
    await waitFor(async () => desk.writes().filter((p) => p === a).length >= 2, 15_000, '다시 불러온 뒤 Ctrl+S 가 같은 파일에 쓰지 않음').catch((e) => c.ok(false, e.message));
    c.eq(desk.count('pick_save_file'), picks, '저장 대화상자를 다시 묻지 않는다');
    const text = await readSavedText(browser, url, a);
    c.ok(text.startsWith('firstZ'), `저장본: ${JSON.stringify(text)}`);
    c.done();
  }),

  T('막힘: 막힌 문서 탭 닫기(Ctrl+W)는 저장 여부를 묻고 닫히며, 남은 문서는 편집된다', async ({ ed }) => {
    const c = new Checks();
    await newDoc(ed);
    await typeText(ed, 'keep');
    await newDoc(ed);
    await typeText(ed, 'gone');
    await blockByTyping(ed);
    c.eq(await boundaryState(ed), 'blocked', '막힘');
    const before = (await tabs(ed)).sessions.length;
    await key(ed, 'Control+KeyW');
    await waitFor(() => hasModal(ed), 10_000, '저장 여부를 묻는 창이 뜨지 않음').catch((e) => c.ok(false, e.message));
    const btns = await modalButtons(ed);
    console.log(`      [관찰] 닫기 확인 창 단추=${JSON.stringify(btns)}`);
    if (await hasModal(ed)) await clickModal(ed, /저장 안 함|저장하지 않음/);
    await waitTabCount(ed, before - 1, 15_000).catch((e) => c.ok(false, e.message));
    await ed.alive('막힌 탭 닫기');
    c.ok(!(await blockedNotice(ed)), '막힌 탭을 닫으면 알림도 사라진다');
    await clickInDocument(ed, 300, 110);
    await key(ed, 'End');
    await typeText(ed, '!');
    c.ok((await bodyText(ed)).includes('keep!'), `남은 문서에 타자된다: ${JSON.stringify(await bodyText(ed))}`);
    c.done();
  }),

  T('막힘 아님: 엔진을 부르기 전에 실패한 글 넣기는 문서가 그대로임을 확인하고 계속 편집된다', async ({ ed }) => {
    // 스냅샷이 없는 명령(타자)이 실패해도, 한가할 때 떠 둔 문서 지문과 지금 지문이 같으면 문서는 바뀌지 않았다.
    const c = new Checks();
    await newDoc(ed);
    await typeText(ed, 'abc');
    await sleep(900); // 편집이 멎고 지문을 뜰 때까지(350ms + 여유)
    const armed = await armThrowOnce(ed, INSERT_RE);
    c.ok(armed.length > 0, '글 넣기 메서드를 찾았다');
    await typeText(ed, 'X');
    await waitFor(async () => (await boundaryState(ed)) !== 'recovering', 5000, '경계 판정이 끝나지 않음');
    c.ok(await armedFired(ed), '주입한 예외가 일어났다');
    const state = await boundaryState(ed);
    console.log(`      [관찰] 엔진 호출 전 예외 뒤 경계 상태=${state}, 본문=${JSON.stringify(await bodyText(ed))}`);
    c.eq(state, 'ready', '문서가 그대로임이 증명된 실패는 문서를 막지 않는다');
    c.ok(!(await blockedNotice(ed)), '막힘 알림 없음');
    c.eq(await bodyText(ed), 'abc', '실패한 타자는 들어가지 않았다');
    await ed.alive('증명된 실패 뒤');
    await typeText(ed, 'Q');
    c.eq(await bodyText(ed), 'abcQ', '같은 자리에서 계속 타자된다');
    await key(ed, 'Control+KeyZ');
    await sleep(200);
    c.ok(!(await bodyText(ed)).includes('Q'), `되돌리기도 그대로 된다: ${JSON.stringify(await bodyText(ed))}`);
    c.eq(realErrors(ed.takeConsoleErrors(), [/E2E 주입 예외/, /StudioCommandError/]), [], '콘솔 오류');
    c.done();
  }),

  T('막힘 아님: 스냅샷 명령이 엔진에서 실패하면 되돌려 놓고 계속 편집된다', async ({ ed }) => {
    // 스냅샷 명령(그림·개체 등)은 before 스냅샷으로 되돌린 뒤 확인을 통과하면 막지 않는다 — 기존 설계 확인
    const c = new Checks();
    await newDoc(ed);
    await typeText(ed, 'base');
    const r = await inPage(ed, (ih) => {
      try {
        ih.executeOperation({ kind: 'snapshot', operationType: 'e2eFail', operation: () => { throw new Error('E2E 주입 예외: snapshot'); } });
        return 'no-throw';
      } catch (e) { return e?.name ?? String(e); }
    });
    c.eq(r, 'StudioCommandError', '호출자는 실패를 받는다');
    await waitFor(async () => (await boundaryState(ed)) !== 'recovering', 15_000, '판정 끝');
    c.eq(await boundaryState(ed), 'ready', '되돌림이 확인된 실패는 문서를 막지 않는다');
    c.ok(!(await blockedNotice(ed)), '막힘 알림 없음');
    await typeText(ed, 'Q');
    c.ok((await bodyText(ed)).includes('Q'), '계속 타자된다');
    c.done();
  }),
];
