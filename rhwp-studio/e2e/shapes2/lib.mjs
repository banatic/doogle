// 도형 전수 영역 E2E 도우미 — layout/lib.mjs 의 공용 조작(좌표·입력·리본)을 빌려 쓰고, 이 영역 전용
// 준비·확인(도형 고르기 판, HWPX 로 본 도형 종류·꼭짓점, 화면 픽셀 경계 상자)을 얹는다.
//
// 원칙(README): 사용자 동작은 마우스·키보드·리본 단추로 몰고, 엔진 API 는 준비와 확인에만 쓴다.
// 위치 판정은 앱 좌표 공식만 믿지 않는다 — 가능한 곳은 화면 캡처의 픽셀 상자와 누른 화면 좌표를 바로 견준다.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { E2E_DIR, STUDIO_DIR, launchBrowser, openEditor, startStudio } from '../lib/harness.mjs';
import {
  inPage, sleep, waitFor, pageToClient, pageToClientNoScroll, press, typeText, clickRibbon, openRibbonTab,
  listControls, undoDepth, openOverlays, closeAllOverlays, bodyText, realErrors, takeLongTasks, hideSidebar,
  insertTableGrid, cursorPos, editorHasFocus, visibleBand, scrollPagePointTo, Checks, T, newBlank, clickBody,
} from '../layout/lib.mjs';

export {
  inPage, sleep, waitFor, pageToClient, pageToClientNoScroll, press, typeText, clickRibbon, openRibbonTab,
  listControls, undoDepth, openOverlays, closeAllOverlays, bodyText, hideSidebar, insertTableGrid, cursorPos,
  editorHasFocus, visibleBand, scrollPagePointTo, Checks, T, newBlank, clickBody,
};

const require = createRequire(path.join(STUDIO_DIR, 'package.json'));
const { PNG } = require('pngjs');

const here = path.dirname(fileURLToPath(import.meta.url));
export const PORT = Number(process.env.E2E_PORT || 7729);
export const SHOTS = path.join(E2E_DIR, 'screenshots', 'shapes2');
export const OUT_DIR = path.join(here, '.out');

/** 도형 고르기 판의 단추 순서(src/ui/shape-picker.ts GROUPS). */
export const PICKER = [
  'line', 'rectangle', 'ellipse', 'polygon', 'arc',
  'connector-straight', 'connector-straight-arrow', 'connector-stroke', 'connector-stroke-arrow',
  'connector-arc', 'connector-arc-arrow',
];

/** 엔진 연결선 종류 번호(model/shape.rs LinkLineType). */
export const LINK_TYPE = {
  'connector-straight': 0, 'connector-straight-arrow': 1, 'connector-stroke': 3,
  'connector-stroke-arrow': 4, 'connector-arc': 6, 'connector-arc-arrow': 7,
};

export const HWP_PER_PX = 75;
export const PX_PER_MM = 96 / 25.4;

// ─── 실행기 ─────────────────────────────────────────────

async function installLongTaskProbe(page) {
  await page.evaluateOnNewDocument(() => {
    window.__longTasks = [];
    try {
      const po = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) window.__longTasks.push({ start: e.startTime, dur: e.duration });
      });
      po.observe({ type: 'longtask', buffered: true });
    } catch { /* 지원 안 하면 비워 둔다 */ }
  });
}

export async function setup(log = () => {}) {
  const studio = await startStudio({ port: PORT, log });
  let browser;
  try { browser = await launchBrowser(); } catch (e) { await studio.stop(); throw e; }
  return {
    studio, browser,
    async open(opts = {}) {
      return openEditor(browser, studio.url, { ...opts, beforeLoad: async (page) => { await installLongTaskProbe(page); } });
    },
    async close() {
      await browser.close().catch(() => {});
      await studio.stop().catch(() => {});
    },
  };
}

/** run.mjs 가 쓴다. 시험마다 새 화면, 실패하면 캡처. */
export async function runTests(tests, { area = 'shapes2', filters = [] } = {}) {
  const selected = filters.length ? tests.filter((t) => filters.some((w) => t.name.includes(w) || t.file?.includes(w))) : tests;
  const env = await setup();
  const results = [];
  try {
    for (const t of selected) {
      const started = Date.now();
      let ed = null;
      try {
        ed = await env.open();
        let timer;
        await Promise.race([
          t.run({ env, ed }),
          new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`시험 시간 초과(${(t.opts?.timeoutMs ?? 240_000) / 1000}초)`)), t.opts?.timeoutMs ?? 240_000); }),
        ]).finally(() => clearTimeout(timer));
        results.push({ name: t.name, ok: true });
        console.log(`PASS  ${t.name}  (${Date.now() - started}ms)`);
      } catch (e) {
        results.push({ name: t.name, ok: false, err: e });
        console.log(`FAIL  ${t.name}  (${Date.now() - started}ms)\n      ${String(e?.stack ?? e).split('\n').slice(0, 30).join('\n      ')}`);
        try { await ed?.screenshot(path.join(SHOTS, `FAIL-${t.name.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 80)}.png`)); } catch { /* 멈춤 */ }
      } finally {
        await ed?.close();
      }
    }
  } finally {
    await env.close();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${area} 영역: ${results.length - failed.length} PASS / ${failed.length} FAIL (전체 ${results.length})`);
  for (const f of failed) console.log(`  FAIL ${f.name}`);
  return failed.length;
}

// ─── 동작 하나 재기 ─────────────────────────────────────────

/** 동작 하나: 끝난 뒤 화면 응답(멈춤), 콘솔 오류, 메인 스레드 점유. 실패는 c 에 모은다(c 가 없으면 던진다). */
export async function act(ed, label, fn, { c = null, budget = 3000 } = {}) {
  await takeLongTasks(ed);
  let ret;
  let err = null;
  try { ret = await fn(); } catch (e) { err = e; }
  await ed.alive(label, 15_000);
  const tasks = await takeLongTasks(ed);
  const worst = tasks.reduce((m, t) => Math.max(m, t.dur), 0);
  const errs = realErrors(ed.takeConsoleErrors());
  const problems = [];
  if (err) problems.push(`동작 실패 — ${label}: ${err.message ?? err}`);
  if (errs.length) problems.push(`콘솔 오류 — ${label}: ${errs.join(' | ')}`);
  if (worst > budget) problems.push(`거의 멈춤 — ${label}: 메인 스레드 ${Math.round(worst)}ms 점유`);
  if (problems.length) {
    if (c) for (const p of problems) c.fails.push(p);
    else throw new Error(problems.join('\n'));
  }
  return ret;
}

// ─── 읽기 ─────────────────────────────────────────────

const SHAPE_TYPES = ['shape', 'line', 'group'];

/** 본문 도형·선·묶음 배치(쪽 좌표 px). */
export async function shapes(ed) {
  return (await listControls(ed)).filter((x) => SHAPE_TYPES.includes(x.type) && !x.headerFooter && !x.cellPath);
}

export async function allShapesIncludingHF(ed) {
  return (await listControls(ed)).filter((x) => SHAPE_TYPES.includes(x.type));
}

export async function selected(ed) {
  return inPage(ed, (ih) => {
    if (!ih.cursor.isInPictureObjectSelection()) return null;
    const r = ih.cursor.getSelectedPictureRef?.();
    const all = ih.cursor.getSelectedPictureRefs?.() ?? (r ? [r] : []);
    return { ref: r ? JSON.parse(JSON.stringify(r)) : null, count: all.length };
  });
}

export async function shapeProps(ed, s) {
  return inPage(ed, (ih, wasm, a) => { try { return JSON.parse(JSON.stringify(wasm.getShapeProperties(a.sec, a.ppi, a.ci))); } catch (e) { return { error: String(e) }; } }, { sec: s.sec, ppi: s.ppi, ci: s.ci });
}

/** 그리기 모드가 남아 있는가(입력 처리기 내부 깃발과 화면 덧그림). */
export async function drawState(ed) {
  return inPage(ed, (ih) => ({
    textbox: !!ih.textboxPlacementMode,
    polygon: !!ih.polygonDrawingMode,
    connector: !!ih.connectorDrawingMode,
    image: !!ih.imagePlacementMode,
    drag: !!ih.textboxPlacementDrag,
    overlay: !!ih.textboxPlacementOverlay || !!ih.polygonOverlay,
    cursor: ih.container.style.cursor || '',
    picker: !!document.querySelector('.shape-picker'),
  }));
}

export function drawModeLeft(st) {
  return st.textbox || st.polygon || st.connector || st.image || st.drag || st.overlay || st.cursor === 'crosshair' || st.picker;
}

/** 확인을 모으며 본문을 돌리고, 중간에 던져도 그때까지 모은 실패와 함께 던진다. */
export async function withChecks(body) {
  const c = new Checks();
  try { await body(c); } catch (e) { c.fails.push(`중단: ${String(e?.stack ?? e).split('\n').slice(0, 4).join(' / ')}`); }
  c.done();
}

export function near(a, b, tol) { return Math.abs(a - b) <= tol; }
export function fmt(o) { return JSON.stringify(o, (k, v) => (typeof v === 'number' ? Math.round(v * 10) / 10 : v)); }
export function box(s) { return s ? { x: s.x, y: s.y, w: s.w, h: s.h } : null; }

// ─── HWPX 로 본 도형(종류·자리·꼭짓점) ─────────────────────────

/** 아주 작은 zip 풀기(중앙 목록 기준, 저장/deflate). */
export function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip 끝 목록 없음');
  const n = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let k = 0; k < n; k++) {
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const cmtLen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    const lnl = buf.readUInt16LE(lho + 26);
    const lel = buf.readUInt16LE(lho + 28);
    const start = lho + 30 + lnl + lel;
    const data = buf.subarray(start, start + csize);
    out.set(name, method === 8 ? zlib.inflateRawSync(data) : Buffer.from(data));
    off += 46 + nameLen + extraLen + cmtLen;
  }
  return out;
}

const SHAPE_TAGS = ['rect', 'ellipse', 'line', 'connectLine', 'arc', 'polygon', 'container', 'curve', 'pic'];

function attrsOf(tagText) {
  const a = {};
  for (const m of tagText.matchAll(/([\w:]+)="([^"]*)"/g)) a[m[1]] = m[2];
  return a;
}

/** 섹션 XML 에서 도형 나무를 뽑는다. 각 마디: {tag, kind, pos, sz, pts, start, end, rotation, flip, text, children}. */
export function parseSectionShapes(xml) {
  const re = new RegExp(`<(/?)hp:(${SHAPE_TAGS.join('|')})\\b([^>]*?)(/?)>`, 'g');
  const roots = [];
  const stack = [];
  for (const m of xml.matchAll(re)) {
    const [whole, close, tag, , selfClose] = m;
    if (close) {
      const node = stack.pop();
      if (node) { node.endIdx = m.index + whole.length; finish(node, xml); }
      continue;
    }
    const node = { tag, attrs: attrsOf(whole), startIdx: m.index, openEnd: m.index + whole.length, children: [] };
    (stack.length ? stack[stack.length - 1].children : roots).push(node);
    if (selfClose) { node.endIdx = node.openEnd; finish(node, xml); } else stack.push(node);
  }
  return roots;
}

function finish(node, xml) {
  // 자식 도형 범위를 지운 자기 몫 글
  let own = '';
  let cur = node.openEnd;
  for (const ch of node.children) { own += xml.slice(cur, ch.startIdx); cur = ch.endIdx; }
  own += xml.slice(cur, node.endIdx);
  // 글상자 문단(drawText) 안의 그림 따위가 sz/pos 를 가질 수 있어 drawText 를 걷어 낸다
  const hasDrawText = /<hp:drawText\b/.test(own);
  const ownNoText = own.replace(/<hp:drawText\b[\s\S]*?<\/hp:drawText>/g, '');
  const last = (name) => { const all = [...ownNoText.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'g'))]; return all.length ? attrsOf(all[all.length - 1][0]) : null; };
  const sz = last('hp:sz');
  const pos = last('hp:pos');
  const cur2 = last('hp:curSz');
  const org = last('hp:orgSz');
  const rot = last('hp:rotationInfo');
  const flip = last('hp:flip');
  const pts = [...ownNoText.matchAll(/<hc:pt\s+x="(-?\d+)"\s+y="(-?\d+)"/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
  const sp = last('hc:startPt') ?? last('hp:startPt');
  const ep = last('hc:endPt') ?? last('hp:endPt');
  const ls = last('hp:lineShape');
  node.kind = node.tag === 'rect' ? (hasDrawText ? 'textbox' : 'rectangle')
    : node.tag === 'connectLine' ? 'connector' : node.tag === 'container' ? 'group' : node.tag === 'pic' ? 'picture' : node.tag;
  node.sz = sz ? { w: Number(sz.width), h: Number(sz.height) } : null;
  node.pos = pos ? { x: Number(pos.horzOffset), y: Number(pos.vertOffset), horzRelTo: pos.horzRelTo, vertRelTo: pos.vertRelTo, treatAsChar: pos.treatAsChar } : null;
  node.curSz = cur2 ? { w: Number(cur2.width), h: Number(cur2.height) } : null;
  node.orgSz = org ? { w: Number(org.width), h: Number(org.height) } : null;
  node.rotation = rot ? Number(rot.angle ?? 0) : 0;
  node.flip = flip ? { h: flip.horizontal === '1', v: flip.vertical === '1' } : null;
  node.pts = pts;
  node.startPt = sp ? { x: Number(sp.x), y: Number(sp.y), subject: sp.subjectIDRef, idx: sp.subjectIdx } : null;
  node.endPt = ep ? { x: Number(ep.x), y: Number(ep.y), subject: ep.subjectIDRef, idx: ep.subjectIdx } : null;
  node.lineShape = ls;
  node.text = hasDrawText ? [...own.matchAll(/<hp:t\b[^>]*>([^<]*)<\/hp:t>/g)].map((m) => m[1]).join('') : '';
  // 그림은 자식 도형 마디로 빠져 있으니 자식을 지우기 전 글에서 본다
  const full = xml.slice(node.openEnd, node.endIdx);
  node.hasPicInText = /<hp:pic\b/.test(full.match(/<hp:drawText\b[\s\S]*?<\/hp:drawText>/)?.[0] ?? '');
  delete node.openEnd;
}

/** 지금 문서를 HWPX 로 내보내 본문 섹션의 도형 나무를 돌려준다(머리말은 masterPage/머리말 영역이라 따로 셈). */
export async function hwpxShapes(ed) {
  const b64 = await inPage(ed, (ih, wasm) => {
    const bytes = wasm.exportHwpx();
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const files = unzip(Buffer.from(b64, 'base64'));
  const out = [];
  for (const [name, data] of files) {
    if (!/^Contents\/section\d+\.xml$/i.test(name)) continue;
    const xml = data.toString('utf8');
    // 머리말·꼬리말(hp:header/hp:footer) 안의 도형은 따로 표시한다
    const hf = [...xml.matchAll(/<hp:(header|footer)\b[\s\S]*?<\/hp:\1>/g)].map((m) => [m.index, m.index + m[0].length]);
    for (const n of parseSectionShapes(xml)) {
      n.inHeaderFooter = hf.some(([a, b]) => n.startIdx >= a && n.startIdx < b);
      n.section = name;
      out.push(n);
    }
  }
  return out;
}

/** 쪽 좌표(px) 상자 기준으로 HWPX 마디를 찾는다(종이 기준 자리일 때). */
export function nodeNear(nodes, s, tolPx = 4) {
  return nodes.find((n) => n.pos && near(n.pos.x / HWP_PER_PX, s.x, tolPx) && near(n.pos.y / HWP_PER_PX, s.y, tolPx)) ?? null;
}

// ─── 화면 픽셀 ──────────────────────────────────────────

/** 화면 영역을 캡처해 어두운 픽셀(채널 최대가 thr 미만)의 경계 상자를 화면 좌표로 돌려준다. */
export async function darkBox(ed, clip, { thr = 110, save = null } = {}) {
  const c = { x: Math.max(0, Math.round(clip.x)), y: Math.max(0, Math.round(clip.y)), width: Math.round(clip.w), height: Math.round(clip.h) };
  const buf = await ed.page.screenshot({ clip: c, type: 'png' });
  if (save) { await fs.mkdir(SHOTS, { recursive: true }); await fs.writeFile(path.join(SHOTS, `${save}.png`), buf); }
  const png = PNG.sync.read(Buffer.from(buf));
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity; let n = 0;
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const i = (y * png.width + x) * 4;
      if (Math.max(png.data[i], png.data[i + 1], png.data[i + 2]) < thr) {
        n++; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
  }
  if (!n) return null;
  const scale = png.width / c.width; // DPR 1 이면 1
  return { x: c.x + minX / scale, y: c.y + minY / scale, x2: c.x + (maxX + 1) / scale, y2: c.y + (maxY + 1) / scale, n };
}

/** 고르기 손잡이·테두리 덧그림을 잠깐 숨긴다(픽셀 판정용 — 문서·스크롤은 건드리지 않는다). */
export async function hideSelectionLayer(ed, hide = true) {
  await inPage(ed, (ih, wasm, h) => {
    const layer = ih.pictureObjectRenderer?.layer;
    if (layer) layer.style.visibility = h ? 'hidden' : '';
    document.querySelectorAll('.caret, .dg-caret, [class*="caret"]').forEach((el) => { if (el instanceof HTMLElement) el.style.visibility = h ? 'hidden' : ''; });
  }, hide);
  await sleep(60);
}

/** 화면 영역의 PNG 픽셀(나중에 diffDarkBox 로 견준다). */
export async function captureClip(ed, clip) {
  const c = { x: Math.max(0, Math.round(clip.x)), y: Math.max(0, Math.round(clip.y)), width: Math.round(clip.w), height: Math.round(clip.h) };
  const buf = await ed.page.screenshot({ clip: c, type: 'png' });
  return { c, png: PNG.sync.read(Buffer.from(buf)) };
}

/** before 에는 없고 지금 새로 어두워진 픽셀의 경계 상자(화면 좌표). */
export async function diffDarkBox(ed, before, { thr = 110 } = {}) {
  const now = await captureClip(ed, { x: before.c.x, y: before.c.y, w: before.c.width, h: before.c.height });
  const a = before.png; const b = now.png;
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity; let n = 0;
  for (let y = 0; y < b.height; y++) {
    for (let x = 0; x < b.width; x++) {
      const i = (y * b.width + x) * 4;
      // 얇은 선(0.1mm)은 배율에 따라 회색으로 번진다 — "어두워진 정도"로 본다
      const lumNow = b.data[i] + b.data[i + 1] + b.data[i + 2];
      const lumBefore = a.data[i] + a.data[i + 1] + a.data[i + 2];
      if (lumBefore - lumNow > thr) { n++; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
    }
  }
  if (!n) return null;
  return { x: before.c.x + minX, y: before.c.y + minY, x2: before.c.x + maxX + 1, y2: before.c.y + maxY + 1, n };
}

/** 화면 영역에서 (cx,cy) 에 가장 가까운 어두운 픽셀(도형 선 위의 한 점). */
export async function nearestDark(ed, clip, cx, cy, { thr = 110 } = {}) {
  const c = { x: Math.max(0, Math.round(clip.x)), y: Math.max(0, Math.round(clip.y)), width: Math.round(clip.w), height: Math.round(clip.h) };
  const buf = await ed.page.screenshot({ clip: c, type: 'png' });
  const png = PNG.sync.read(Buffer.from(buf));
  let best = null; let bd = Infinity;
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const i = (y * png.width + x) * 4;
      if (Math.max(png.data[i], png.data[i + 1], png.data[i + 2]) >= thr) continue;
      const px = c.x + x + 0.5; const py = c.y + y + 0.5;
      const d = Math.hypot(px - cx, py - cy);
      if (d < bd) { bd = d; best = { x: px, y: py }; }
    }
  }
  return best;
}

/** 쪽 좌표 상자를 화면 좌표 상자로(스크롤하지 않는다). */
export async function clientBox(ed, s, pad = 0) {
  const a = await pageToClientNoScroll(ed, s.page, s.x, s.y);
  return { x: a.x - pad, y: a.y - pad, w: s.w * a.zoom + pad * 2, h: s.h * a.zoom + pad * 2, zoom: a.zoom };
}

// ─── 입력 ─────────────────────────────────────────────

/** 선택을 푼다(Esc). 그래도 남으면 본문 빈 곳을 누른다. */
export async function deselect(ed, fallbackClient = null) {
  if (!(await selected(ed))) return;
  await ed.page.keyboard.press('Escape');
  await sleep(150);
  if (await selected(ed) && fallbackClient) { await ed.page.mouse.click(fallbackClient.x, fallbackClient.y); await sleep(150); }
}

/** 리본 [입력] → [도형] → 고르기 판에서 kind 단추를 누른다. */
export async function pickShape(ed, kind) {
  await clickRibbon(ed, 'insert:shape', 'insert');
  await ed.page.waitForSelector('.shape-picker', { visible: true, timeout: 5000 });
  const idx = PICKER.indexOf(kind);
  if (idx < 0) throw new Error(`모르는 도형: ${kind}`);
  const btn = await ed.page.evaluate((i) => { const el = document.querySelectorAll('.shape-picker .shape-picker-btn')[i]; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, idx);
  await ed.page.mouse.click(btn.x, btn.y);
  await sleep(150);
}

/** 화면 좌표 p→q 로 끈다. */
export async function dragClient(ed, p, q, { steps = 8, hold = 0 } = {}) {
  const m = ed.page.mouse;
  await m.move(p.x, p.y);
  await m.down();
  for (let i = 1; i <= steps; i++) { await m.move(p.x + (q.x - p.x) * i / steps, p.y + (q.y - p.y) * i / steps); await sleep(12); }
  if (hold) await sleep(hold);
  await m.up();
  await sleep(350);
}

/** 쪽 좌표 a→b 로 끌어 그린다. 화면 좌표(p,q)를 돌려준다. */
export async function dragDrawPage(ed, pageIdx, a, b) {
  const p = await pageToClient(ed, pageIdx, a.x, a.y);
  const q = await pageToClientNoScroll(ed, pageIdx, b.x, b.y);
  await dragClient(ed, p, q);
  return { p, q, zoom: p.zoom };
}

export async function clickClient(ed, p, opts = {}) {
  await ed.page.mouse.click(p.x, p.y, opts);
  await sleep(200);
}

/** 선택 손잡이 화면 좌표(dir: nw,n,ne,e,se,s,sw,w,rotate — 선은 sw=시작, ne=끝). */
export async function handlePoint(ed, dir) {
  return inPage(ed, (ih, wasm, d) => {
    const r = ih.pictureObjectRenderer;
    const h = r?.handles?.find((x) => x.dir === d);
    if (!h) return null;
    const sc = ih.container.querySelector('#scroll-content');
    const b = sc.getBoundingClientRect();
    return { x: b.left + h.cx, y: b.top + h.cy };
  }, dir);
}

export async function handleDirs(ed) {
  return inPage(ed, (ih) => (ih.pictureObjectRenderer?.handles ?? []).map((h) => h.dir));
}

export async function undo(ed) { await press(ed, 'Control', 'z'); await sleep(250); }
export async function redo(ed) { await press(ed, 'Control', 'y'); await sleep(250); }

/** 오른쪽 단추 차림표에서 data-cmd 항목을 누른다. 없거나 꺼져 있으면 false(차림표는 닫는다). */
export async function contextCommand(ed, client, cmd) {
  await ed.page.mouse.click(client.x, client.y, { button: 'right' });
  await sleep(300);
  const item = await ed.page.$(`.context-menu .md-item[data-cmd="${cmd}"]:not(.disabled)`);
  if (!item) {
    const items = await ed.page.evaluate(() => [...document.querySelectorAll('.context-menu .md-item')].map((x) => `${x.dataset.cmd}${x.classList.contains('disabled') ? '(off)' : ''}`).join(','));
    await ed.page.keyboard.press('Escape');
    await sleep(150);
    return { ok: false, items };
  }
  await item.click();
  await sleep(350);
  return { ok: true };
}

/** 명령 팔레트(Ctrl+/)에서 명령 id 를 찾아 Enter. 팔레트가 안 열리면 false. */
export async function paletteCommand(ed, id) {
  await press(ed, 'Control', '/');
  const open = await ed.page.waitForSelector('.cp-overlay .cp-input', { visible: true, timeout: 1500 }).catch(() => null);
  if (!open) return false;
  await ed.page.keyboard.type(id, { delay: 2 });
  await sleep(150);
  const first = await ed.page.evaluate(() => document.querySelector('.cp-item--selected .cp-item-label')?.textContent ?? null);
  await ed.page.keyboard.press('Enter');
  await sleep(350);
  return first !== null;
}

/** 한글 조합(CDP) — '한글' 따위를 음절 단위로 조합·확정. */
export async function imeType(ed, syllables) {
  const cdp = await ed.page.createCDPSession();
  try {
    for (const [steps, commit] of syllables) {
      for (const s of steps) { await cdp.send('Input.imeSetComposition', { text: s, selectionStart: s.length, selectionEnd: s.length }); await sleep(25); }
      await cdp.send('Input.insertText', { text: commit });
      await sleep(40);
    }
  } finally { await cdp.detach().catch(() => {}); }
}

/** 단색 PNG 파일(그림 넣기용). */
export async function solidPng(file, w, h, rgb = [220, 40, 40]) {
  const png = new PNG({ width: w, height: h });
  for (let i = 0; i < w * h; i++) { png.data[i * 4] = rgb[0]; png.data[i * 4 + 1] = rgb[1]; png.data[i * 4 + 2] = rgb[2]; png.data[i * 4 + 3] = 255; }
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, PNG.sync.write(png));
  return file;
}

// ─── 저장 ─────────────────────────────────────────────

export async function exportTo(ed, file, format = 'hwp') {
  const b64 = await inPage(ed, (ih, wasm, fmt) => {
    const bytes = fmt === 'hwpx' ? wasm.exportHwpx() : wasm.exportHwp();
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }, format);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, Buffer.from(b64, 'base64'));
  return file;
}

export async function saveAndReopen(ed, name, format = 'hwp') {
  const file = path.join(OUT_DIR, `${name}.${format}`);
  await exportTo(ed, file, format);
  await ed.openDocument(file);
  await waitFor(() => inPage(ed, (ih) => !!ih), 30_000, '입력 처리기');
  await hideSidebar(ed);
  return file;
}

/** 본문에 n 줄을 쳐서 여러 쪽 문서를 만든다(Enter 로). */
export async function manyLines(ed, n) {
  for (let i = 0; i < n; i++) { await ed.page.keyboard.type(`line ${i + 1}`, { delay: 0 }); await ed.page.keyboard.press('Enter'); }
  await sleep(500);
}

/** 그리기 뒤 "모드가 남지 않았다" 확인: 본문 누르기 → 캐럿이 그 자리 문단으로, 친 글자가 본문에 들어간다. */
export async function assertCaretAndTyping(ed, c, label, { pageIdx = 0, at = { x: 300, y: 135 }, marker = 'Q' } = {}) {
  const st = await drawState(ed);
  c.ok(!drawModeLeft(st), `${label}: 그리기 모드가 남았다 ${fmt(st)}`);
  const n0 = (await shapes(ed)).length;
  const text0 = await bodyText(ed);
  const p = await pageToClient(ed, pageIdx, at.x, at.y);
  await act(ed, `${label}: 본문 누르기`, () => clickClient(ed, p), { c });
  const n1 = (await shapes(ed)).length;
  c.eq(n1, n0, `${label}: 본문을 누르면 도형이 생기지 않고 캐럿이 가야 한다(도형 수)`);
  c.ok(!(await selected(ed)), `${label}: 본문을 누른 뒤 개체가 골라져 있으면 안 된다`);
  await act(ed, `${label}: 타자`, () => typeText(ed, marker), { c });
  const text1 = await bodyText(ed);
  c.ok(text1.length === text0.length + marker.length && text1.includes(marker), `${label}: 친 글자가 본문에 들어가야 한다: ${JSON.stringify(text0.slice(-40))} → ${JSON.stringify(text1.slice(-40))}`);
  c.ok(await editorHasFocus(ed), `${label}: 초점이 편집기에 있어야 한다`);
}

export async function shot(ed, name) {
  await fs.mkdir(SHOTS, { recursive: true });
  return ed.screenshot(path.join(SHOTS, `${name.replace(/[^\p{L}\p{N}_-]+/gu, '_')}.png`));
}
