// 裝置矩陣：手機、平板、電腦各種尺寸，每個畫面都量（橫向溢出、跑出畫面的元素、太小的觸控目標、被導覽列蓋住的按鈕、過小文字）並截圖。
// 用法：PLAYWRIGHT=/path/to/playwright/index.mjs node tools/verify-devices.mjs chromium|webkit 截圖資料夾 網址
//   網址可以是 file:///完整路徑/index.html，或上線後的 https 網址（這時其他對外連線全部攔下）。
//   chromium 跑 Android 與電腦尺寸，webkit 跑 iPhone、iPad 與 Mac Safari。量測過了還是要打開截圖看。
import { mkdirSync, writeFileSync } from 'node:fs';
const { chromium, webkit, devices } = await import(process.env.PLAYWRIGHT ?? 'playwright');
const [engine, out, U] = process.argv.slice(2), base = /^https:/.test(U ?? '') ? U : null;
if (!out || !U) { console.error('用法：node tools/verify-devices.mjs chromium|webkit 截圖資料夾 網址'); process.exit(2); }
mkdirSync(out, { recursive: true });
const B = await (engine === 'webkit' ? webkit : chromium).launch();
const V = (w, h, touch = false, dpr = 1) => ({ viewport: { width: w, height: h }, ...(touch ? { isMobile: true, hasTouch: true } : {}), deviceScaleFactor: dpr });
const D = (n) => { const { defaultBrowserType, ...d } = devices[n]; return d; };
const targets = engine === 'webkit' ? [
  ['iPhone-SE', D('iPhone SE')], ['iPhone-14', D('iPhone 14')], ['iPhone-14-橫', D('iPhone 14 landscape')], ['iPhone-14-ProMax', D('iPhone 14 Pro Max')],
  ['iPad-Mini', D('iPad Mini')], ['iPad-Mini-橫', D('iPad Mini landscape')], ['iPad-gen7', D('iPad (gen 7)')], ['iPad-gen7-橫', D('iPad (gen 7) landscape')],
  ['iPad-Pro11', D('iPad Pro 11')], ['iPad-Pro11-橫', D('iPad Pro 11 landscape')], ['Mac-Safari-1440', V(1440, 900)],
] : [
  ['Android-360', V(360, 740, true, 2)], ['Pixel-7', D('Pixel 7')], ['Pixel-7-橫', D('Pixel 7 landscape')],
  ['GalaxyTab-S4', D('Galaxy Tab S4')], ['GalaxyTab-S4-橫', D('Galaxy Tab S4 landscape')], ['Android平板-800x1280', V(800, 1280, true, 1.5)],
  ['邊界-899', V(899, 700)], ['邊界-900', V(900, 700)], ['邊界-1100', V(1100, 760)], ['邊界-1200', V(1200, 760)],
  ['筆電-1280x720', V(1280, 720)], ['筆電-1366x768', V(1366, 768)], ['桌機-1440x900', V(1440, 900)], ['桌機-1920x1080', V(1920, 1080)], ['桌機-2560x1440', V(2560, 1440)],
];
const measure = () => {
  const W = innerWidth, H = innerHeight, r = { over: document.documentElement.scrollWidth - W, off: [], small: [], soft: [], covered: [], tiny: [] };
  const desc = (el) => `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : ''}「${(el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 14)}」`;
  const vis = (el) => { const b = el.getBoundingClientRect(), s = getComputedStyle(el); return b.width > 0 && b.height > 0 && s.visibility !== 'hidden' && s.opacity !== '0' && !el.closest('.sr, .print-only, .skip') && (!el.checkVisibility || el.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true })); };
  const modal = !!document.querySelector('dialog[open], .sheet'), atBottom = scrollY > 0 && scrollY + H >= document.documentElement.scrollHeight - 2;
  // 可點範圍可能用偽元素加大過：往外 6px 探一下
  const reach = (el, b, dx, dy) => { const x = b.left + b.width / 2 + dx, y = b.top + b.height / 2 + dy; return x > 0 && x < W && y > 0 && y < H && el.contains(document.elementFromPoint(x, y)) ? 6 : 0; };
  const scrolls = (el) => { for (let e = el.parentElement; e; e = e.parentElement) { const s = getComputedStyle(e); if (/(auto|scroll)/.test(s.overflowX) && e.scrollWidth > e.clientWidth + 1) return true; } return false; };
  const coarse = matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
  for (const el of document.querySelectorAll('body *')) {
    if (!vis(el)) continue;
    const b = el.getBoundingClientRect();
    if ((b.right > W + 1 || b.left < -1) && !scrolls(el) && r.off.length < 6) r.off.push(desc(el) + ` ${Math.round(b.left)}→${Math.round(b.right)}`);
    if (el.children.length === 0 && el.textContent.trim() && parseFloat(getComputedStyle(el).fontSize) < 11 && r.tiny.length < 6) r.tiny.push(desc(el) + ' ' + getComputedStyle(el).fontSize);
  }
  for (const el of document.querySelectorAll('button, a[href], select, input:not([type=hidden]), label.btn, [role=button], summary')) {
    if (!vis(el) || el.disabled) continue;
    const b = el.getBoundingClientRect();
    if (coarse && !(el.tagName === 'A' && el.closest('p, .fine, li')) && b.top >= 0 && b.bottom <= H && b.left >= 0 && b.right <= W) {
      const w = b.width + reach(el, b, -b.width / 2 - 6, 0) + reach(el, b, b.width / 2 + 6, 0), h = b.height + reach(el, b, 0, -b.height / 2 - 6) + reach(el, b, 0, b.height / 2 + 6);
      if (Math.min(w, h) < 24) r.small.push('太小 ' + desc(el) + ` ${Math.round(w)}x${Math.round(h)}`); else if (Math.min(w, h) < 40) r.soft.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} ${Math.round(w)}x${Math.round(h)}`);
    }
    // 在畫面內、卻點不到（被固定的導覽列或提示蓋住）
    const cx = b.left + b.width / 2, cy = b.top + b.height / 2;
    if (atBottom && !modal && cx > 0 && cx < W && cy > 0 && cy < H) { const top = document.elementFromPoint(cx, cy); if (top && !el.contains(top) && !top.contains(el) && !top.closest('label') && r.covered.length < 6) { const t = top.closest('.rail, .sticky-cta'); if (t && !t.contains(el)) r.covered.push(desc(el) + ' 被 ' + desc(t).slice(0, 30)); } }
  }
  r.small = [...new Set(r.small)].slice(0, 8);
  return r;
};
const BAD = '{"schemaVersion":1,"staff":7}';
const run = async ([name, opt]) => {
  const c = await B.newContext({ locale: 'zh-TW', ...opt }), lines = [], errs = [];
  await c.addInitScript(() => { try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__clip = t; } } }); } catch {} });
  if (base) await c.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()));
  const p = await c.newPage(); p.setDefaultTimeout(5000); p.on('pageerror', (e) => errs.push(String(e).slice(0, 120)));
  await p.clock.setFixedTime(new Date('2026-12-22T15:00:00+08:00'));
  const W = opt.viewport.width, wide = W >= 900;
  const open = async (hash) => { await p.goto('about:blank'); await p.goto(U + hash); await p.waitForSelector('h1'); await p.waitForTimeout(120); };
  const snap = async (state, bottom = false) => {
    await p.waitForTimeout(380);
    const shots = [[state, 0]]; if (bottom) shots.push([state + '-底', 1]);
    for (const [s, toBottom] of shots) {
      if (toBottom) { await p.evaluate(() => scrollTo(0, document.documentElement.scrollHeight)); await p.waitForTimeout(150); }
      const m = await p.evaluate(measure), bad = [];
      if (m.over > 0) bad.push(`橫向溢出 ${m.over}px`);
      if (m.off.length) bad.push('跑出畫面：' + m.off.join('、'));
      if (m.small.length) bad.push('觸控目標偏小：' + m.small.join('、'));
      if (m.covered.length) bad.push('被蓋住：' + m.covered.join('、'));
      if (m.tiny.length) bad.push('字太小：' + m.tiny.join('、'));
      lines.push({ dev: name, state: s, bad, soft: m.soft });
      await p.screenshot({ path: `${out}/${name}__${s}.png` });
    }
  };
  const step = async (state, hash, fn, bottom) => { try { await open(hash); if (fn) await fn(); await snap(state, bottom); } catch (e) { lines.push({ dev: name, state, bad: ['腳本走不下去：' + String(e.message).split('\n')[0].slice(0, 110)] }); } };
  await step('01班表', '#/roster', null, true);
  await step('02班表-點一診', '#/roster', async () => { if (wide) await p.locator('.day .slot').nth(8).click(); else { await p.locator('.cday', { hasText: /^14/ }).click(); await p.waitForTimeout(250); await p.locator('.day-detail .row-btn').first().click(); } });
  await step('03班表-總表', '#/roster', async () => { await p.locator('.segmented button', { hasText: '總表' }).click(); });
  await step('04班表-人員', '#/roster', async () => { await p.locator('.segmented button', { hasText: '人員' }).click(); });
  await step('05班表-輸出', '#/roster', async () => { await p.getByRole('button', { name: '輸出' }).click(); });
  await step('06排休', '#/leave', null, true);
  await step('07排休-代填', '#/leave', async () => { await p.locator('.row-btn').first().click(); });
  await step('08工時', '#/hours', null, true);
  await step('09警示', '#/rules', null, true);
  await step('10設定', '#/settings', null, true);
  await step('11設定-人員', '#/settings', async () => { await p.locator('.row-btn', { hasText: '助理 B' }).click(); });
  await step('12資料提示', '#/roster', async () => { await p.evaluate((v) => localStorage.setItem('clinic-scheduler.v1', v), BAD); await p.reload(); await p.waitForSelector('h1'); });
  await p.evaluate(() => localStorage.clear());
  // 員工端：從主管頁複製連結，再用同一台裝置打開
  try {
    await open('#/leave'); await p.getByRole('button', { name: '複製訊息和連結' }).click(); await p.waitForTimeout(200);
    const link = (await p.evaluate(() => window.__clip)).match(/#L\.\S+/)[0];
    await p.goto('about:blank'); await p.goto(U + link); await p.waitForSelector('h1'); await snap('13員工-選名字', true);
    await p.getByRole('button', { name: '助理 A' }).click(); await snap('14員工-月曆');
    const days = p.locator('.lcal button:not([disabled]), .leave-cal button:not([disabled])'); for (const i of [2, 6, 11]) await days.nth(i).click();
    await snap('15員工-選好', true);
  } catch (e) { lines.push({ dev: name, state: '員工端', bad: ['腳本走不下去：' + String(e.message).split('\n')[0].slice(0, 110)] }); }
  if (errs.length) lines.push({ dev: name, state: '程式錯誤', bad: errs });
  await c.close(); return lines;
};
const all = []; for (let i = 0; i < targets.length; i += 4) all.push(...(await Promise.all(targets.slice(i, i + 4).map(run)).then((x) => x.flat())));
await B.close();
const bad = all.filter((l) => l.bad.length);
writeFileSync(`${out}/result-${engine}.json`, JSON.stringify(all));
console.log(`${engine}：${targets.length} 台裝置 × ${new Set(all.map((l) => l.state)).size} 個畫面 = ${all.length} 次檢查，有狀況 ${bad.length} 次`);
for (const l of bad) console.log(`- ${l.dev}｜${l.state}：${l.bad.join('；')}`);
const soft = {}; for (const l of all) for (const x of l.soft ?? []) (soft[x] ??= new Set()).add(l.dev);
console.log('可點範圍 24–39px（過得了 WCAG AA 的 24px，但比 44px 小）：'); for (const [k, v] of Object.entries(soft)) console.log(`  ${k}｜${[...v].join('、')}`);
process.exit(bad.length ? 1 : 0);
