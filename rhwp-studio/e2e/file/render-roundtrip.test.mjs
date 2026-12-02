// 서식까지 보는 왕복: 견본 전부를 열어 첫 3쪽의 그림을 뜬 뒤, HWP·HWPX 로 각각 저장 → 다시 열기 → 같은 쪽을 다시 떠서
// 픽셀 비교(pixelmatch). 쪽 그림은 엔진이 그린 SVG 를 같은 화면에서 같은 크기로 래스터한 것이다(스크롤·배율 영향 없음).
// 차이는 엔진 형식 지원 범위의 문제라 고치지 않고 목록으로만 남긴다 — screenshots/file/render-roundtrip.json, 차이 그림은 rt-*.png.
// 실패로 보는 것: 열기·저장 실패, 멈춤, 콘솔 오류, 쪽 수 변화.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  clickModal, createDesk, hasModal, key, openDeskEditor, openNative, SAMPLES, SHOTS, STUDIO_DIR, sleep, tabs, tempDir, waitFocusedName, waitFor, waitModal, waitTabCount,
} from './lib.mjs';

const require = createRequire(path.join(STUDIO_DIR, 'package.json'));
const { PNG } = require('pngjs');
const pixelmatchMod = require('pixelmatch');
const pixelmatch = pixelmatchMod.default ?? pixelmatchMod;

const WIDTH = 700; // 쪽 그림 폭(px)
const PAGES = 3;

/** 지금 문서의 첫 n 쪽을 PNG(base64) 로 */
function renderPages(ed, n) {
  return ed.page.evaluate(async (count, width) => {
    const w = window.__wasm;
    const out = [];
    for (let i = 0; i < Math.min(count, w.pageCount); i++) {
      const svg = w.renderPageSvgWithProfile(i, 'screen');
      const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      try {
        const img = new Image();
        img.src = url;
        await img.decode();
        const h = Math.round(width * (img.naturalHeight / Math.max(1, img.naturalWidth)));
        const c = document.createElement('canvas');
        c.width = width; c.height = h;
        const g = c.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, width, h);
        g.drawImage(img, 0, 0, width, h);
        out.push(c.toDataURL('image/png').split(',')[1]);
      } finally { URL.revokeObjectURL(url); }
    }
    return out;
  }, n, WIDTH);
}

function compare(a64, b64) {
  const a = PNG.sync.read(Buffer.from(a64, 'base64'));
  const b = PNG.sync.read(Buffer.from(b64, 'base64'));
  if (a.width !== b.width || a.height !== b.height) return { ratio: 1, sizeChanged: `${a.width}x${a.height} → ${b.width}x${b.height}`, diff: null };
  const diff = new PNG({ width: a.width, height: a.height });
  const n = pixelmatch(a.data, b.data, diff.data, a.width, a.height, { threshold: 0.1 });
  return { ratio: n / (a.width * a.height), diff };
}

async function saveAs(ed, desk, command, to) {
  const before = desk.writes().length;
  desk.nextSave = to;
  await ed.page.evaluate((cmd) => { void window.rhwpStudio.automation.execute(cmd, {}, { allowDialog: true }); }, command);
  await waitModal(ed);
  await clickModal(ed, /^저장$|확인/);
  await waitFor(async () => desk.writes().length > before || ed.dialogs.length > 0, 60_000, `${command} 가 끝나지 않았습니다`);
  if (ed.dialogs.length) throw new Error(`저장 실패 알림: ${ed.dialogs.map((d) => d.message).join(' | ')}`);
}

async function closeAll(ed) {
  for (let n = (await tabs(ed)).sessions.length; n > 0; n--) {
    await key(ed, 'Control+KeyW');
    await sleep(200);
    if (await hasModal(ed)) await clickModal(ed, /저장 안 함/);
    await waitTabCount(ed, n - 1, 15_000);
  }
}

export const tests = [
  {
    name: '견본 전부 서식 왕복: 첫 3쪽 그림을 HWP·HWPX 저장 → 다시 열기 뒤와 픽셀 비교',
    async run({ browser, url, log }) {
      const dir = await tempDir('render-rt');
      const desk = createDesk();
      let ed = await openDeskEditor(browser, url, desk);
      const report = [];
      await fs.mkdir(SHOTS, { recursive: true });
      try {
        for (const src of SAMPLES) {
          const name = path.basename(src);
          const base = path.basename(name, path.extname(name));
          const work = path.join(dir, name);
          await fs.copyFile(src, work);
          const row = { doc: name, results: {} };
          try {
            await openNative(ed, work);
            await waitFocusedName(ed, name);
            await sleep(500);
            const pagesBefore = await ed.page.evaluate(() => window.__wasm.pageCount);
            const original = await renderPages(ed, PAGES);
            for (const fmt of ['hwp', 'hwpx']) {
              const to = path.join(dir, `${base}.rt.${fmt}`);
              await saveAs(ed, desk, fmt === 'hwp' ? 'file:save-as-hwp' : 'file:save-as-hwpx', to);
            }
            await closeAll(ed);
            for (const fmt of ['hwp', 'hwpx']) {
              const to = path.join(dir, `${base}.rt.${fmt}`);
              await openNative(ed, to);
              await waitFocusedName(ed, path.basename(to));
              await sleep(500);
              const pagesAfter = await ed.page.evaluate(() => window.__wasm.pageCount);
              const again = await renderPages(ed, PAGES);
              const pages = original.map((png, i) => {
                if (!again[i]) return { page: i + 1, ratio: 1, missing: true };
                const c = compare(png, again[i]);
                if (c.diff && c.ratio > 0.002) fs.writeFile(path.join(SHOTS, `rt-${base}-${fmt}-p${i + 1}.png`), PNG.sync.write(c.diff)).catch(() => {});
                return { page: i + 1, ratio: Number(c.ratio.toFixed(5)), ...(c.sizeChanged ? { sizeChanged: c.sizeChanged } : {}) };
              });
              row.results[fmt] = { pagesBefore, pagesAfter, pages, max: Math.max(0, ...pages.map((p) => p.ratio)) };
              await ed.alive(`서식 왕복 ${name} ${fmt}`);
              await closeAll(ed);
            }
            const errs = ed.takeConsoleErrors().filter((t) => !/Failed to load resource|HML/.test(t));
            if (errs.length) row.consoleErrors = errs.slice(0, 3);
          } catch (error) {
            row.error = String(error?.message ?? error).slice(0, 300);
            await ed.close();
            ed = await openDeskEditor(browser, url, desk);
          }
          ed.dialogs.length = 0;
          report.push(row);
          log(JSON.stringify({ doc: name, hwp: row.results.hwp?.max, hwpx: row.results.hwpx?.max, pages: [row.results.hwp?.pagesBefore, row.results.hwp?.pagesAfter, row.results.hwpx?.pagesAfter], error: row.error }));
        }
      } finally {
        await ed.close();
        await fs.writeFile(path.join(SHOTS, 'render-roundtrip.json'), JSON.stringify(report, null, 2));
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
      const broken = report.filter((r) => r.error || r.consoleErrors
        || Object.values(r.results).some((x) => x.pagesBefore !== x.pagesAfter));
      assert.deepEqual(broken.map((r) => `${r.doc}: ${r.error ?? ''}${r.consoleErrors ? ` 콘솔 ${r.consoleErrors.join(' | ')}` : ''}${Object.entries(r.results).filter(([, x]) => x.pagesBefore !== x.pagesAfter).map(([f, x]) => ` ${f} 쪽 수 ${x.pagesBefore}→${x.pagesAfter}`).join('')}`), [],
        '서식 왕복에서 실패·쪽 수 변화');
    },
  },
];
