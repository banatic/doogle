// 도구 전수 — TOOLS.md 의 읽기·쓰기 도구를 실제 문서에서 정상 인자·경계 인자로 부른다(hub 검증 경로 그대로: origin mcp).
//  - 정상 쓰기: ok, 문서가 바뀐다, 그 뒤 undo 도구 → 쓰기 전 구조와 정확히 같다.
//  - 잘못된 인자(범위 밖 번호, 빈 글, 낡은 expectedRevision, 없는 개체): ok=false + 오류 코드, 문서는 그대로, 화면은 산다.
//  - 동작마다 alive · 콘솔 오류 · 걸린 시간(1.5초 넘으면 기록).
import { assert, F, noErrors, startEnv, timed } from './lib.mjs';

export const PNG = 'iVBORw0KGgoAAAANSUhEUgAAACgAAAAeCAIAAADRv8uKAAAANUlEQVR42u3NMREAMAgEMIRVRGUjAhGVUA8/MeQue6rPzU2uxGKxWCzeGL/c5MRisVgs3hd/zs8oSBHnKVYAAAAASUVORK5CYII=';

/**
 * 한 문서의 사례들. kind:
 *  'ok'      — 정상 쓰기(바뀌고 undo 로 정확히 돌아온다). same:true 면 바뀌지 않아도 된다.
 *  'read'    — 정상 읽기(ok)
 *  'err'     — 실패해야 한다(code 가 있으면 그 코드). 문서는 그대로.
 */
const SUITES = [
  {
    doc: 'table-001.hwp',
    cases: [
      { kind: 'read', tool: 'get_structure', args: { text: 'full' } },
      { kind: 'read', tool: 'get_structure', args: { format: 'json' } },
      { kind: 'read', tool: 'get_outline', args: {} },
      { kind: 'read', tool: 'get_text_range', args: { sectionIdx: 0, paraIdx: 0, cell: { paraIdx: 1, controlIdx: 0, cellIdx: 7 } } },
      { kind: 'read', tool: 'get_selection', args: {} },
      { kind: 'read', tool: 'find_text', args: { query: '품질' } },
      { kind: 'read', tool: 'get_table_properties', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0, cellIdx: 7 } },
      { kind: 'read', tool: 'get_table_layout', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0 } },
      { kind: 'read', tool: 'get_para_format', args: { sectionIdx: 0, paraIdx: 0 } },
      { kind: 'read', tool: 'get_char_format', args: { sectionIdx: 0, paraIdx: 0, charOffset: 0, cell: { paraIdx: 1, controlIdx: 0, cellIdx: 0 } } },
      { kind: 'read', tool: 'list_styles', args: {} },
      { kind: 'read', tool: 'list_numberings', args: {} },
      { kind: 'read', tool: 'list_footnotes', args: {} },
      { kind: 'read', tool: 'list_bookmarks', args: {} },
      { kind: 'read', tool: 'render_page', args: { pageIndex: 0, scale: 0.5 } },
      { kind: 'read', tool: 'get_page_geometry', args: { pageIndex: 0 } },
      { kind: 'read', tool: 'preview_equation', args: { script: 'a over b' } },
      { kind: 'read', tool: 'verify_changes', args: {} },
      { kind: 'read', tool: 'get_engine_edit_capabilities', args: {} },
      { kind: 'read', tool: 'read_batch', args: { reads: [{ tool: 'get_document_info', args: {} }, { tool: 'find_text', args: { query: '킥오프' } }] } },
      // 읽기 경계
      { kind: 'err', tool: 'get_text_range', args: { sectionIdx: 0, paraIdx: 99 } },
      { kind: 'err', tool: 'get_text_range', args: { sectionIdx: 3, paraIdx: 0 } },
      { kind: 'err', tool: 'get_text_range', args: { sectionIdx: 0, paraIdx: 1, cell: { paraIdx: 1, controlIdx: 0, cellIdx: 999 } } },
      { kind: 'err', tool: 'get_text_range', args: { sectionIdx: 0, paraIdx: 1, cell: { paraIdx: 1, controlIdx: 5, cellIdx: 0 } } },
      { kind: 'err', tool: 'get_table_properties', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 0 } },
      { kind: 'err', tool: 'get_table_layout', args: { sectionIdx: 0, paraIdx: 2, controlIdx: 0 } },
      { kind: 'err', tool: 'render_page', args: { pageIndex: 50 } },
      { kind: 'err', tool: 'render_page', args: { pageIndex: -1 } },
      { kind: 'err', tool: 'get_page_geometry', args: { pageIndex: 9 } },
      { kind: 'err', tool: 'find_text', args: { query: '' } },
      { kind: 'err', tool: 'get_structure', args: { pages: [5, 9] } },
      { kind: 'err', tool: 'get_structure', args: { range: { sectionIdx: 4, fromPara: 0, toPara: 1 } } },
      { kind: 'err', tool: 'get_structure', args: { range: { sectionIdx: 0, fromPara: -2, toPara: 1 } } },
      { kind: 'err', tool: 'get_structure', args: { range: { sectionIdx: 0, fromPara: 40, toPara: 41 } } },
      { kind: 'err', tool: 'get_char_format', args: { sectionIdx: 0, paraIdx: 0, charOffset: 50 } },
      { kind: 'err', tool: 'read_batch', args: { reads: [] } },
      // 쓰기 — 정상
      { kind: 'ok', tool: 'insert_text', args: { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: '일정표' } },
      { kind: 'ok', tool: 'insert_text', args: { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: '첫 줄\n둘째 줄' } },
      { kind: 'ok', tool: 'insert_text', args: { cell: { paraIdx: 1, controlIdx: 0, cellIdx: 8 }, sectionIdx: 0, paraIdx: 0, charOffset: 0, text: '완료' } },
      { kind: 'ok', tool: 'replace_range', args: { find: '킥오프', text: '착수 회의' } },
      { kind: 'ok', tool: 'replace_range', args: { find: '킥오프', text: '' } },
      { kind: 'ok', tool: 'delete_range', args: { find: '운영계획' } },
      { kind: 'ok', tool: 'replace_all', args: { query: '품질', replacement: '품질(Q)' } },
      { kind: 'ok', tool: 'apply_char_format', args: { find: '품질관리협의체', occurrence: 2, bold: true, textColor: '#C00000' } },
      { kind: 'ok', tool: 'apply_char_format', args: { cells: { paraIdx: 1, controlIdx: 0, cellIdxs: [[0, 6]] }, italic: true, fontSizePt: 9 } },
      { kind: 'ok', tool: 'apply_para_format', args: { cells: { paraIdx: 1, controlIdx: 0, cellIdxs: [7, 28] }, alignment: 'right' } },
      { kind: 'ok', tool: 'apply_para_format', args: { sectionIdx: 0, paraIdx: 0, alignment: 'right', spaceAfterPt: 6 } },
      { kind: 'ok', tool: 'insert_paragraphs', args: { sectionIdx: 0, paraIdx: 1, where: 'after', paragraphs: ['표 아래 설명', '둘째'] } },
      { kind: 'ok', tool: 'insert_paragraphs', args: { sectionIdx: 0, paraIdx: 0, where: 'before', paragraphs: ['맨 앞'] } },
      { kind: 'ok', tool: 'delete_paragraphs', args: { sectionIdx: 0, startParaIdx: 2, endParaIdx: 2 } },
      { kind: 'ok', tool: 'move_paragraphs', args: { sectionIdx: 0, startParaIdx: 2, endParaIdx: 2, toParaIdx: 0, where: 'before' } },
      { kind: 'ok', tool: 'create_table', args: { sectionIdx: 0, paraIdx: 2, charOffset: 0, cells: [['a', 'b'], ['c', 'd']], headerRow: true } },
      { kind: 'ok', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0, op: 'insert_row', rowIdx: 18, below: true } },
      { kind: 'ok', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0, op: 'delete_row', rowIdx: 18 } },
      { kind: 'ok', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0, op: 'insert_col', colIdx: 8, right: true } },
      { kind: 'ok', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0, op: 'delete_col', colIdx: 8 } },
      { kind: 'ok', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0, op: 'merge_cells', startRow: 2, startCol: 4, endRow: 2, endCol: 5 } },
      { kind: 'ok', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0, op: 'fit_to_page' }, same: true },
      { kind: 'ok', tool: 'set_table_props', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0, tableProps: { cellSpacingMm: 1 } } },
      { kind: 'ok', tool: 'set_cell_props', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0, cellIdxs: [0, 1, 2], cellProps: { fillColor: '#DDEEFF' } } },
      { kind: 'ok', tool: 'set_zone_borders', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0, startCell: { row: 0, col: 0 }, endCell: { row: 1, col: 3 }, fillColor: '#FFF2CC' } },
      { kind: 'ok', tool: 'delete_table', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0 } },
      { kind: 'ok', tool: 'insert_page_break', args: { sectionIdx: 0, paraIdx: 2 } },
      { kind: 'ok', tool: 'set_page_layout', args: { sectionIdx: 0, landscape: true } },
      { kind: 'ok', tool: 'set_columns', args: { sectionIdx: 0, paraIdx: 2, count: 2, scope: 'from_here' } },
      { kind: 'ok', tool: 'set_columns', args: { sectionIdx: 0, paraIdx: 0, count: 2, scope: 'section' } },
      { kind: 'ok', tool: 'edit_header_footer', args: { sectionIdx: 0, which: 'header', lines: ['머리말 시험'] } },
      { kind: 'ok', tool: 'insert_footnote', args: { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: '각주 내용' } },
      { kind: 'ok', tool: 'set_bookmark', args: { op: 'add', name: '책갈피1', sectionIdx: 0, paraIdx: 0, charOffset: 0 } },
      { kind: 'ok', tool: 'insert_equation', args: { sectionIdx: 0, paraIdx: 0, charOffset: 0, script: 'x^2 + y^2' } },
      { kind: 'ok', tool: 'insert_shape', args: { sectionIdx: 0, paraIdx: 0, charOffset: 0, shape: 'rectangle', widthMm: 30, heightMm: 10 } },
      { kind: 'ok', tool: 'insert_image', args: { sectionIdx: 0, paraIdx: 0, charOffset: 0, imageBase64: PNG, extension: 'png' } },
      { kind: 'ok', tool: 'insert_image', args: { sectionIdx: 0, paraIdx: 0, charOffset: 0, cell: { paraIdx: 1, controlIdx: 0, cellIdx: 9 }, imageBase64: PNG, extension: 'png', widthMm: 10 } },
      { kind: 'ok', tool: 'apply_edits', args: { edits: [{ tool: 'insert_text', sectionIdx: 0, paraIdx: 0, charOffset: 0, text: 'A' }, { tool: 'replace_range', find: '킥오프', text: 'K' }] } },
      { kind: 'ok', tool: 'apply_list', args: { sectionIdx: 0, startParaIdx: 0, endParaIdx: 0, bulletChar: '•' } },
      // 쓰기 — 경계·잘못된 인자
      { kind: 'err', tool: 'insert_text', args: { sectionIdx: 0, paraIdx: 99, charOffset: 0, text: 'x' } },
      { kind: 'err', tool: 'insert_text', args: { sectionIdx: 0, paraIdx: 0, charOffset: 9999, text: 'x' } },
      { kind: 'err', tool: 'insert_text', args: { sectionIdx: 0, paraIdx: 0, charOffset: -1, text: 'x' } },
      { kind: 'err', tool: 'insert_text', args: { sectionIdx: 7, paraIdx: 0, charOffset: 0, text: 'x' } },
      { kind: 'err', tool: 'insert_text', args: { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: '' } },
      { kind: 'err', tool: 'insert_text', args: { find: '없는낱말xyz', position: 'after', text: 'x' } },
      { kind: 'err', tool: 'insert_text', args: { cell: { paraIdx: 1, controlIdx: 0, cellIdx: 500 }, sectionIdx: 0, paraIdx: 0, charOffset: 0, text: 'x' } },
      { kind: 'err', tool: 'insert_text', args: { cell: { paraIdx: 1, controlIdx: 0, cellIdx: 7 }, sectionIdx: 0, paraIdx: 9, charOffset: 0, text: 'x' } },
      { kind: 'err', tool: 'insert_text', args: { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: 'x' }, stale: true, code: 'REVISION_MISMATCH' },
      { kind: 'err', tool: 'insert_text', args: { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: 'x' }, noRevision: true, code: 'INVALID_ARGS' },
      { kind: 'err', tool: 'replace_range', args: { find: '', text: 'x' } },
      { kind: 'err', tool: 'replace_range', args: { sectionIdx: 0, startParaIdx: 0, startCharOffset: 0, endParaIdx: 2, endCharOffset: 0, text: 'x' } },
      { kind: 'err', tool: 'delete_range', args: { sectionIdx: 0, startParaIdx: 2, startCharOffset: 0, endParaIdx: 0, endCharOffset: 0 } },
      { kind: 'err', tool: 'replace_all', args: { query: '', replacement: 'x' } },
      { kind: 'ok', tool: 'replace_all', args: { query: '없는낱말xyz', replacement: 'x' }, same: true },
      { kind: 'err', tool: 'apply_char_format', args: { sectionIdx: 0, paraIdx: 50, bold: true } },
      { kind: 'err', tool: 'apply_char_format', args: { find: '품질', textColor: 'red' } },
      { kind: 'err', tool: 'apply_char_format', args: { find: '품질', fontSizePt: -3 } },
      { kind: 'err', tool: 'apply_para_format', args: { paras: [0, [5, 90]], alignment: 'center' } },
      { kind: 'err', tool: 'apply_para_format', args: { cells: { paraIdx: 1, controlIdx: 0, cellIdxs: [999] }, alignment: 'center' } },
      { kind: 'err', tool: 'insert_paragraphs', args: { sectionIdx: 0, paraIdx: 40, paragraphs: ['x'] } },
      { kind: 'err', tool: 'insert_paragraphs', args: { sectionIdx: 0, paraIdx: 0, paragraphs: [] } },
      { kind: 'err', tool: 'delete_paragraphs', args: { sectionIdx: 0, startParaIdx: 2, endParaIdx: 1 } },
      { kind: 'err', tool: 'delete_paragraphs', args: { sectionIdx: 0, startParaIdx: 0, endParaIdx: 20 } },
      { kind: 'err', tool: 'delete_paragraphs', args: { sectionIdx: 0, startParaIdx: 0, endParaIdx: 2 } },
      { kind: 'err', tool: 'move_paragraphs', args: { sectionIdx: 0, startParaIdx: 0, endParaIdx: 1, toParaIdx: 1 } },
      { kind: 'err', tool: 'move_paragraphs', args: { sectionIdx: 0, startParaIdx: 0, endParaIdx: 0, toParaIdx: 30 } },
      { kind: 'err', tool: 'create_table', args: { sectionIdx: 0, paraIdx: 30, charOffset: 0, rows: 2, cols: 2 } },
      { kind: 'err', tool: 'create_table', args: { sectionIdx: 0, paraIdx: 0, charOffset: 0, rows: 0, cols: 2 } },
      { kind: 'err', tool: 'create_table', args: { sectionIdx: 0, paraIdx: 0, charOffset: 0, rows: 2000, cols: 2000 } },
      { kind: 'err', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0, op: 'insert_row', rowIdx: 99 } },
      { kind: 'err', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0, op: 'delete_col', colIdx: -1 } },
      { kind: 'err', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0, op: 'merge_cells', startRow: 5, startCol: 0, endRow: 2, endCol: 0 } },
      { kind: 'err', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0, op: 'merge_cells', startRow: 0, startCol: 0, endRow: 0, endCol: 40 } },
      { kind: 'err', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0, op: 'split_cell', rowIdx: 50, colIdx: 0, splitRows: 2 } },
      { kind: 'err', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0, op: 'set_column_widths', columnWidthsMm: [10] } },
      { kind: 'err', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0, op: 'set_row_heights', rowHeightsMm: [-5] } },
      { kind: 'err', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 0, op: 'insert_row', rowIdx: 0 } },
      { kind: 'err', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 3, op: 'insert_row', rowIdx: 0 } },
      { kind: 'err', tool: 'set_cell_props', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0, cellIdx: 131, cellProps: { fillColor: '#FF0000' } } },
      { kind: 'err', tool: 'set_cell_props', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0, cellIdx: 0, cellProps: {} } },
      { kind: 'err', tool: 'set_zone_borders', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0, startCell: { row: 0, col: 0 }, endCell: { row: 40, col: 3 }, fillColor: '#FFF2CC' } },
      { kind: 'err', tool: 'delete_table', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 0 } },
      { kind: 'err', tool: 'set_table_props', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0, tableProps: {} } },
      { kind: 'err', tool: 'set_field_value', args: { name: '없는 누름틀', value: 'x' } },
      { kind: 'err', tool: 'insert_page_break', args: { sectionIdx: 0, paraIdx: 77 } },
      { kind: 'err', tool: 'set_page_layout', args: { sectionIdx: 3, landscape: true } },
      { kind: 'err', tool: 'set_page_layout', args: { sectionIdx: 0, marginsMm: { left: -10 } } },
      { kind: 'err', tool: 'set_columns', args: { sectionIdx: 0, paraIdx: 0, count: 0 } },
      { kind: 'err', tool: 'set_columns', args: { sectionIdx: 0, paraIdx: 0, count: 300 } },
      { kind: 'err', tool: 'set_columns', args: { sectionIdx: 0, paraIdx: 70, count: 2 } },
      { kind: 'err', tool: 'insert_footnote', args: { sectionIdx: 0, paraIdx: 70, charOffset: 0, text: 'x' } },
      { kind: 'err', tool: 'edit_footnote', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 0, text: 'x' } },
      { kind: 'err', tool: 'set_bookmark', args: { op: 'delete', name: '없는 책갈피' } },
      { kind: 'err', tool: 'insert_equation', args: { sectionIdx: 0, paraIdx: 0, charOffset: 0, script: '' } },
      { kind: 'err', tool: 'insert_shape', args: { sectionIdx: 0, paraIdx: 55, charOffset: 0, shape: 'rectangle', widthMm: 30, heightMm: 10 } },
      { kind: 'err', tool: 'insert_image', args: { sectionIdx: 0, paraIdx: 0, charOffset: 0, imageBase64: 'AAAA', extension: 'png' } },
      { kind: 'err', tool: 'insert_image', args: { sectionIdx: 0, paraIdx: 0, charOffset: 0, imageBase64: '' } },
      { kind: 'err', tool: 'insert_image', args: { sectionIdx: 0, paraIdx: 30, charOffset: 0, imageBase64: PNG, extension: 'png' } },
      { kind: 'err', tool: 'insert_image', args: { sectionIdx: 0, paraIdx: 0, charOffset: 0, imagePath: 'C:/없는/그림.png' } },
      { kind: 'err', tool: 'edit_object', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 0, widthMm: 20 } },
      { kind: 'err', tool: 'edit_object', args: { sectionIdx: 0, paraIdx: 1, controlIdx: 0, delete: true, widthMm: 3 } },
      { kind: 'err', tool: 'apply_edits', args: { edits: [{ tool: 'insert_text', sectionIdx: 0, paraIdx: 0, charOffset: 0, text: 'A' }, { tool: 'insert_text', sectionIdx: 0, paraIdx: 99, charOffset: 0, text: 'B' }] } },
      { kind: 'err', tool: 'apply_edits', args: { edits: [] } },
      { kind: 'err', tool: 'apply_edits', args: { edits: [{ tool: 'insert_image', sectionIdx: 0, paraIdx: 0, charOffset: 0, imageBase64: PNG }] } },
      { kind: 'err', tool: 'apply_engine_edits', args: { operations: [{ method: 'insertText', args: [0, 999, 0, 'x'] }] } },
      { kind: 'err', tool: 'apply_engine_edits', args: { operations: [{ method: 'noSuchMethod', args: [] }] } },
      { kind: 'err', tool: 'undo', args: { count: 0 } },
      { kind: 'err', tool: 'insert_chart', args: {} },
      { kind: 'err', tool: 'insert_text', args: { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: 'x', documentId: 'abc' } },
    ],
  },
  {
    doc: 'biz_plan.hwp',
    cases: [
      { kind: 'read', tool: 'get_structure', args: { pages: [2, 3] }, expect: /pageIndex 2-3[\s\S]*-- page 3 \(pageIndex 2\) --\ns0 p47 /, notExpect: /^s0 p1 / },
      { kind: 'read', tool: 'get_structure', args: { pages: [1, 1] }, expect: /s0 p28 / },
      { kind: 'read', tool: 'get_structure', args: { pages: [5, 5] } },
      { kind: 'read', tool: 'get_structure', args: { range: { sectionIdx: 0, fromPara: 80, toPara: 92 } } },
      { kind: 'ok', tool: 'replace_all', args: { query: 'OO', replacement: '한빛' } },
      { kind: 'ok', tool: 'apply_para_format', args: { paras: [48, [51, 53]], lineSpacingPercent: 220 } },
      { kind: 'ok', tool: 'insert_paragraphs', args: { sectionIdx: 0, paraIdx: 92, paragraphs: ['', '추진 일정'], formatFrom: 81 } },
      { kind: 'ok', tool: 'delete_paragraphs', args: { sectionIdx: 0, startParaIdx: 37, endParaIdx: 46 } },
      { kind: 'ok', tool: 'move_paragraphs', args: { sectionIdx: 0, startParaIdx: 82, endParaIdx: 83, toParaIdx: 92, where: 'after' } },
      { kind: 'ok', tool: 'delete_paragraphs', args: { sectionIdx: 0, startParaIdx: 83, endParaIdx: 83, includeObjects: true } },
      { kind: 'ok', tool: 'set_columns', args: { sectionIdx: 0, paraIdx: 47, count: 2, scope: 'from_here' } },
      { kind: 'ok', tool: 'set_columns', args: { sectionIdx: 0, paraIdx: 47, count: 3, scope: 'document', type: 'distribute', gapMm: 5 } },
      { kind: 'ok', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 85, controlIdx: 0, op: 'split_cell', rowIdx: 1, colIdx: 1, splitRows: 2, splitCols: 1 } },
      { kind: 'ok', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 83, controlIdx: 0, op: 'set_column_widths', columnWidthsMm: [20, 30, 60, 40] } },
      { kind: 'ok', tool: 'apply_style', args: { sectionIdx: 0, paraIdx: 48, styleId: 0 } },
      { kind: 'ok', tool: 'edit_header_footer', args: { sectionIdx: 0, which: 'footer', lines: ['꼬리말'] } },
      { kind: 'err', tool: 'delete_paragraphs', args: { sectionIdx: 0, startParaIdx: 82, endParaIdx: 84 }, code: 'RANGE_HAS_OBJECTS' },
      { kind: 'err', tool: 'move_paragraphs', args: { sectionIdx: 0, startParaIdx: 80, endParaIdx: 92, toParaIdx: 85 } },
      { kind: 'err', tool: 'set_columns', args: { sectionIdx: 0, paraIdx: 47, count: 2, scope: 'nowhere' } },
    ],
  },
  {
    doc: 'inner-table-01.hwp',
    cases: [
      { kind: 'read', tool: 'get_table_properties', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 2, cellPath: [{ controlIndex: 2, cellIndex: 13, cellParaIndex: 4 }, { controlIndex: 0, cellIndex: 3, cellParaIndex: 0 }] } },
      { kind: 'ok', tool: 'insert_text', args: { sectionIdx: 0, paraIdx: 0, charOffset: 0, cell: { paraIdx: 0, controlIdx: 2, cellIdx: 13 }, cellPath: [{ controlIndex: 2, cellIndex: 13, cellParaIndex: 4 }, { controlIndex: 0, cellIndex: 13, cellParaIndex: 0 }], text: '빈칸채움' } },
      { kind: 'ok', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 2, cellPath: [{ controlIndex: 2, cellIndex: 13, cellParaIndex: 4 }, { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }], op: 'insert_row', rowIdx: 11, below: true } },
      { kind: 'ok', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 2, cellPath: [{ controlIndex: 2, cellIndex: 13, cellParaIndex: 4 }, { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }], op: 'delete_row', rowIdx: 6 } },
      { kind: 'ok', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 2, cellPath: [{ controlIndex: 2, cellIndex: 13, cellParaIndex: 4 }, { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }], op: 'merge_cells', startRow: 6, startCol: 0, endRow: 6, endCol: 1 } },
      { kind: 'ok', tool: 'set_cell_props', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 2, cellPath: [{ controlIndex: 2, cellIndex: 13, cellParaIndex: 4 }, { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }], cellIdxs: [0, 1], cellProps: { fillColor: '#E2EFDA' } } },
      { kind: 'ok', tool: 'set_zone_borders', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 2, cellPath: [{ controlIndex: 2, cellIndex: 13, cellParaIndex: 4 }, { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }], startCell: { row: 0, col: 0 }, endCell: { row: 1, col: 1 }, fillColor: '#FCE4D6' } },
      { kind: 'ok', tool: 'set_table_props', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 2, cellPath: [{ controlIndex: 2, cellIndex: 13, cellParaIndex: 4 }, { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }], tableProps: { cellSpacingMm: 0.5 } } },
      { kind: 'ok', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 2, cellPath: [{ controlIndex: 2, cellIndex: 13, cellParaIndex: 4 }, { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }], op: 'fit_to_page' }, same: true },
      { kind: 'ok', tool: 'delete_table', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 2, cellPath: [{ controlIndex: 2, cellIndex: 13, cellParaIndex: 4 }, { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }] } },
      { kind: 'err', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 2, cellPath: [{ controlIndex: 2, cellIndex: 13, cellParaIndex: 9 }, { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }], op: 'insert_row', rowIdx: 0 } },
      { kind: 'err', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 2, cellPath: [{ controlIndex: 2, cellIndex: 99, cellParaIndex: 4 }, { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }], op: 'insert_row', rowIdx: 0 } },
      { kind: 'err', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 2, cellPath: [{ controlIndex: 2, cellIndex: 13, cellParaIndex: 4 }, { controlIndex: 7, cellIndex: 0, cellParaIndex: 0 }], op: 'insert_row', rowIdx: 0 } },
      { kind: 'err', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 2, cellPath: [{ controlIndex: 2, cellIndex: 13, cellParaIndex: 4 }, { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }], op: 'insert_row', rowIdx: 40 } },
      { kind: 'err', tool: 'set_cell_props', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 2, cellPath: [{ controlIndex: 2, cellIndex: 13, cellParaIndex: 4 }, { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }], cellIdx: 77, cellProps: { fillColor: '#E2EFDA' } } },
      { kind: 'err', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 2, cellPath: [{ controlIndex: 2, cellIndex: 13, cellParaIndex: 4 }, { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }], op: 'apply_formula', row: 0, col: 0, formula: '=SUM(A1:A2)' }, code: 'ENGINE_UNSUPPORTED' },
    ],
  },
  {
    doc: 'header-footer-paper-frame.hwpx',
    cases: [
      { kind: 'ok', tool: 'insert_text', args: { sectionIdx: 0, paraIdx: 0, charOffset: 0, cell: { paraIdx: 0, controlIdx: 2, cellIdx: 0 }, cellPath: [{ controlIndex: 2, cellIndex: 0, cellParaIndex: 0 }, { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }], text: '머리 ' } },
      { kind: 'ok', tool: 'set_cell_props', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 3, cellPath: [{ controlIndex: 3, cellIndex: 0, cellParaIndex: 0 }, { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }], cellIdx: 0, cellProps: { fillColor: '#EEEEEE' } } },
      { kind: 'ok', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 2, cellPath: [{ controlIndex: 2, cellIndex: 0, cellParaIndex: 0 }, { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }], op: 'insert_col', colIdx: 0, right: true } },
      { kind: 'ok', tool: 'edit_table', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 3, cellPath: [{ controlIndex: 3, cellIndex: 0, cellParaIndex: 0 }, { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }], op: 'insert_row', rowIdx: 0, below: true } },
      { kind: 'ok', tool: 'delete_table', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 3, cellPath: [{ controlIndex: 3, cellIndex: 0, cellParaIndex: 0 }, { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }] } },
      { kind: 'ok', tool: 'replace_all', args: { query: 'HEADER', replacement: '머리말' } },
      { kind: 'ok', tool: 'edit_header_footer', args: { sectionIdx: 0, which: 'header', lines: ['새 머리말'], discardObjects: true } },
      { kind: 'err', tool: 'edit_header_footer', args: { sectionIdx: 0, which: 'header', lines: ['새 머리말'] } },
      { kind: 'ok', tool: 'set_columns', args: { sectionIdx: 0, paraIdx: 1, count: 2, scope: 'from_here' } },
    ],
  },
  {
    doc: '누름틀-2024.hwpx',
    cases: [
      { kind: 'read', tool: 'get_fields', args: {} },
      { kind: 'ok', tool: 'set_field_value', args: { name: '이곳을 마우스로 누르고 내용을 입력하세요.', value: '홍길동' } },
      { kind: 'ok', tool: 'set_field_value', args: { name: '이곳을 마우스로 누르고 내용을 입력하세요.', value: '' } },
    ],
  },
  {
    doc: 'footnote-01.hwp',
    cases: [
      { kind: 'read', tool: 'list_footnotes', args: {} },
      { kind: 'ok', tool: 'apply_list', args: { sectionIdx: 0, startParaIdx: 3, endParaIdx: 6, format: '1.' } },
      { kind: 'ok', tool: 'apply_char_format', args: { sectionIdx: 0, paraIdx: 3, startOffset: 0, endOffset: 5, underline: true } },
      { kind: 'ok', tool: 'insert_footnote', args: { sectionIdx: 0, paraIdx: 3, charOffset: 4, text: '새 각주' } },
      { kind: 'ok', tool: 'insert_footnote', args: { sectionIdx: 0, paraIdx: 3, charOffset: 4, text: '미주', kind: 'endnote' } },
    ],
  },
  {
    doc: 'hwp-img-001.hwp',
    cases: [
      // 표 칸 안 그림의 주소에 칸(cell)이 붙는다
      { kind: 'read', tool: 'get_page_geometry', args: { pageIndex: 0, include: ['objects'] }, expect: /"type":"image","sectionIdx":0,"paraIdx":0,"controlIdx":0,"cell":{"paraIdx":0,"controlIdx":2,"cellIdx":1}/ },
      { kind: 'err', tool: 'edit_object', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 0, cell: { paraIdx: 0, controlIdx: 2, cellIdx: 1 }, widthMm: 20 }, code: 'ENGINE_UNSUPPORTED' },
      { kind: 'ok', tool: 'insert_image', args: { sectionIdx: 0, paraIdx: 2, charOffset: 0, imageBase64: PNG, extension: 'png', positionMode: 'floating', xMm: 20, yMm: 5, wrap: 'square' } },
      { kind: 'err', tool: 'edit_object', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 9, widthMm: 20 } },
      { kind: 'err', tool: 'edit_object', args: { sectionIdx: 0, paraIdx: 0, controlIdx: 0, widthMm: -2 } },
    ],
  },
];

const SLOW_MS = 1500;

async function runSuite(env, suite) {
  const s = await env.session();
  const failures = [];
  const slow = [];
  const notes = [];
  try {
    await s.openDocument(F(suite.doc));
    noErrors(s, `${suite.doc} 열기`);
    for (const c of suite.cases) {
      const label = `${suite.doc} ${c.kind} ${c.tool} ${JSON.stringify(c.args).slice(0, 140)}`;
      try {
        const before = c.kind === 'read' ? null : await s.snapshot();
        let args = { ...c.args };
        if (c.kind !== 'read' && !c.noRevision && !['read_batch'].includes(c.tool)) {
          const rev = await s.rev();
          args = { expectedRevision: c.stale ? rev - 1 : rev, ...args };
        }
        const { r, ms } = await timed(() => s.tool(c.tool, args));
        if (ms > SLOW_MS) slow.push(`${ms}ms ${label}`);
        await s.alive(label);
        const errs = s.takeErrors().filter((e) => !/favicon/.test(e));
        if (errs.length) failures.push(`${label}\n    콘솔 오류: ${errs.join(' | ').slice(0, 600)}`);
        if (c.kind === 'read') {
          if (!r.ok) failures.push(`${label}\n    읽기 실패: ${JSON.stringify(r.error).slice(0, 400)}`);
          else {
            const text = typeof r.result?.text === 'string' ? r.result.text : JSON.stringify(r.result);
            if (c.expect && !c.expect.test(text)) failures.push(`${label}\n    읽은 글이 기대(${c.expect})와 다르다:\n${text.slice(0, 800)}`);
            if (c.notExpect && text.split('\n').some((l) => c.notExpect.test(l))) failures.push(`${label}\n    읽은 글에 있으면 안 되는 줄(${c.notExpect}):\n${text.slice(0, 800)}`);
          }
          continue;
        }
        if (c.kind === 'err') {
          const after = await s.snapshot();
          if (r.ok) failures.push(`${label}\n    실패해야 하는데 ok: ${JSON.stringify(r.result).slice(0, 300)}`);
          else if (c.code && r.error?.code !== c.code) failures.push(`${label}\n    오류 코드 ${r.error?.code} (기대 ${c.code}): ${r.error?.message?.slice(0, 200)}`);
          else if (/RuntimeError|unreachable|panicked|undefined is not|Cannot read prop|is not a function/i.test(String(r.error?.message))) {
            failures.push(`${label}\n    오류가 깔끔하지 않다(예외 누출): ${r.error?.code} ${String(r.error?.message).slice(0, 300)}`);
          }
          if (after.text !== before.text) failures.push(`${label}\n    실패했는데 문서가 바뀌었다`);
          if (r.ok) {
            // 다음 사례가 영향을 받지 않게 되돌린다
            await s.w('undo', {});
          }
          continue;
        }
        // 정상 쓰기
        if (!r.ok) {
          if (c.maybe) { notes.push(`${label} → ${r.error?.code}: ${r.error?.message?.slice(0, 160)}`); continue; }
          failures.push(`${label}\n    쓰기 실패: ${r.error?.code} ${String(r.error?.message).slice(0, 300)}`);
          continue;
        }
        const mid = await s.snapshot();
        if (!c.same && mid.text === before.text && mid.bytes.h === before.bytes.h) failures.push(`${label}\n    ok 인데 문서가 그대로다`);
        const u = await s.w('undo', {});
        await s.alive(`${label} → undo`);
        if (!u.ok) { failures.push(`${label}\n    undo 실패: ${JSON.stringify(u.error).slice(0, 300)}`); continue; }
        const back = await s.snapshot();
        if (back.text !== before.text) {
          failures.push(`${label}\n    undo 뒤 구조가 쓰기 전과 다르다\n${diffLines(before.text, back.text)}`);
        } else if (back.bytes.h !== before.bytes.h) {
          notes.push(`${label} → undo 뒤 HWP 바이트가 다르다 (${before.bytes.len} → ${back.bytes.len})`);
        }
      } catch (error) {
        failures.push(`${label}\n    시험 중 예외: ${String(error?.stack ?? error).slice(0, 500)}`);
        try { await s.alive(`${label} 예외 뒤`); } catch (e) { failures.push(String(e.message)); break; }
      }
    }
  } finally {
    await s.close();
  }
  return { failures, slow, notes };
}

function diffLines(a, b) {
  const x = a.split('\n');
  const y = b.split('\n');
  const out = [];
  for (let i = 0; i < Math.max(x.length, y.length) && out.length < 12; i++) {
    if (x[i] !== y[i]) out.push(`      - ${String(x[i]).slice(0, 160)}\n      + ${String(y[i]).slice(0, 160)}`);
  }
  return out.join('\n');
}

export default async function test() {
  const env = await startEnv();
  const only = process.env.E2E_DOC;
  const all = { failures: [], slow: [], notes: [] };
  try {
    for (const suite of SUITES) {
      if (only && !suite.doc.includes(only)) continue;
      const r = await runSuite(env, suite);
      all.failures.push(...r.failures);
      all.slow.push(...r.slow);
      all.notes.push(...r.notes);
      console.error(`  ${suite.doc}: 사례 ${suite.cases.length}, 실패 ${r.failures.length}`);
    }
  } finally {
    await env.close();
  }
  if (all.slow.length) console.error(`  느린 호출(>${SLOW_MS}ms):\n   ${all.slow.join('\n   ')}`);
  if (all.notes.length) console.error(`  참고:\n   ${all.notes.join('\n   ')}`);
  assert.equal(all.failures.length, 0, `도구 사례 실패 ${all.failures.length}건:\n${all.failures.join('\n')}`);
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  test().then(() => console.log('PASS tools'), (e) => { console.error(e.message); process.exit(1); });
}
