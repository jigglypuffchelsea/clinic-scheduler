// 改版前後對照，兩件事：
// 一、用舊版成品在瀏覽器裡寫出資料，再讓新版打開同一份：資料不能變、要照常存檔、舊分頁不能把新資料蓋掉。
// 二、兩版各走一遍主要畫面，截圖逐像素比對，列出哪些畫面變了。這次改版不該動到的畫面，這裡要是 0 張。
// 用法：git show <上一版 commit>:index.html > 舊版.html
//      PLAYWRIGHT=/path/to/playwright/index.mjs node tools/verify-upgrade.mjs 舊版.html index.html [存放不同畫面的資料夾]
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const { chromium } = await import(process.env.PLAYWRIGHT ?? 'playwright');
const [oldFile, newFile, outDir] = process.argv.slice(2);
if (!oldFile || !newFile) { console.error('用法：node tools/verify-upgrade.mjs <舊版 index.html> <新版 index.html> [存放不同畫面的資料夾]'); process.exit(2); }
const OLD = pathToFileURL(resolve(oldFile)).href, NEW = pathToFileURL(resolve(newFile)).href;
const KEY = 'clinic-scheduler.v1', NOW = new Date('2026-12-22T15:00:00+08:00');
const CODE = '下午 3:01 助理 A\n【排休回傳】2027 年 1 月\nSR1.2701.a1.uxc9.149x6o.0.tqfnc0.-.7kvviw';
const STOPPED = /讀不出來|讀不懂|停止存檔|不會存檔|打不開/;
const b = await chromium.launch();
let bad = 0;
const ok = (n, c, x = '') => { if (!c) bad++; console.log(`${c ? 'PASS' : 'FAIL'} ${n} ${x}`); };
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);

// ── 一、資料升級
const mk = async (url) => {
  const c = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-TW' }), p = await c.newPage();
  p.setDefaultTimeout(5000); p.errs = []; p.on('pageerror', (e) => p.errs.push(e.message));
  await p.clock.setFixedTime(NOW);
  p.open = async (h) => { await p.goto('about:blank'); await p.goto(url + h); await p.waitForSelector('h1'); await p.waitForTimeout(150); };
  p.keys = () => p.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('clinic-scheduler')).map((k) => [k, localStorage.getItem(k)])));
  p.state = () => p.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY);
  p.put = (o) => p.evaluate((x) => { localStorage.clear(); for (const [k, v] of Object.entries(x)) localStorage.setItem(k, v); }, o);
  p.said = () => p.locator('main').innerText();
  return p;
};
const redo = async (p) => { await p.waitForTimeout(120); const x = p.locator('.sheet').getByRole('button', { name: '整個月重排' }); if (await x.count()) await x.click(); await p.waitForTimeout(300); };
const pasteLeave = async (p) => { await p.open('#/leave'); await p.locator('textarea').fill(CODE); await p.getByRole('button', { name: '讀取排休', exact: true }).click(); await p.waitForTimeout(150); };
const dropHelper = async (p, nth) => { await p.locator('.day .slot').nth(nth).click(); await p.locator('.panel .role', { hasText: '跟診助理' }).locator('.chip').first().click(); await p.waitForTimeout(150); };

// 舊版：排班、貼一筆排休、還原一次備份（留下「上一份」）、手動改一診（鎖定並缺一位）
const o = await mk(OLD);
await o.open('#/roster'); await o.getByRole('button', { name: '自動排班', exact: true }).click(); await redo(o);
const backup = await o.state();
await pasteLeave(o);
await o.open('#/settings'); await o.locator('input[type=file]').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) }); await o.waitForTimeout(400);
await pasteLeave(o);
await o.open('#/roster'); await dropHelper(o, 8);
await o.open('#/roster');
const old = await o.keys(), oldS = JSON.parse(old[KEY]);
const locked = Object.values(oldS.schedule).flatMap((d) => Object.values(d)).filter((a) => a.locked).length;
ok('舊版寫出的資料：有班表、鎖定的診、排休、上一份', locked > 0 && Object.keys(oldS.leaves).length > 0 && !!old['clinic-scheduler.prev'], `版本 ${oldS.schemaVersion}；鍵 ${Object.keys(old).map((k) => k.replace('clinic-scheduler', '')).join(' ')}；鎖定 ${locked} 診`);

// 新版打開同一份
const n = await mk(NEW);
await n.open('#/roster'); await n.put(old); await n.open('#/roster');
const after = await n.keys(), newS = JSON.parse(after[KEY]);
ok('新版打開：沒有讀不出來或停止存檔的提示，沒有程式錯誤', !STOPPED.test(await n.said()) && !n.errs.length, n.errs.join('；'));
ok('班表、排休、人員、門診設定都沒有變', same(newS.schedule, oldS.schedule) && same(newS.leaves, oldS.leaves) && same(newS.staff, oldS.staff) && same(newS.config, oldS.config));
ok('其他儲存（說明、上一份）沒有被動到', after['clinic-scheduler.meta'] === old['clinic-scheduler.meta'] && after['clinic-scheduler.prev'] === old['clinic-scheduler.prev']);
const added = Object.keys(newS.rules).filter((k) => !(k in oldS.rules));
ok('原有規則的設定都沒有變', Object.keys(oldS.rules).every((k) => same(newS.rules[k], oldS.rules[k])), `存檔版本 ${oldS.schemaVersion} → ${newS.schemaVersion}${added.length ? `；多了規則 ${added.join('、')}` : ''}`);
await dropHelper(n, 12);
const edited = await n.state();
ok('改一診後照常存檔', !same(edited.schedule, oldS.schedule) && !STOPPED.test(await n.said()), `存成版本 ${edited.schemaVersion}`);
await n.open('#/settings'); const back = n.getByRole('button', { name: '換回來', exact: true });
ok('「回到上一份資料」還在', (await back.count()) === 1);
await back.click(); await n.waitForTimeout(300);
const swapped = await n.state();
ok('換回上一份（舊版留下的）讀得進來', swapped.staff.length === oldS.staff.length && Object.keys(swapped.schedule).length > 0 && !STOPPED.test(await n.said()) && !n.errs.length, n.errs.join('；'));

// 反過來：資料已經被新版存成較新的版本，還開著的舊分頁不能把它蓋掉
if (edited.schemaVersion > oldS.schemaVersion) {
  const v = await n.keys(), t = await mk(OLD);
  await t.open('#/roster'); await t.put(v); await t.open('#/roster');
  const said = await t.said();
  await dropHelper(t, 8).catch(() => {});
  ok('舊版頁面遇到較新的資料：提示並停止存檔，資料原封不動', STOPPED.test(said) && (await t.keys())[KEY] === v[KEY], said.match(/[^\n]*停止存檔[^\n]*/)?.[0]?.slice(0, 50) ?? '');
} else console.log('（資料版本沒有變，略過舊分頁的檢查）');

// ── 二、畫面比對
const walk = async (url, W, H) => {
  const wide = W >= 900, c = await b.newContext({ viewport: { width: W, height: H }, locale: 'zh-TW', ...(wide ? {} : { isMobile: true, hasTouch: true }) }), p = await c.newPage(), out = {}, errs = [];
  p.setDefaultTimeout(5000); p.on('pageerror', (e) => errs.push(e.message));
  await c.addInitScript(() => { try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__clip = t; } } }); } catch {} });
  await p.clock.setFixedTime(NOW);
  const open = async (h) => { await p.goto('about:blank'); await p.goto(url + h); await p.waitForSelector('h1'); await p.waitForTimeout(200); };
  // 滑鼠移到角落，免得停在某一格上多出一塊底色
  const shot = async (k, full = true) => { if (wide) await p.mouse.move(3, H - 3); await p.waitForTimeout(450); await p.evaluate(() => document.activeElement?.blur?.()); out[k] = await p.screenshot({ fullPage: full, animations: 'disabled', caret: 'hide' }); };
  const step = async (k, fn) => { try { await fn(); } catch (e) { out[k] = Buffer.from('ERR ' + String(e.message).split('\n')[0]); } };
  const pick = async () => { if (wide) await p.locator('.day .slot').nth(8).click(); else { await p.locator('.cday', { hasText: /^14/ }).click(); await p.waitForTimeout(250); await p.locator('.day-detail .row-btn').first().click(); } await p.waitForTimeout(250); };
  await open('#/roster'); await shot('01班表-範例');
  await p.getByRole('button', { name: '自動排班', exact: true }).click(); await p.waitForTimeout(200);
  const again = p.locator('.sheet').getByRole('button', { name: '整個月重排' }); if (await again.count()) await again.click(); await p.waitForTimeout(300);
  await open('#/roster'); await shot('02班表-重排後');
  await step('03編輯', async () => { await pick(); await shot('03編輯', false); });
  await step('04編輯-名單', async () => { await p.locator('.role', { hasText: '跟診助理' }).locator('.link').first().click(); await shot('04編輯-名單', false); });
  await step('05編輯-拿掉一位', async () => { await p.locator('.role', { hasText: '跟診助理' }).locator('.chip').first().click(); await shot('05編輯-拿掉一位', false); });
  await open('#/roster'); await shot('06班表-鎖定又缺人');
  for (const v of ['總表', '人員']) await step(`07${v}`, async () => { await open('#/roster'); await p.locator('.segmented button', { hasText: v }).click(); await shot(`07${v}`); });
  await step('08列印', async () => { await open('#/roster'); await p.emulateMedia({ media: 'print' }); await shot('08列印'); await p.emulateMedia({ media: 'screen' }); });
  await step('09排休', async () => { await open('#/leave'); await p.locator('textarea').fill(CODE); await p.getByRole('button', { name: '讀取排休', exact: true }).click(); await shot('09排休'); });
  for (const h of ['hours', 'rules']) await step(`10${h}`, async () => { await open('#/' + h); await shot(`10${h}`); });
  await step('11設定-人員視窗', async () => {
    await open('#/settings');
    for (const who of ['醫師 A', '助理 B']) { await p.locator('.row-btn', { hasText: who }).first().click(); await p.waitForTimeout(200); out[`11設定-${who}`] = await p.locator('.sheet').screenshot({ animations: 'disabled' }); await p.locator('.sheet').getByLabel('關閉').click(); await p.waitForTimeout(200); }
  });
  await step('12員工', async () => {
    await open('#/leave'); await p.getByRole('button', { name: '複製訊息和連結' }).click(); await p.waitForTimeout(200);
    const link = (await p.evaluate(() => window.__clip)).match(/#L\.\S+/)[0];
    await p.goto('about:blank'); await p.goto(url + link); await p.waitForSelector('h1'); await shot('12員工-選名字');
    await p.getByRole('button', { name: '助理 A' }).click(); await shot('13員工-月曆');
    const days = p.locator('.lcal button:not([disabled]), .leave-cal button:not([disabled])'); for (const i of [2, 6, 11]) await days.nth(i).click(); await shot('14員工-選好');
  });
  out.__errs = Buffer.from(errs.join('；')); await c.close(); return out;
};
// 兩張圖差幾個像素、差在哪：丟進空白頁用 canvas 比
const cmp = await (await b.newContext()).newPage();
const diff = (x, y) => cmp.evaluate(async ([s1, s2]) => {
  const load = (s) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = 'data:image/png;base64,' + s; });
  const [i1, i2] = await Promise.all([load(s1), load(s2)]);
  if (i1.width !== i2.width || i1.height !== i2.height) return `尺寸不同 ${i1.width}x${i1.height} → ${i2.width}x${i2.height}`;
  const px = (i) => { const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height).data; };
  const d1 = px(i1), d2 = px(i2); let n = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
  for (let k = 0; k < d1.length; k += 4) if (d1[k] !== d2[k] || d1[k + 1] !== d2[k + 1] || d1[k + 2] !== d2[k + 2] || d1[k + 3] !== d2[k + 3]) { n++; const q = k / 4, xx = q % i1.width, yy = (q / i1.width) | 0; x0 = Math.min(x0, xx); y0 = Math.min(y0, yy); x1 = Math.max(x1, xx); y1 = Math.max(y1, yy); }
  return n ? `${n} 個像素不同，範圍 (${x0},${y0})–(${x1},${y1})，圖 ${i1.width}x${i1.height}` : '';
}, [x.toString('base64'), y.toString('base64')]);
const failed = (v) => !v || v.subarray(0, 4).toString() === 'ERR ';
let equal = 0, changed = 0;
for (const [W, H] of [[1440, 900], [1024, 768], [390, 844]]) {
  const [a, z] = await Promise.all([walk(OLD, W, H), walk(NEW, W, H)]);
  for (const k of [...new Set([...Object.keys(a), ...Object.keys(z)])].sort()) {
    if (k === '__errs') { ok(`${W} 寬走完畫面沒有程式錯誤`, !a[k].length && !z[k].length, `${a[k]} ${z[k]}`.trim()); continue; }
    if (failed(a[k]) || failed(z[k])) { ok(`${W} ${k} 兩版都截得到`, false, `舊：${a[k]?.subarray(0, 80) ?? '沒有'}｜新：${z[k]?.subarray(0, 80) ?? '沒有'}`); continue; }
    const d = a[k].equals(z[k]) ? '' : await diff(a[k], z[k]);
    if (!d) { equal++; continue; }
    changed++; console.log(`畫面不同 ${W} ${k}：${d}`);
    if (outDir) { mkdirSync(outDir, { recursive: true }); writeFileSync(`${outDir}/${W}-${k}-舊.png`, a[k]); writeFileSync(`${outDir}/${W}-${k}-新.png`, z[k]); }
  }
}
console.log(`畫面比對（1440、1024、390 三種寬度）：相同 ${equal} 張，不同 ${changed} 張`);
console.log(bad ? `有 ${bad} 項沒過` : '資料升級全部通過');
await b.close();
process.exit(bad ? 1 : 0);
