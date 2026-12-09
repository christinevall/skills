/**
 * compare.mjs: the fidelity check. Puts the live site and the rebuilt page side by
 * side at every width and compares each matching element: where it sits (x, y),
 * how big it is (width, height) and its type (size, line height).
 *
 *   node scripts/compare.mjs --source https://example.com/ \
 *     --story "http://localhost:6006/iframe.html?id=pages-site--home&viewMode=story" \
 *     [--widths 375,1024,1440] [--tol 4] [--out docs/fidelity]
 *
 * Elements are matched by their text (first 10 letters, in reading order); images by
 * order. Horizontal position counts as right if either the left edge or the centre lines up
 * (centred text has a different box width but the same centre). It writes full-page screenshots of both and a report (docs/fidelity/report.md)
 * sorted by the biggest difference. y differences add up down the page, so read the
 * "first y gap" line first: fix the earliest one and run again.
 * Needs Storybook running (npm run storybook) and Playwright Chromium.
 */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
};
const SOURCE = arg('source');
const STORY = arg('story');
const WIDTHS = arg('widths', '375,1024,1440').split(',').map(Number);
const TOL = Number(arg('tol', '4'));
const OUT = resolve(arg('out', 'docs/fidelity'));
if (!SOURCE || !STORY) { console.error('Need --source and --story'); process.exit(1); }
mkdirSync(OUT, { recursive: true });

/** Runs in the page: one record per visible text block and image. */
function extract() {
  const R = Math.round;
  const vis = (e) => { const s = getComputedStyle(e); const r = e.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 1 && r.height > 1; };
  const out = []; let img = 0;
  const hidden = (el) => !!el.closest('.cv-visually-hidden, [hidden]');
  document.querySelectorAll('h1,h2,h3,h4,p,a,button,img').forEach((e) => {
    if (!vis(e) || hidden(e) || e.closest('#storybook-docs, .sb-errordisplay')) return;
    const tag = e.tagName.toLowerCase();
    if (tag === 'a' && e.closest('p,h1,h2,h3,h4')) return;                    // links inside running text
    if (tag !== 'a' && tag !== 'img' && e.closest('a')) return;               // text inside a link: the link box is compared
    if (e.getBoundingClientRect().left >= innerWidth) return;                 // off screen (a closed menu)
    if (tag === 'img' && e.getBoundingClientRect().width < 40) return;
    const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
    let key;
    if (tag === 'img') key = `image ${++img}`;
    else {
      const t = (e.innerText || '').replace(/\(opens in a new tab\)/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (!t || t.startsWith('skip to ma')) return; // the skip link is off screen until focused
      key = (e.getBoundingClientRect().top + scrollY < 80 ? 'header ' : '') + t.slice(0, 10);
    }
    out.push({ key, tag, x: R(r.left), y: R(r.top + scrollY), w: R(r.width), h: R(r.height), fs: parseFloat(s.fontSize), lh: s.lineHeight === 'normal' ? 0 : parseFloat(s.lineHeight) });
  });
  return { items: out, height: document.documentElement.scrollHeight };
}

async function measure(browser, url, width, shot) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important;scroll-behavior:auto!important}' });
  await page.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 500) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 80)); } scrollTo(0, 0); });
  await page.waitForTimeout(400);
  const data = await page.evaluate(extract);
  await page.screenshot({ path: `${OUT}/${shot}.png`, fullPage: true });
  await page.close();
  return data;
}

const a_lh_ok = (p, q) => p.lh > 0 && q.lh > 0; // wrappers with line-height: normal have nothing to compare
const browser = await chromium.launch();
const lines = [`# Fidelity report`, ``, `Source: ${SOURCE}`, `Rebuilt: ${STORY}`, `Tolerance: ±${TOL}px`, ``];
let failures = 0;
for (const width of WIDTHS) {
  const a = await measure(browser, SOURCE, width, `source-${width}`);
  const b = await measure(browser, STORY, width, `rebuilt-${width}`);
  // Match in reading order by key; repeated keys pair up by occurrence.
  const seen = {}; const bucket = new Map();
  for (const it of b.items) { const k = `${it.key}#${seen[it.key] = (seen[it.key] ?? 0) + 1}`; bucket.set(k, it); }
  const seenA = {}; const rows = []; const unmatched = [];
  for (const it of a.items) {
    const k = `${it.key}#${seenA[it.key] = (seenA[it.key] ?? 0) + 1}`;
    const m = bucket.get(k);
    if (!m) { unmatched.push(it.key); continue; }
    const dcx = Math.round((m.x + m.w / 2) - (it.x + it.w / 2));
    const d = { dx: Math.abs(m.x - it.x) <= Math.abs(dcx) ? m.x - it.x : dcx, dy: m.y - it.y, dw: m.w - it.w, dh: m.h - it.h, dfs: +(m.fs - it.fs).toFixed(1), dlh: +(m.lh - it.lh).toFixed(1) };
    rows.push({ key: it.key, tag: it.tag, a: it, b: m, ...d, worst: Math.max(Math.abs(d.dx), (it.tag === 'p' || it.tag.startsWith('h') ? 0 : Math.abs(d.dw)), Math.abs(d.dh), Math.abs(d.dfs) * 2, (a_lh_ok(it, m) ? Math.abs(d.dlh) : 0)) });
  }
  const bad = rows.filter((r) => r.worst > TOL);
  failures += bad.length;
  const firstY = rows.find((r) => Math.abs(r.dy) > TOL);
  lines.push(`## ${width}px`, ``, `Page height: source ${a.height}, rebuilt ${b.height} (Δ ${b.height - a.height}). Matched ${rows.length} elements, ${bad.length} outside tolerance. Not found in the rebuild: ${unmatched.join(', ') || 'none'}.`, ``);
  lines.push(`First y gap: ${firstY ? `"${firstY.key}" is ${firstY.dy}px off (source y ${firstY.a.y}, rebuilt y ${firstY.b.y}). Fix this one first.` : 'none'}`, ``);
  lines.push(`| element | source x,y w×h fs/lh | rebuilt x,y w×h fs/lh | Δx | Δw | Δh | Δfont | Δlh | Δy |`, `| --- | --- | --- | --- | --- | --- | --- | --- | --- |`);
  for (const r of [...rows].sort((p, q) => q.worst - p.worst).slice(0, 20)) {
    const f = (o) => `${o.x},${o.y} ${o.w}×${o.h} ${o.fs}/${o.lh}`;
    lines.push(`| ${r.tag} "${r.key}" | ${f(r.a)} | ${f(r.b)} | ${r.dx} | ${r.dw} | ${r.dh} | ${r.dfs} | ${r.dlh} | ${r.dy} |`);
  }
  lines.push(``);
  console.log(`${width}px: ${rows.length} matched, ${bad.length} outside ±${TOL}, page height Δ ${b.height - a.height}, first y gap: ${firstY ? `${firstY.key} (${firstY.dy})` : 'none'}`);
}
await browser.close();
writeFileSync(`${OUT}/report.md`, lines.join('\n'));
console.log(`report: ${OUT}/report.md`);
process.exit(failures ? 2 : 0);
