// 첨부 → 도구 호출 길. 사이드바 '+' 로 파일을 올리고(실제 화면 길), 대본 에이전트가 read_attachment 로 읽어 문서에 쓴다.
//  1) 그림 첨부 → read_attachment {image:0} 이 돌려준 그림 → insert_image → 문서에 그림이 하나 는다(되돌리기 포함)
//  2) hwp·docx·xlsx 첨부 → 글을 읽어 표/문단으로 넣는다
//  3) 첨부가 없는 이름·범위 밖 그림 번호 → 깔끔한 오류, 문서 그대로
import { assert, F, FIXTURES, noErrors, startEnv } from './lib.mjs';
import path from 'node:path';

const A = (n) => path.join(FIXTURES, 'attach', n);

async function objectCount(s) {
  const r = await s.tool('get_page_geometry', { pageIndex: 0, include: ['objects'] });
  assert.ok(r.ok, JSON.stringify(r.error));
  return (r.result.objects ?? []).filter((o) => /pic|image|그림/i.test(String(o.type ?? o.kind ?? ''))).length;
}

export default async function test() {
  const env = await startEnv();
  try {
    const s = await env.session();
    await s.openDocument(F('table-001.hwp'));
    const before = await s.snapshot();
    const pics0 = await objectCount(s);

    // 1) 그림
    await s.attach([A('직인.png')]);
    const seen = {};
    s.agent.script = async ({ call, rev, say }) => {
      const list = await call('list_attachments', {});
      seen.list = list;
      const img = await call('read_attachment', { name: '직인.png', image: 0 });
      seen.img = img.ok ? { mime: img.result.image?.mimeType, len: img.result.image?.base64?.length, w: img.result.width, h: img.result.height } : img.error;
      if (!img.ok) throw new Error(JSON.stringify(img.error));
      const ext = /jpe?g/.test(img.result.image.mimeType) ? 'jpg' : 'png';
      seen.raw = img.result.image.base64; seen.ext = ext;
      seen.ins = await call('insert_image', { expectedRevision: await rev(), sectionIdx: 0, paraIdx: 0, charOffset: 0, imageBase64: img.result.image.base64, extension: ext, widthMm: 25 });
      seen.missing = await call('read_attachment', { name: '없는 파일.png' });
      seen.badImage = await call('read_attachment', { name: '직인.png', image: 3 });
      say('직인을 넣었습니다.');
    };
    const t1 = await s.send('붙인 직인을 문서 맨 앞에 넣어 줘');
    assert.equal(t1.error, null, JSON.stringify(t1.error));
    assert.ok(seen.ins?.ok, `insert_image(첨부 그림): ${JSON.stringify(seen.ins?.error ?? seen.img)}`);
    assert.equal(seen.missing.ok, false);
    assert.equal(seen.badImage.error?.code, 'IMAGE_OUT_OF_RANGE');
    assert.equal(await objectCount(s), pics0 + 1, '그림이 문서에 들어가지 않았다');
    // 기본은 글자처럼(inline) — 넣은 문단 자리에, 본문 여백 안에 있어야 한다(종이 왼쪽 위 구석이면 결함)
    {
      const geo = await s.tool('get_page_geometry', { pageIndex: 0, include: ['objects'] });
      const img = (geo.result.objects ?? []).find((o) => o.type === 'image');
      const page = await s.page.evaluate(() => JSON.parse((window.__wasm.doc ?? window.__wasm).getPageInfo(0)));
      const leftMm = page.marginLeft * 25.4 / 96;
      assert.ok(img && img.boxMm.x >= leftMm - 1 && img.boxMm.y > 5, `넣은 그림이 본문 밖(종이 구석)에 있다: ${JSON.stringify(img)}`);
      const at = seen.ins.result;
      const props = await s.page.evaluate((p, c) => JSON.parse((window.__wasm.doc ?? window.__wasm).getPictureProperties(0, p, c)), at.paraIdx, at.controlIdx);
      assert.equal(props.treatAsChar, true, `기본 넣기가 글자처럼 취급이 아니다: ${JSON.stringify(props).slice(0, 200)}`);
    }
    // 표 칸에 넣으면 그 칸 안에 들어간다
    {
      const cellIns = await s.w('insert_image', { sectionIdx: 0, paraIdx: 0, charOffset: 0, cell: { paraIdx: 1, controlIdx: 0, cellIdx: 9 }, imageBase64: seen.raw, extension: seen.ext, widthMm: 8 });
      assert.ok(cellIns.ok, JSON.stringify(cellIns.error));
      const geo = await s.tool('get_page_geometry', { pageIndex: 0, include: ['objects'] });
      const inCell = (geo.result.objects ?? []).find((o) => o.type === 'image' && o.cell?.cellIdx === 9);
      assert.ok(inCell, `칸에 넣은 그림이 칸 안에 없다: ${JSON.stringify((geo.result.objects ?? []).filter((o) => o.type === 'image'))}`);
      const u = await s.w('undo', {});
      assert.ok(u.ok, JSON.stringify(u.error));
    }
    // 붙인 그림을 이름으로 넣는다 — 모델이 base64 를 옮겨 적지 않고 허브가 첨부 저장소에서 꺼낸다
    {
      const n0 = await objectCount(s);
      const named = {};
      s.agent.script = async ({ call, rev, say }) => {
        named.ins = await call('insert_image', { expectedRevision: await rev(), sectionIdx: 0, paraIdx: 0, charOffset: 0, attachment: '직인.png', widthMm: 20 });
        named.none = await call('insert_image', { expectedRevision: await rev(), sectionIdx: 0, paraIdx: 0, charOffset: 0, attachment: '없는 파일.png' });
        named.both = await call('insert_image', { expectedRevision: await rev(), sectionIdx: 0, paraIdx: 0, charOffset: 0, attachment: '직인.png', imageBase64: seen.raw, extension: seen.ext });
        say('직인을 한 번 더 넣었습니다.');
      };
      const t = await s.send('붙인 직인을 이름으로 한 번 더 넣어 줘');
      assert.equal(t.error, null, JSON.stringify(t.error));
      assert.ok(named.ins?.ok, `insert_image {attachment}: ${JSON.stringify(named.ins?.error)}`);
      assert.equal(named.none?.ok, false, '없는 첨부 이름은 오류여야 한다');
      assert.equal(named.both?.ok, false, '원본을 둘 주면 오류여야 한다');
      assert.equal(await objectCount(s), n0 + 1, '이름으로 넣은 그림이 문서에 하나 늘어야 한다');
      const props = await s.page.evaluate((p, c) => JSON.parse((window.__wasm.doc ?? window.__wasm).getPictureProperties(0, p, c)), named.ins.result.paraIdx, named.ins.result.controlIdx);
      assert.equal(props.treatAsChar, true, `이름으로 넣은 그림도 기본은 글자처럼 취급: ${JSON.stringify(props).slice(0, 200)}`);
      // 대화 밖(화면에서 바로 부른 도구)에서는 첨부를 알 수 없다
      const outside = await s.w('insert_image', { sectionIdx: 0, paraIdx: 0, charOffset: 0, attachment: '직인.png' });
      assert.equal(outside.ok, false, '대화 밖 호출은 첨부 이름을 쓸 수 없다');
      // 되돌리기는 그 대화의 편집만 되돌린다 — 대화 안에서 부른다
      s.agent.script = async ({ call, rev, say }) => {
        named.undo = await call('undo', { expectedRevision: await rev() });
        say('되돌렸습니다.');
      };
      const t2 = await s.send('방금 넣은 직인은 빼 줘');
      assert.equal(t2.error, null, JSON.stringify(t2.error));
      assert.ok(named.undo?.ok, JSON.stringify(named.undo?.error));
      assert.equal(await objectCount(s), n0, '되돌리면 그림이 빠진다');
    }
    await s.alive('첨부 그림 넣기');
    noErrors(s, '첨부 그림 넣기');

    // 2) hwp · docx · xlsx 의 글을 읽어 쓴다
    await s.attach([A('운영계획.docx'), A('예산.xlsx')]);
    const got = {};
    s.agent.script = async ({ call, write, say }) => {
      const doc = await call('read_attachment', { name: '운영계획.docx', maxChars: 2000 });
      const xls = await call('read_attachment', { name: '예산.xlsx', maxChars: 2000 });
      got.doc = doc.ok ? doc.result.text?.slice(0, 200) : doc.error;
      got.xls = xls.ok ? xls.result.text?.slice(0, 200) : xls.error;
      if (!doc.ok || !xls.ok) throw new Error('read_attachment 실패');
      const firstLine = String(doc.result.text).split('\n').find((l) => l.trim()) ?? '';
      await write('insert_paragraphs', { sectionIdx: 0, paraIdx: 2, where: 'after', paragraphs: [firstLine.slice(0, 60)] });
      const rows = String(xls.result.text).split('\n').filter((l) => l.startsWith('|')).slice(0, 3)
        .map((l) => l.split('|').slice(1, -1).map((c) => c.trim()).slice(0, 3));
      if (rows.length) await write('create_table', { sectionIdx: 0, paraIdx: 3, charOffset: 0, cells: rows });
      say('넣었습니다.');
    };
    const t2 = await s.send('붙인 파일 내용으로 채워 줘');
    assert.equal(t2.error, null, `${JSON.stringify(t2.error)} · ${JSON.stringify(got)}`);
    const st = await s.structure();
    assert.ok(st.split('\n').some((l) => /^s0 p3 /.test(l)), st.slice(0, 600));
    noErrors(s, '첨부 글 넣기');

    // 3) 지점으로 첨부 전 상태로 — 그림·표가 모두 빠진다
    const originId = await s.page.evaluate(() => window.__doogleRuntime.history.nodes().find((n) => n.kind === 'origin')?.id);
    await s.page.evaluate(() => document.querySelector('button[aria-label="문서 갈래"]').click());
    await s.page.evaluate((id) => document.querySelector(`.dg-branch-row[data-id="${id}"]`).click(), originId);
    await new Promise((r) => setTimeout(r, 800));
    assert.equal((await s.snapshot()).text, before.text, '처음 상태로 돌아가지 않았다');
    assert.equal(await objectCount(s), pics0);
    noErrors(s, '첨부 편집 되돌리기');
  } finally { await env.close(); }
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  test().then(() => console.log('PASS attach'), (e) => { console.error(e.stack ?? e.message); process.exit(1); });
}
