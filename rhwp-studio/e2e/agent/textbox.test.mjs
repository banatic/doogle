// 글상자 읽기 — get_structure 가 글상자 안의 글과 그 주소를 보여 주고, 그 주소로 글 도구가 쓴다.
import { assert, F, noErrors, startEnv } from './lib.mjs';

const BOX_LINE = /textbox c\d+ · cell/;

export default async function test() {
  const env = await startEnv();
  try {
    const s = await env.session();
    await s.openDocument(F('table-001.hwp'));

    const before = await s.structure();
    assert.ok(!BOX_LINE.test(before), '글상자가 없는 문서에는 textbox 줄이 없다');

    const box = await s.w('insert_shape', { sectionIdx: 0, paraIdx: 0, charOffset: 0, shape: 'textBox', widthMm: 60, heightMm: 20 });
    assert.ok(box.ok, JSON.stringify(box.error));
    const cell = box.result.cell;
    assert.ok(cell && cell.cellIdx === 0, `textBox 는 cell 주소를 돌려준다: ${JSON.stringify(box.result)}`);
    const put = await s.w('insert_text', { sectionIdx: 0, paraIdx: 0, charOffset: 0, cell, text: '글상자 안의 글' });
    assert.ok(put.ok, JSON.stringify(put.error));

    // 글이 없는 도형은 글상자로 보이지 않는다
    const rect = await s.w('insert_shape', { sectionIdx: 0, paraIdx: 0, charOffset: 0, shape: 'rectangle', widthMm: 30, heightMm: 10 });
    assert.ok(rect.ok, JSON.stringify(rect.error));

    const text = await s.structure();
    const lines = text.split('\n');
    console.log(`      [관찰] ${JSON.stringify(lines.filter((l) => /textbox|글상자 안의 글/.test(l)))}`);
    const line = lines.find((l) => BOX_LINE.test(l));
    assert.ok(line, `구조에 글상자 줄이 있어야 한다:\n${text.slice(0, 1500)}`);
    assert.equal(lines.filter((l) => BOX_LINE.test(l)).length, 1, '글 없는 사각형은 글상자가 아니다');
    assert.ok(text.includes('글상자 안의 글'), '글상자 안의 글이 구조에 보여야 한다');
    // 구조 줄의 주소는 도구가 돌려준 주소와 같은 글상자를 가리킨다(사각형을 앞에 넣어 controlIdx 가 밀렸을 수 있다)
    const m = /cell \{\s*paraIdx:\s*(\d+),\s*controlIdx:\s*(\d+),\s*cellIdx:\s*0\s*\}/.exec(line);
    assert.ok(m, `글상자 줄의 주소 꼴: ${line}`);
    const shown = { paraIdx: Number(m[1]), controlIdx: Number(m[2]), cellIdx: 0 };

    // 구조에서 읽은 주소로 글을 고친다
    const fix = await s.w('replace_range', { sectionIdx: 0, find: '글상자 안의 글', text: '고친 글상자', cell: shown });
    assert.ok(fix.ok, `구조가 보여 준 주소로 글상자 글을 고친다: ${JSON.stringify(fix.error)}`);
    const after = await s.structure();
    assert.ok(after.includes('고친 글상자') && !after.includes('글상자 안의 글'), `고친 뒤 구조:\n${after.split('\n').filter((l) => /textbox|글상자/.test(l)).join('\n')}`);

    // json 꼴에도 실린다
    const json = await s.tool('get_structure', { format: 'json' });
    assert.ok(json.ok, JSON.stringify(json.error));
    const boxes = (json.result.sections ?? []).flatMap((sec) => sec.textBoxes ?? []);
    assert.equal(boxes.length, 1, `json 구조의 textBoxes: ${JSON.stringify(boxes).slice(0, 300)}`);

    await s.alive('글상자 읽기');
    noErrors(s, '글상자 읽기');
  } finally { await env.close(); }
}
