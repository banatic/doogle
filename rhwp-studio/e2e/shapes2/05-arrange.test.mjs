// 묶기/풀기, 순서 4종(맨 앞·앞·뒤·맨 뒤), 좌우·상하 뒤집기, 90° 회전 — 결과 기하·앞뒤 순서를 엔진에서 읽고, 되돌리기까지.
// 순서·묶기는 오른쪽 단추 차림표로, 회전·뒤집기는 화면에 단추가 없어 명령 팔레트(Ctrl+/)로 부른다.
import {
  T, withChecks, act, newBlank, typeText, pickShape, dragDrawPage, pageToClient, shapes, selected, shapeProps,
  contextCommand, paletteCommand, sleep, near, fmt, box, undo, redo, inPage, listControls, hwpxShapes, darkBox,
} from './lib.mjs';

const RA = { a: { x: 150, y: 200 }, b: { x: 300, y: 300 } };
const RB = { a: { x: 220, y: 240 }, b: { x: 360, y: 340 } };
const LC = { a: { x: 120, y: 400 }, b: { x: 360, y: 440 } };

async function three(ed, c) {
  await newBlank(ed);
  await typeText(ed, 'arr');
  await pickShape(ed, 'rectangle'); await act(ed, 'A', () => dragDrawPage(ed, 0, RA.a, RA.b), { c });
  await pickShape(ed, 'ellipse'); await act(ed, 'B', () => dragDrawPage(ed, 0, RB.a, RB.b), { c });
  await pickShape(ed, 'line'); await act(ed, 'C', () => dragDrawPage(ed, 0, LC.a, LC.b), { c });
  await body(ed);
}

async function body(ed) {
  const p = await pageToClient(ed, 0, 600, 135);
  await ed.page.mouse.click(p.x, p.y);
  await sleep(150);
}

/** 쪽 0 의 도형별 앞뒤 순서 값(그리는 차례: 큰 쪽이 앞). key: 'A'|'B'|'C' (자리로 가린다) */
async function zmap(ed) {
  const list = await inPage(ed, (ih, wasm) => wasm.getPageControlLayout(0).controls.filter((x) => ['shape', 'line', 'group'].includes(x.type) && !x.headerFooter)
    .map((x) => ({ x: x.x, y: x.y, w: x.w, h: x.h, z: x.zOrder, type: x.type, ppi: x.paraIdx, ci: x.controlIdx })));
  const m = {};
  for (const s of list) {
    if (near(s.x, 150, 3) && near(s.y, 200, 3)) m.A = s.z;
    else if (near(s.x, 220, 3) && near(s.y, 240, 3)) m.B = s.z;
    else if (near(s.x, 120, 3) && near(s.y, 400, 3)) m.C = s.z;
  }
  return m;
}

const pt = async (ed, r, fx = 0.15, fy = 0.15) => pageToClient(ed, 0, r.a.x + (r.b.x - r.a.x) * fx, r.a.y + (r.b.y - r.a.y) * fy);

async function arrange(ed, c, r, cmd, label, fx, fy) {
  const p = await pt(ed, r, fx, fy);
  await ed.page.mouse.click(p.x, p.y);
  await sleep(150);
  const res = await act(ed, label, () => contextCommand(ed, p, cmd), { c });
  c.ok(res?.ok, `${label}: 차림표에 ${cmd} 가 켜져 있어야 한다: ${res?.items ?? ''}`);
}

async function findShapeAt(ed, r) {
  return (await shapes(ed)).find((s) => near(s.x, Math.min(r.a.x, r.b.x), 3) && near(s.y, Math.min(r.a.y, r.b.y), 3)) ?? null;
}

export default [
  T('회전: 150×100 사각형을 90° 돌리면 화면에 100×150 으로 그려진다(픽셀) → 되돌리면 150×100', async ({ ed }) => withChecks(async (c) => {
    await newBlank(ed);
    await typeText(ed, 'rot');
    await pickShape(ed, 'rectangle');
    await act(ed, '사각형', () => dragDrawPage(ed, 0, { x: 200, y: 300 }, { x: 350, y: 400 }), { c });
    const ctr = await pageToClient(ed, 0, 275, 350);
    const clip = { x: ctr.x - 110, y: ctr.y - 110, w: 220, h: 220 };
    const away = await pageToClient(ed, 0, 600, 135);
    const pix = async (name) => { await ed.page.mouse.click(away.x, away.y); await sleep(200); return darkBox(ed, clip, { save: name }); };
    const d0 = await pix('rot-0');
    c.ok(d0 && near(d0.x2 - d0.x, 150, 3) && near(d0.y2 - d0.y, 100, 3), `돌리기 전 픽셀 상자 ${fmt(d0)}`);
    await ed.page.mouse.click(ctr.x, ctr.y); await sleep(200);
    const ok = await act(ed, '90° 회전', () => paletteCommand(ed, 'insert:rotate-cw'), { c });
    c.ok(ok, '팔레트 실행');
    const d1 = await pix('rot-90');
    c.ok(d1 && near(d1.x2 - d1.x, 100, 3) && near(d1.y2 - d1.y, 150, 3) && near((d1.x + d1.x2) / 2, ctr.x, 3) && near((d1.y + d1.y2) / 2, ctr.y, 3),
      `90° 돌린 뒤 픽셀 상자는 가운데 그대로 100×150: ${fmt(d1)} (가운데 ${fmt(ctr)})`);
    // 돌린 뒤 보이는 부분 중 처음 상자 밖(가운데에서 아래로 65px)을 누르면 골라져야 한다
    const low = { x: ctr.x, y: ctr.y + 65 };
    await ed.page.mouse.click(low.x, low.y); await sleep(200);
    c.ok(!!(await selected(ed)), `돌린 사각형의 보이는 아래쪽 끝(처음 상자 밖)을 누르면 골라져야 한다 — 배치 상자 ${fmt(box((await shapes(ed))[0]))}`);
    await act(ed, 'Ctrl+Z', async () => { await ed.page.mouse.click(ctr.x, ctr.y); await sleep(150); await undo(ed); }, { c });
    const d2 = await pix('rot-undo');
    c.ok(d2 && near(d2.x2 - d2.x, 150, 3) && near(d2.y2 - d2.y, 100, 3), `되돌리면 150×100: ${fmt(d2)}`);
  })),

  T('순서: 사각형 맨 앞으로·맨 뒤로·앞으로·뒤로 → 되돌리기', async ({ ed }) => withChecks(async (c) => {
    await three(ed, c);
    const z0 = await zmap(ed);
    c.ok(z0.A < z0.B, `처음엔 나중에 그린 B 가 앞: ${fmt(z0)}`);
    await arrange(ed, c, RA, 'insert:arrange-front', 'A 맨 앞으로');
    const z1 = await zmap(ed);
    c.ok(z1.A > z1.B && z1.A > z1.C, `A 가 맨 앞이어야 한다: ${fmt(z1)}`);
    await act(ed, 'Ctrl+Z', () => undo(ed), { c });
    c.eq(await zmap(ed), z0, '되돌리면 처음 순서');
    await act(ed, 'Ctrl+Y', () => redo(ed), { c });
    c.eq(await zmap(ed), z1, '다시 하기');
    await arrange(ed, c, RA, 'insert:arrange-back', 'A 맨 뒤로');
    const z2 = await zmap(ed);
    c.ok(z2.A < z2.B && z2.A < z2.C, `A 가 맨 뒤여야 한다: ${fmt(z2)}`);
    await arrange(ed, c, RA, 'insert:arrange-forward', 'A 앞으로');
    const z3 = await zmap(ed);
    c.ok(z3.A > Math.min(z3.B, z3.C) && z3.A < Math.max(z3.B, z3.C), `A 가 한 칸 앞(가운데)이어야 한다: ${fmt(z3)}`);
    await arrange(ed, c, RA, 'insert:arrange-backward', 'A 뒤로');
    const z4 = await zmap(ed);
    c.ok(z4.A < z4.B && z4.A < z4.C, `A 가 한 칸 뒤(맨 뒤)여야 한다: ${fmt(z4)}`);
    for (let i = 0; i < 3; i++) await act(ed, 'Ctrl+Z', () => undo(ed), { c });
    c.eq(await zmap(ed), z1, '세 번 되돌리면 맨 앞으로 뒤 순서');
  })),

  T('순서: 직선 맨 뒤로·맨 앞으로(한컴은 선도 순서를 바꾼다)', async ({ ed }) => withChecks(async (c) => {
    await three(ed, c);
    const z0 = await zmap(ed);
    // 선 위의 한 점(30% 지점)
    await arrange(ed, c, LC, 'insert:arrange-back', 'C 맨 뒤로', 0.3, 0.3);
    const z1 = await zmap(ed);
    c.ok(z1.C < z1.A && z1.C < z1.B, `직선 C 가 맨 뒤로 가야 한다: ${fmt(z0)} → ${fmt(z1)}`);
  })),

  T('묶기·풀기: 사각형+타원 묶기 → 상자 = 합친 상자 → 되돌리기/다시 하기 → 풀기 → 되돌리기', async ({ ed }) => withChecks(async (c) => {
    await three(ed, c);
    const a0 = await findShapeAt(ed, RA); const b0 = await findShapeAt(ed, RB);
    const pa = await pt(ed, RA); const pb = await pt(ed, RB, 0.85, 0.5);
    await ed.page.mouse.click(pa.x, pa.y); await sleep(150);
    await ed.page.keyboard.down('Shift'); await ed.page.mouse.click(pb.x, pb.y); await ed.page.keyboard.up('Shift'); await sleep(200);
    c.eq((await selected(ed))?.count, 2, 'Shift+누르기로 둘 고르기');
    const r = await act(ed, '묶기', () => contextCommand(ed, pb, 'insert:group-shapes'), { c });
    c.ok(r?.ok, `차림표에 개체 묶기: ${r?.items ?? ''}`);
    const groups = (await listControls(ed)).filter((x) => x.type === 'group');
    c.eq(groups.length, 1, '묶음 1개');
    const g = groups[0];
    const union = { x: 150, y: 200, w: 210, h: 140 };
    c.ok(g && near(g.x, union.x, 3) && near(g.y, union.y, 3) && near(g.w, union.w, 3) && near(g.h, union.h, 3), `묶음 상자 ${fmt(box(g))} 기대 ${fmt(union)}`);
    c.eq((await selected(ed))?.ref?.type, 'group', '묶은 뒤 묶음이 골라져 있다');
    const nodes = await hwpxShapes(ed);
    const gn = nodes.find((n) => n.kind === 'group');
    c.eq(gn?.children?.map((x) => x.kind), ['rectangle', 'ellipse'], '묶음 안 종류(차례)');
    await act(ed, 'Ctrl+Z', () => undo(ed), { c });
    const a1 = await findShapeAt(ed, RA); const b1 = await findShapeAt(ed, RB);
    c.ok(a1 && b1 && (await listControls(ed)).every((x) => x.type !== 'group'), '되돌리면 묶음이 풀린 두 도형');
    c.ok(a1 && near(a1.w, a0.w, 1) && b1 && near(b1.w, b0.w, 1), '되돌린 뒤 크기 그대로');
    await act(ed, 'Ctrl+Y', () => redo(ed), { c });
    const g2 = (await listControls(ed)).find((x) => x.type === 'group');
    c.ok(!!g2, '다시 하기로 묶음');
    if (g2) {
      const gp = await pageToClient(ed, 0, g2.x + 10, g2.y + 10);
      await ed.page.mouse.click(gp.x, gp.y); await sleep(200);
      const u = await act(ed, '풀기', () => contextCommand(ed, gp, 'insert:ungroup-shapes'), { c });
      c.ok(u?.ok, `차림표에 개체 풀기: ${u?.items ?? ''}`);
      const a2 = await findShapeAt(ed, RA); const b2 = await findShapeAt(ed, RB);
      c.ok(a2 && b2 && near(a2.w, a0.w, 1.5) && near(a2.h, a0.h, 1.5) && near(b2.w, b0.w, 1.5) && near(b2.h, b0.h, 1.5),
        `풀면 처음 두 도형 자리·크기: A ${fmt(box(a2))}/${fmt(box(a0))} B ${fmt(box(b2))}/${fmt(box(b0))}`);
      await act(ed, 'Ctrl+Z', () => undo(ed), { c });
      c.ok((await listControls(ed)).some((x) => x.type === 'group'), '풀기를 되돌리면 다시 묶음');
    }
  })),

  ...[['insert:flip-horz', 'horzFlip'], ['insert:flip-vert', 'vertFlip'], ['insert:rotate-cw', 'rotationAngle', 90], ['insert:rotate-ccw', 'rotationAngle', -90]].flatMap(([cmd, key, ang]) =>
    [['사각형', RA, 0.15, 0.15], ['직선', LC, 0.3, 0.3], ['묶음', null]].map(([what, r, fx, fy]) => T(`뒤집기·회전: ${what} ${cmd} → 되돌리기`, async ({ ed }) => withChecks(async (c) => {
      await three(ed, c);
      let target;
      if (r) {
        const p = await pt(ed, r, fx, fy);
        await ed.page.mouse.click(p.x, p.y); await sleep(200);
        target = await findShapeAt(ed, r);
      } else {
        const pa = await pt(ed, RA); const pb = await pt(ed, RB, 0.85, 0.5);
        await ed.page.mouse.click(pa.x, pa.y); await sleep(150);
        await ed.page.keyboard.down('Shift'); await ed.page.mouse.click(pb.x, pb.y); await ed.page.keyboard.up('Shift'); await sleep(200);
        await contextCommand(ed, pb, 'insert:group-shapes');
        target = (await listControls(ed)).find((x) => x.type === 'group');
      }
      c.ok(!!(await selected(ed)), `${what} 이 골라져 있어야 한다`);
      if (!target) { c.fails.push(`${what} 을 찾지 못했다`); return; }
      const before = await shapeProps(ed, target);
      const box0 = box(target);
      const opened = await act(ed, `${what} ${cmd}`, () => paletteCommand(ed, cmd), { c });
      c.ok(opened, `명령 팔레트(Ctrl+/)에서 ${cmd} 를 찾아 실행할 수 있어야 한다`);
      const after = await shapeProps(ed, target);
      const want = ang !== undefined ? (Number(before[key] ?? 0) + ang + 360) % 360 : !before[key];
      const got = ang !== undefined ? (Number(after[key] ?? 0) + 360) % 360 : after[key];
      c.eq(got, want, `${what} ${cmd}: ${key} ${fmt(before[key])} → ${fmt(after[key])}`);
      const t1 = (await listControls(ed)).find((x) => x.ppi === target.ppi && x.ci === target.ci);
      if (ang === undefined) {
        c.ok(t1 && near(t1.x, box0.x, 1) && near(t1.w, box0.w, 1), `${what} 뒤집기는 자리·크기를 바꾸지 않는다: ${fmt(box(t1))}`);
      }
      await act(ed, 'Ctrl+Z', () => undo(ed), { c });
      const back = await shapeProps(ed, target);
      c.eq(back[key] ?? 0, before[key] ?? 0, `${what} ${cmd} 되돌리기`);
    }))),
  ),
];
