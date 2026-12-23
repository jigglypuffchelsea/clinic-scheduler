// 容易弄丟資料或排錯人的情境，在真的瀏覽器裡對成品跑一次。所有對外連線都會攔下來。
// 用法：PLAYWRIGHT=/path/to/playwright/index.mjs node tools/verify-edges.mjs file:///完整路徑/index.html
const { chromium, devices } = await import(process.env.PLAYWRIGHT ?? 'playwright');
const url = process.argv[2], b = await chromium.launch();
let bad = 0;
const ok = (n, c, x = '') => { if (!c) bad++; console.log(`${c ? 'PASS' : 'FAIL'} ${n} ${x}`); };
const YM = '2027-01', KEY = 'clinic-scheduler.v1';
const open = async (ctx, hash = '#/roster') => {
  const p = await ctx.newPage(); p.setDefaultTimeout(4000);
  p.outside = []; p.errors = [];
  p.on('pageerror', (e) => p.errors.push(e.message));
  await ctx.route((u) => !u.href.startsWith(url) && !u.protocol.startsWith('blob') && !u.protocol.startsWith('data'), (r) => { p.outside.push(r.request().url()); return r.abort(); });
  await p.clock.setFixedTime(new Date('2026-12-22T15:00:00+08:00'));
  await p.goto(url + hash); await p.waitForSelector('h1'); return p;
};
const S = (p) => p.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY);
const go = async (p, h) => { await p.evaluate((x) => { location.hash = `#/${x}`; }, h); await p.waitForTimeout(80); };
const text = (p, s) => p.locator(s).first().innerText();
const click = (p, name, exact = true) => p.getByRole('button', { name, exact }).first().click();
const addStaff = async (p, i, name) => { await p.getByRole('button', { name: '新增', exact: true }).nth(i).click(); await p.locator('.sheet input[type=text]').fill(name); await p.keyboard.press('Enter'); await p.waitForTimeout(80); };
/** 已經排好的月份再排一次，會先問 */
const redo = async (p) => { await p.waitForTimeout(100); const b = p.locator('.sheet').getByRole('button', { name: '整個月重排' }); if (await b.count()) await b.click(); await p.waitForTimeout(250); };
const removeStaff = async (p, name) => { await p.locator('.row-btn', { hasText: name }).first().click(); await click(p, '移除這個人'); await p.waitForTimeout(60); };
const paste = async (p, t) => { await p.locator('textarea').fill(t); await click(p, '讀取排休'); await p.waitForTimeout(80); return text(p, '.import-result'); };
const restore = async (p, obj) => { await p.locator('input[type=file]').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(obj)) }); await p.waitForTimeout(150); };

const jobs = {
  async 人員異動() {
    const c = await b.newContext({ viewport: { width: 1440, height: 900 } }), p = await open(c, '#/settings');
    await click(p, '清掉範例，重新開始'); await click(p, '清掉範例'); await p.waitForTimeout(80);
    await addStaff(p, 0, '王醫師'); await addStaff(p, 1, '小美'); await addStaff(p, 2, '阿珍');
    await go(p, 'leave'); const href = await p.locator('a', { hasText: '打開看看' }).getAttribute('href');
    const e = await open(c, href.slice(href.indexOf('#'))); await click(e, '小美', false); await e.locator('.lday:not(:disabled)').nth(3).click(); await click(e, '產生回傳訊息'); const msg = await text(e, '.message');
    ok('電腦送出後不留草稿', !(await e.evaluate(() => Object.keys(localStorage).some((k) => k.includes('draft')))));
    ok('貼回小美的排休', /已收到 1 人：小美/.test(await paste(p, msg)));
    await go(p, 'settings'); await removeStaff(p, '小美'); await addStaff(p, 1, '新人阿華');
    ok('新人不會接到離職者的排休', Object.keys((await S(p)).leaves).length === 0);
    await go(p, 'leave'); ok('離職者的舊回傳不會算到新人', /找不到對應的員工/.test(await paste(p, msg)));
    ok('沒有程式錯誤', !p.errors.length && !e.errors.length, p.errors.concat(e.errors).join());
  },
  async 停用與鎖定() {
    const c = await b.newContext({ viewport: { width: 1440, height: 900 } }), p = await open(c);
    const has = (s) => Object.entries(s.schedule).filter(([, d]) => ['m', 'a', 'e'].some((x) => d[x].assistants.includes('a2'))).length;
    const n = has(await S(p)); await go(p, 'settings'); await removeStaff(p, '助理 B');
    ok('還有班的人，移除前先說會空出幾天', new RegExp(`還有 ${n} 天的班`).test(await text(p, '.sheet .confirm')), `${n} 天`);
    await click(p, '移除並空出這些班'); await p.waitForTimeout(100);
    ok('移除後未來的班空出來', has(await S(p)) === 0);
    await go(p, 'roster'); ok('空出來的位置列為缺人', /缺人/.test(await text(p, '.panel')));
    await p.getByLabel('復原上一步').click(); await p.waitForTimeout(80); ok('可以復原', has(await S(p)) === n);
  },
  async 還原備份() {
    const c = await b.newContext({ viewport: { width: 1440, height: 900 } }), p = await open(c, '#/settings'), s = await S(p);
    const cut = structuredClone(s); delete cut.config.dayOverrides; delete cut.config.sessions.e; cut.rules['C-DAILY'] = null; cut.staff = cut.staff.slice(0, 12);
    await restore(p, cut); await p.reload(); await p.waitForSelector('h1');
    for (const h of ['roster', 'leave', 'hours', 'rules', 'settings']) { await go(p, h); ok(`不完整的備份還原後 ${h} 打得開`, (await p.locator('main h1').first().isVisible()) && !/打不開/.test(await text(p, 'main'))); }
    await click(p, '換回來'); await p.waitForTimeout(80); ok('可以換回還原前的資料', (await S(p)).staff.length === s.staff.length);
    await p.evaluate((k) => localStorage.setItem(k, '{"schemaVersion":1,"staff":5}'), KEY); await p.reload(); await p.waitForSelector('h1');
    ok('讀不出來的舊資料會保留並提示', /讀不出來/.test(await text(p, 'main')) && (await p.evaluate(() => localStorage.getItem('clinic-scheduler.unreadable'))) === '{"schemaVersion":1,"staff":5}');
  },
  async 兩個分頁() {
    const c = await b.newContext({ viewport: { width: 1440, height: 900 } }), A = await open(c, '#/settings'), B = await open(c, '#/leave');
    await click(A, '清掉範例，重新開始'); await click(A, '清掉範例'); await addStaff(A, 0, '王醫師'); await B.waitForTimeout(150);
    await B.locator('input[type=date]').fill('2026-12-28'); await B.locator('input[type=date]').blur(); await B.waitForTimeout(150);
    await A.reload(); await A.waitForSelector('h1'); ok('另一個分頁不會把範例標記寫回來', (await A.locator('.banner').count()) === 0);
    await addStaff(A, 1, '小美'); await B.waitForTimeout(150);
    ok('截止日沒有被蓋掉', (await A.evaluate(() => JSON.parse(localStorage.getItem('clinic-scheduler.meta')).deadline['2027-01'])) === '2026-12-28');
    await go(B, 'roster'); ok('對方改過後，這邊的復原作廢', await B.getByLabel('復原上一步').isDisabled());
    ok('兩邊資料一致', (await S(B)).staff.length === 2);
    await go(B, 'roster'); await B.locator('.day .slot').first().click(); await B.locator('.role').first().getByRole('button', { name: '加人' }).click(); await B.locator('.candidates button').first().click(); await B.waitForTimeout(150);
    ok('自己剛做的修改，自己還能復原', await B.getByLabel('復原上一步').isEnabled());
  },
  async 排班說明() {
    const c = await b.newContext({ viewport: { width: 1440, height: 900 } }), p = await open(c, '#/leave');
    await p.locator('.row-btn', { hasText: '醫師 D' }).click(); await p.locator('.sheet .lday', { hasText: /^8/ }).first().click(); await p.keyboard.press('Escape');
    await click(p, '用這些排休排班'); await p.waitForTimeout(80); await redo(p);
    ok('醫師請假沒開的診有說明', /醫師 D.*請假/.test(await text(p, '.panel')));
    for (let i = 0; i < 12; i++) await p.getByLabel('下個月').click();
    ok('沒有國定假日資料的年份會提醒', /2028 年的國定假日還沒收錄/.test(await text(p, 'main')));
  },
  async 手動先排() {
    const c = await b.newContext({ viewport: { width: 1440, height: 900 } }), p = await open(c);
    await p.getByLabel('下個月').click(); await p.locator('.day .slot').nth(3).click();
    await p.locator('.role', { hasText: '醫師' }).first().getByRole('button', { name: '加人' }).click(); await p.locator('.candidates button').first().click(); await p.waitForTimeout(60);
    const sel = async () => Object.entries((await S(p)).schedule).filter(([d]) => d.startsWith('2027-02')).flatMap(([d, x]) => ['m', 'a', 'e'].filter((k) => x[k].doctors.length).map((k) => [d, k, x[k].doctors.join()]));
    const [[d, k, who]] = await sel(); await click(p, '自動排班'); await p.waitForTimeout(80);
    ok('手動先排過會問要不要保留', /1 診已經手動排了人/.test(await text(p, '.sheet')));
    await click(p, '保留，排其他的'); await p.waitForTimeout(250); const day = (await S(p)).schedule[d][k];
    ok('保留的診沒被換掉，其他有排', day.doctors.join() === who && day.locked && (await sel()).length > 40);
  },
  async 當月重排() {
    const c = await b.newContext({ viewport: { width: 1440, height: 900 } }), p = await open(c);
    await p.getByLabel('上個月').click(); await click(p, '自動排班'); await p.waitForTimeout(80); await redo(p); const s = await S(p);
    await go(p, 'leave'); await p.locator('.row-btn', { hasText: '助理 A' }).click(); for (const n of [3, 4]) await p.locator('.sheet .lday:not(:disabled)').nth(n).click(); await p.keyboard.press('Escape');
    await click(p, '用這些排休排班'); await p.waitForTimeout(80); await redo(p); const t = await S(p), days = Object.keys(s.schedule).filter((d) => d.startsWith('2026-12') && d <= '2026-12-22');
    ok('重排不改已經上過的班', days.length === 22 && days.every((d) => JSON.stringify(s.schedule[d]) === JSON.stringify(t.schedule[d])));
  },
  async 收起面板() {
    const c = await b.newContext({ viewport: { width: 1440, height: 900 } }), p = await open(c), w = () => p.locator('.roster-main .month').first().evaluate((e) => Math.round(e.getBoundingClientRect().width));
    const w0 = await w(); await p.locator('.panel-close').click(); await p.waitForTimeout(80); const w1 = await w();
    ok('收起右側後班表變寬', w1 > w0 + 300 && (await p.locator('.panel').count()) === 0, `${w0} → ${w1}`);
    ok('收起後焦點在狀態按鈕上', await p.evaluate(() => document.activeElement?.classList.contains('status-pill')));
    await p.reload(); await p.waitForSelector('.slot'); ok('重新整理後維持收起', (await p.locator('.panel').count()) === 0);
    await p.locator('.day .slot').nth(9).click(); ok('收起時點一診仍可編輯', (await p.locator('.panel .editor').count()) === 1);
    await p.locator('.panel .role', { hasText: '跟診助理' }).locator('.chip').first().click(); await p.getByLabel('關閉編輯').click(); await p.waitForTimeout(80);
    ok('關掉編輯回到放大，缺人仍看得到', (await p.locator('.panel').count()) === 0 && /1 件要處理/.test(await text(p, '.status-pill')));
    await p.locator('.status-pill').click(); await p.waitForTimeout(80); ok('點狀態按鈕打開清單', /缺 1 位跟診助理/.test(await text(p, '.panel')));
  },
  async 讀不懂的資料() {
    const c = await b.newContext({ viewport: { width: 1440, height: 900 } }), p = await open(c), v2 = '{"schemaVersion":3,"new":true}', bad = '{"schemaVersion":1,"staff":7}', put = (v) => p.evaluate(([k, x]) => localStorage.setItem(k, x), [KEY, v]), main = () => p.evaluate((k) => localStorage.getItem(k), KEY);
    const q = await open(c), edit = async (x) => { await x.locator('.day .slot').nth(8).click(); await x.locator('.panel .role', { hasText: '跟診助理' }).locator('.chip').first().click(); await x.waitForTimeout(80); };
    await put(v2); await q.waitForTimeout(120); await edit(q); ok('別的分頁存了新版資料，舊分頁停止存檔', (await main()) === v2 && /停止存檔/.test(await text(q, 'main')));
    await p.reload(); await p.waitForSelector('h1'); await edit(p); ok('打開時就是新版資料，也不會蓋掉', (await main()) === v2 && /停止存檔/.test(await text(p, 'main')));
    await put(bad); await p.reload(); await p.waitForSelector('h1'); await p.reload(); await p.waitForSelector('h1'); ok('讀不出來的資料，重新整理後仍會提示，而且在畫面內', /讀不出來/.test(await text(p, 'main')) && (await p.locator('#main > .strip').evaluate((e) => e.getBoundingClientRect().top)) >= 0);
    const bad2 = '{"schemaVersion":1,"staff":8}'; await put(bad2); await p.reload(); await p.waitForSelector('h1'); await edit(p); ok('又壞一次時，兩份都留著', (await main()) === bad2 && (await p.evaluate(() => localStorage.getItem('clinic-scheduler.unreadable'))) === bad && /不會存檔/.test(await text(p, 'main')));
    await click(p, '下載好了，不用再提醒'); await p.waitForTimeout(60); await click(p, '下載好了，不用再提醒'); await p.waitForTimeout(60); ok('處理完恢復存檔，提示消失', (await S(p))?.staff.length === 21 && !(await p.locator('main .strip.error').count()));
  },
  async 範例改成自己的() {
    const c = await b.newContext({ viewport: { width: 1440, height: 900 } }), p = await open(c, '#/settings'); await addStaff(p, 1, '小安'); await click(p, '清掉範例，重新開始'); await click(p, '清掉範例'); await p.waitForTimeout(80); await p.reload(); await p.waitForSelector('h1');
    await click(p, '換回來'); await p.waitForTimeout(80); ok('在範例上改過的，清掉後還換得回來', (await S(p)).staff.some((s) => s.name === '小安'));
    await go(p, 'leave'); await p.locator('input[type=date]').fill('2026-12-28'); await p.locator('input[type=date]').blur(); await go(p, 'settings'); await click(p, '清除全部'); await p.locator('.sheet').getByRole('button', { name: '清除全部' }).click(); await p.waitForTimeout(80); await go(p, 'roster'); await p.getByLabel('復原上一步').click(); await p.waitForTimeout(80);
    ok('清除全部後復原，截止日也回來', (await p.evaluate(() => JSON.parse(localStorage.getItem('clinic-scheduler.meta')).deadline['2027-01'])) === '2026-12-28');
  },
  async 奇怪的回傳碼() {
    const c = await b.newContext({ viewport: { width: 1440, height: 900 } }), p = await open(c, '#/leave'), form = (await p.evaluate(() => { window.__c = ''; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__c = t; } } }); })), _ = await click(p, '複製訊息和連結');
    await p.waitForTimeout(80); const link = (await p.evaluate(() => window.__c)).match(/#L\.\S+/)[0], send = async (when, nth) => { const x = await b.newContext({ ...devices['iPhone 14'] }), q = await open(x, link); await q.clock.setFixedTime(new Date(when)); await q.getByRole('button', { name: '助理 A' }).click(); await q.locator('.lcal button:not([disabled]), .leave-cal button:not([disabled])').nth(nth).click(); await q.getByRole('button', { name: '用 LINE 回傳' }).click(); await q.waitForTimeout(150); const t = decodeURIComponent(q.outside.find((u) => u.includes('line.me')).split('text=')[1]); await x.close(); return t; };
    const [fast, fix] = await Promise.all([send('2099-01-01T00:00:00+08:00', 1), send('2026-12-22T16:00:00+08:00', 5)]); await paste(p, fast); const d1 = JSON.stringify((await S(p)).leaves['2027-01:a1'].days); await p.clock.setFixedTime(new Date('2026-12-22T16:30:00+08:00')); const msg = await paste(p, fix);
    ok('手機時間調快過，之後的更正仍收得到', JSON.stringify((await S(p)).leaves['2027-01:a1'].days) !== d1, msg.replace(/\s+/g, ' ').slice(0, 50));
  },
  async 月中才開始用() {
    const c = await b.newContext({ viewport: { width: 1440, height: 900 } }), p = await open(c); await p.getByLabel('上個月').click(); const add = async (label) => { await p.locator(`.day .slot[aria-label^="${label}"]`).first().click(); await p.locator('.panel .role').first().getByRole('button', { name: '加人' }).click(); await p.locator('.candidates button').first().click(); await p.waitForTimeout(60); };
    await add('12 月 7 日'); await add('12 月 28 日'); const s0 = await S(p); await click(p, '自動排班'); await p.waitForTimeout(80); ok('只問明天以後手動排的', /有 1 診已經手動排了人/.test(await text(p, '.sheet'))); await click(p, '全部重排'); await p.waitForTimeout(250); const s = await S(p);
    ok('過去的紀錄不動，也不會補上沒發生過的班', JSON.stringify(s.schedule['2026-12-07']) === JSON.stringify(s0.schedule['2026-12-07']) && !s.schedule['2026-12-08'] && !!s.schedule['2026-12-31']); await click(p, '自動排班'); await p.waitForTimeout(80); ok('再按一次會當成已經排過', /已經排過班了/.test(await text(p, '.sheet')));
  },
  async 新增人員() {
    const c = await b.newContext({ viewport: { width: 1440, height: 900 } }), p = await open(c, '#/settings'), n = async () => (await S(p)).staff.length, n0 = await n();
    await p.getByRole('button', { name: '新增', exact: true }).nth(1).click(); await p.keyboard.press('Escape'); await p.waitForTimeout(60);
    ok('沒填名字就關掉，不會多出空白的人', (await n()) === n0);
    await addStaff(p, 1, '助理 A'); ok('同名擋下來，原因寫在欄位下面', (await n()) === n0 && /已經有一位「助理 A」/.test(await text(p, '.sheet .field-error')));
    await p.locator('.sheet input[type=text]').fill('小安'); await p.keyboard.press('Enter'); await p.waitForTimeout(80); ok('改名後新增成功', (await n()) === n0 + 1 && !(await p.locator('.sheet').count()));
    await p.locator('.row-btn', { hasText: '小安' }).click(); const f = p.locator('.sheet input[type=text]'); await f.fill(''); await f.blur(); await p.waitForTimeout(60);
    ok('名字清空會退回原本的', (await f.inputValue()) === '小安' && (await S(p)).staff.at(-1).name === '小安');
    await p.locator('#off-days').fill('8'); await p.locator('#off-days').blur(); await p.waitForTimeout(60); ok('應休天數填太少會說差幾天', /少 3 天/.test(await text(p, '.sheet')));
    await click(p, '移除這個人'); await go(p, 'roster'); await p.getByLabel('上個月').click(); await click(p, '自動排班'); await p.waitForTimeout(80); await redo(p); await go(p, 'settings');
    await p.locator('.row-btn', { hasText: '助理 A' }).click(); await click(p, '移除這個人'); await click(p, '移除並空出這些班'); await p.waitForTimeout(80);
    await p.locator('.row', { hasText: '助理 A' }).getByRole('button', { name: '恢復' }).click(); await p.waitForTimeout(60); ok('移除的人可以恢復', (await S(p)).staff.find((s) => s.id === 'a1').active);
  },
  async 改門診設定() {
    const c = await b.newContext({ viewport: { width: 1440, height: 900 } }), p = await open(c); await p.getByLabel('上個月').click(); await click(p, '自動排班'); await p.waitForTimeout(80); await redo(p);
    const hrs = async () => { await go(p, 'hours'); return text(p, '.hours tbody'); }, h0 = await hrs();
    await go(p, 'settings'); const end = p.locator('input[type=time]').nth(1); await end.fill('13:00'); await end.blur(); await p.waitForTimeout(80);
    ok('有過去的班表時，先問從什麼時候開始', /從什麼時候開始/.test(await text(p, '.sheet')) && (await S(p)).config.sessions.m.end === '12:30');
    await click(p, '明天起'); await p.waitForTimeout(80); const s = await S(p); ok('舊設定留到今天為止', s.config.sessions.m.end === '13:00' && s.config.history?.[0].until === '2026-12-22' && s.config.history[0].sessions.m.end === '12:30');
    await end.fill('12:50'); await end.blur(); await p.waitForTimeout(80); ok('同一天再改不重複問、不重複存', !(await p.locator('.sheet').count()) && (await S(p)).config.history.length === 1);
    await end.fill('12:30'); await end.blur(); await p.waitForTimeout(80); ok('改回來後工時和原本一樣', (await hrs()) === h0);
    await go(p, 'settings'); await p.locator('.pattern-cell').first().click(); const opt = await p.locator('.sheet select').first().locator('option').allInnerTexts(); ok('固定門診可以選隔週，並寫出日期', opt.filter((x) => /^隔週，從 \d+\/\d+（一）起$/.test(x)).length === 2, opt.join('｜'));
  },
  async 只補缺的() {
    const c = await b.newContext({ viewport: { width: 1440, height: 900 } }), p = await open(c), s0 = await S(p);
    await p.locator('.day .slot').nth(20).click(); await p.locator('.panel .role', { hasText: '跟診助理' }).locator('.chip').first().click(); await p.getByRole('switch', { name: '鎖定這一診' }).click(); await p.waitForTimeout(60);
    const s1 = await S(p), hit = Object.keys(s1.schedule).flatMap((d) => ['m', 'a', 'e'].map((k) => d + k)).filter((x) => JSON.stringify(s0.schedule[x.slice(0, 10)]?.[x[10]]) !== JSON.stringify(s1.schedule[x.slice(0, 10)]?.[x[10]]));
    await click(p, '自動排班'); await p.waitForTimeout(80); await click(p, '只補這 1 診'); await p.waitForTimeout(250); const s2 = await S(p), d = hit[0].slice(0, 10), k = hit[0][10];
    const same = Object.keys(s1.schedule).every((x) => ['m', 'a', 'e'].every((y) => (x === d && y === k) || JSON.stringify(s1.schedule[x][y]) === JSON.stringify(s2.schedule[x][y])));
    ok('只補缺人的那一診，其他完全不動', hit.length === 1 && same && s2.schedule[d][k].assistants.length + s2.schedule[d][k].floaters.length >= s2.schedule[d][k].doctors.length);
    await p.locator('.day .slot').nth(20).click(); const sw = p.getByRole('switch', { name: '這天開早診' }), keep = JSON.stringify((await S(p)).schedule[d].m); await sw.click(); await p.waitForTimeout(60); await sw.click(); await p.waitForTimeout(60); ok('關診再打開，原本的人還在', JSON.stringify((await S(p)).schedule[d].m) === keep);
    await p.keyboard.press('Escape'); await p.waitForTimeout(60); ok('Esc 關掉右側編輯', !(await p.locator('.panel .editor').count()));
    const slot = p.locator('.day .slot').nth(12); await slot.focus(); await p.keyboard.press('Enter'); await p.waitForTimeout(80); const inside = await p.evaluate(() => !!document.activeElement?.closest('.panel')); await p.keyboard.press('Escape'); await p.waitForTimeout(80);
    ok('鍵盤打開後焦點進右側，Esc 回到原本那一格', inside && (await slot.evaluate((e) => e === document.activeElement)));
    await click(p, '輸出'); await p.keyboard.press('Escape'); await p.waitForTimeout(60); ok('輸出選單 Esc 後焦點回按鈕', await p.evaluate(() => document.activeElement?.textContent.startsWith('輸出')));
  },
  async 備份設定() {
    const c = await b.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true }), p = await open(c, '#/leave'); await p.locator('input[type=date]').fill('2026-12-28'); await p.locator('input[type=date]').blur();
    await go(p, 'settings'); await p.locator('input[type=url]').fill('https://example.com/s/'); await p.locator('input[type=url]').blur(); await p.waitForTimeout(60);
    const [d] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: /下載/ }).first().click()]), file = await d.path();
    const q = await open(await b.newContext({ viewport: { width: 1440, height: 900 } }), '#/settings'); await q.locator('input[type=file]').first().setInputFiles({ name: 'b.json', mimeType: 'application/json', buffer: (await import('node:fs')).readFileSync(file) }); await q.waitForTimeout(200);
    const m = await q.evaluate(() => JSON.parse(localStorage.getItem('clinic-scheduler.meta'))); ok('備份帶著最晚回傳日和員工連結', m.deadline['2027-01'] === '2026-12-28' && m.employeeUrl === 'https://example.com/s/' && m.lastBackup === '2026-12-22', JSON.stringify(m)); ok('還原時說出員工連結會開到哪', /example\.com\/s/.test(await text(q, '.toast')));
  },
  async 下載的班表() {
    const c = await b.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true }), p = await open(c, '#/leave');
    const href = await p.locator('a', { hasText: '打開看看' }).getAttribute('href'), e = await open(c, href.slice(href.indexOf('#')));
    await click(e, '助理 A', false); await e.locator('.lday:not(:disabled)').nth(3).click(); await click(e, '選特休'); await e.locator('.lday:not(:disabled)').nth(8).click(); await click(e, '產生回傳訊息');
    ok('貼回助理 A 的排休和特休', /已收到 1 人：助理 A/.test(await paste(p, await text(e, '.message'))));
    await go(p, 'roster'); await click(p, '自動排班'); await redo(p); await click(p, '人員'); await p.waitForSelector('table.people');
    const screen = await p.evaluate(() => ({
      head: [...document.querySelectorAll('table.people thead th')].map((th) => [...th.children].map((x) => x.textContent)),
      groups: [...document.querySelectorAll('table.people .role-row')].map((x) => x.textContent),
      people: [...document.querySelectorAll('table.people tbody tr:not(.role-row)')].map((tr) => ({ name: tr.querySelector('th').firstChild.textContent, cells: [...tr.querySelectorAll('.pcell')].map((x) => x.title), sums: [...tr.querySelectorAll('td.sum')].map((x) => x.textContent) })),
    }));
    await click(p, '輸出'); const [d] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: '下載 Excel 可開的 CSV' }).click()]);
    const bytes = (await import('node:fs')).readFileSync(await d.path()), raw = bytes.toString('utf8');
    ok('下載檔開頭有 BOM、換行是 CRLF', bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf && !/[^\r]\n/.test(raw) && raw.includes('\r\n'), d.suggestedFilename());
    // 名字可能有逗號和引號，照 CSV 規則拆
    const rows = raw.slice(1).split('\r\n').map((line) => { const out = []; let cur = '', q = false; for (let i = 0; i < line.length; i++) { const ch = line[i]; if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; });
    const days = screen.head.length - 3, want = (t) => (t.includes('，連續上班第') ? t.split('，')[0] : t === '特休' ? '特' : t === '排休' ? '休' : '');
    ok('下載檔每一列欄數一樣', rows.every((r) => r.length === days + 4), `${rows.length} 列`);
    ok('下載檔表頭是月份、日期和星期', rows[0][0] === '2027 年 1 月' && rows[1][0] === '人員' && screen.head.slice(1, days + 1).every((h, i) => rows[0][i + 1] === h[0] && rows[1][i + 1] === h[1]) && rows[0].slice(-3).join() === '工時,休天數,應休天數', rows[0].slice(0, 4).join());
    const isGroup = (r) => r.slice(1).every((v) => v === ''), body = rows.slice(2), people = body.filter((r) => !isGroup(r));
    ok('下載檔的職務分組和人員畫面一樣', body.filter(isGroup).map((r) => r[0]).join() === screen.groups.join() && people.length === screen.people.length, screen.groups.join());
    const diff = []; screen.people.forEach((s, i) => { const r = people[i]; if (r[0] !== s.name) diff.push(`${s.name}≠${r[0]}`); s.cells.forEach((t, j) => { if (r[j + 1] !== want(t)) diff.push(`${s.name} ${j + 1} 日：畫面「${t}」檔案「${r[j + 1]}」`); });
      const sum = r[days + 3] === '' ? r[days + 2] : `${r[days + 2]}／${r[days + 3]}`; if (r[days + 1] !== s.sums[0] || sum !== s.sums[1]) diff.push(`${s.name} 合計：畫面 ${s.sums.join(' ')} 檔案 ${r.slice(-3).join(' ')}`); });
    ok('下載檔每一格都和人員畫面一樣', diff.length === 0, diff.slice(0, 3).join('；') || `${screen.people.length} 人 × ${days} 天`);
    const a = people.find((r) => r[0] === '助理 A').slice(1, days + 1);
    ok('下載檔有上班、排休、特休三種格子', a.includes('休') && a.includes('特') && a.some((v) => /[早午晚]/.test(v)), a.join('|'));
    ok('沒有程式錯誤', !p.errors.length && !e.errors.length, p.errors.concat(e.errors).join());
  },
  async 錯誤畫面() {
    const c = await b.newContext({ viewport: { width: 1440, height: 900 } }), p = await open(c);
    await p.evaluate(() => { const f = Array.prototype.flatMap; Array.prototype.flatMap = function (...a) { if (location.hash === '#/leave') throw new Error('測試'); return f.apply(this, a); }; });
    await go(p, 'leave'); ok('某一頁出錯時有救援畫面，選單還在', /這一頁打不開/.test(await text(p, 'main')) && (await p.locator('.rail a').count()) === 5);
    await go(p, 'hours'); ok('其他頁照常可用', /工時/.test(await text(p, 'main h1')));
  },
  async 手機回傳() {
    const c = await b.newContext({ ...devices['iPhone 14'] }), p = await open(c, '#/leave');
    const href = await p.locator('a', { hasText: '打開看看' }).getAttribute('href'), e = await open(c, href.slice(href.indexOf('#')));
    await click(e, '助理 A'); await e.locator('.lday:not(:disabled)').nth(3).click(); await click(e, '用 LINE 回傳').catch(() => {}); await e.waitForTimeout(200);
    ok('手機只會開 LINE，沒有別的連線', e.outside.length > 0 && e.outside.every((u) => u.startsWith('https://line.me/R/share?text=')) && !p.outside.length, `${e.outside.length} 次`);
  },
  async 搭配模式() {
    const c = await b.newContext({ viewport: { width: 1440, height: 900 } }), p = await open(c, '#/leave');
    const link = () => p.locator('a', { hasText: '打開看看' }).getAttribute('href'), link0 = await link(), M = '.roster > :not(.print-only)';
    const sw = p.locator('.switch[aria-label="醫師固定搭配跟診助理"]'), shown = () => p.locator(`${M} .names.pairs`).count(), rows = () => p.getByRole('button', { name: /的跟診搭配/ }).count();
    const sched = async () => JSON.stringify((await S(p)).schedule), d1 = async () => (await S(p)).staff.find((x) => x.id === 'd1').pairing;
    await go(p, 'roster'); await click(p, '自動排班'); await redo(p);
    const s0 = await S(p), before = await sched();
    ok('預設關閉：班表照原本的樣子', (await shown()) === 0 && !s0.config.pairing && !/"pairs"/.test(before));
    await go(p, 'rules'); ok('關閉時警示頁不列搭配這一條', !/搭配/.test(await text(p, 'main')));
    await go(p, 'settings'); ok('開關預設是關的，不列醫師', (await sw.getAttribute('aria-checked')) === 'false' && (await rows()) === 0);
    await sw.click(); await p.waitForTimeout(80); ok('打開後列出每位醫師', (await S(p)).config.pairing === true && (await rows()) === 9);
    await go(p, 'roster'); ok('已經排好的月份直接改成一組一組顯示，排的人沒有變', (await shown()) > 0 && (await sched()) === before);
    await go(p, 'rules'); ok('打開後警示頁列出搭配這一條', /醫師和跟診助理的搭配/.test(await text(p, 'main')));
    await go(p, 'settings'); await p.getByRole('button', { name: /醫師 A的跟診搭配/ }).click();
    await p.getByRole('group', { name: '醫師 A和助理 A的搭配' }).getByRole('button', { name: '固定', exact: true }).click(); await p.getByRole('group', { name: '醫師 A和助理 B的搭配' }).getByRole('button', { name: '不搭配', exact: true }).click(); await p.locator('.sheet').getByLabel('關閉').click(); await p.waitForTimeout(80);
    ok('搭配設定存下來，清單看得到', JSON.stringify(await d1()) === '{"a1":"fixed","a2":"no"}' && /固定：助理 A；不搭配：助理 B/.test(await text(p, 'main')));
    await go(p, 'roster'); await click(p, '自動排班'); await redo(p);
    const s1 = await S(p), mine = Object.entries(s1.schedule).filter(([d]) => d.startsWith(YM)).flatMap(([d, day]) => Object.entries(day).map(([k, a]) => ({ d, k, a }))).filter((x) => x.a.doctors.includes('d1'));
    const fixed = mine.filter((x) => x.a.pairs?.d1?.[0] === 'a1'), banned = mine.filter((x) => x.a.pairs?.d1?.includes('a2'));
    ok('自動排班先排固定搭配、避開不搭配', fixed.length > mine.length / 2 && !banned.length && mine.every((x) => x.a.pairs?.d1?.length === 1), `${fixed.length}/${mine.length} 診由固定的助理跟診`);
    ok('由別人代班的診標「代」，沒有違規', (await p.locator(`${M} .month .sub`).count()) === mine.length - fixed.length && /沒有違規/.test(await text(p, '.panel')), `${mine.length - fixed.length} 診代班`);
    const first = fixed[0], slot = p.locator(`${M} .slot[aria-label*="醫師 A搭配助理 A"]`).first();
    await p.locator('.segmented button', { hasText: '總表' }).click(); ok('總表也是一位醫師一列', (await p.locator('.tpair').count()) > 0 && (await p.locator('.tpair .sub').count()) === mine.length - fixed.length);
    await p.locator('.segmented button', { hasText: '月曆' }).click(); await slot.click(); await p.getByRole('button', { name: '醫師 A的跟診，換人' }).click();
    const cand = p.locator('.pair-row .candidates button', { hasText: '助理 B' });
    ok('換人名單標出設定為不搭配的人，而且排在最後', /設定為不搭配/.test(await cand.innerText()) && /助理 B/.test(await p.locator('.pair-row .candidates button').last().innerText()));
    await cand.click(); await p.waitForTimeout(120);
    const a2 = (await S(p)).schedule[first.d][first.k];
    ok('手動排了不搭配的人：照排並鎖定', a2.pairs.d1[0] === 'a2' && a2.locked === true && (await p.locator('.pair-line .chip.bad').count()) === 1);
    await p.getByLabel('關閉編輯').click(); await p.waitForTimeout(80);
    ok('出現搭配警示，寫法不帶原因', /醫師 A 的跟診排了 助理 B，和搭配設定不符/.test(await text(p, '.panel')));
    ok('列印的班表不印警示和搭配設定', !/不符|不搭配|固定/.test(await p.locator('.print-only').evaluate((e) => e.textContent)) && /代/.test(await p.locator('.print-only').evaluate((e) => e.textContent)));
    await click(p, '自動排班'); await redo(p); ok('整個月重排時保留手動改過的那一診', (await S(p)).schedule[first.d][first.k].pairs.d1[0] === 'a2');
    await go(p, 'leave'); ok('員工連結不帶搭配設定', (await link()) === link0);
    await go(p, 'settings'); const withPairs = await S(p); await sw.click(); await p.waitForTimeout(80); const s3 = await S(p);
    ok('關掉：設定和班表上的搭配都留著', !s3.config.pairing && JSON.stringify(s3.staff) === JSON.stringify(withPairs.staff) && JSON.stringify(s3.schedule) === JSON.stringify(withPairs.schedule) && (await rows()) === 0);
    await go(p, 'roster'); ok('關掉：班表回到原本的顯示，搭配警示消失', (await shown()) === 0 && !/搭配設定不符/.test(await text(p, 'body')));
    await go(p, 'settings'); await sw.click(); await p.waitForTimeout(80); ok('再打開：設定還在', /固定：助理 A；不搭配：助理 B/.test(await text(p, 'main')));
    await removeStaff(p, '助理 B'); await click(p, '移除並空出這些班'); await p.waitForTimeout(100); ok('移除助理時，醫師對他的搭配設定一起清掉', JSON.stringify(await d1()) === '{"a1":"fixed"}' && /固定：助理 A$/m.test(await p.getByRole('button', { name: /醫師 A的跟診搭配/ }).innerText()));
    const wait = (on) => p.waitForFunction(([k, x]) => !!JSON.parse(localStorage.getItem(k)).config.pairing === x, [KEY, on]).catch(() => {});
    await restore(p, { ...s0, schemaVersion: 1 }); await wait(false); await p.reload(); await p.waitForSelector('h1'); const old = await S(p);
    ok('沒有搭配功能時的備份可以還原', old.schemaVersion === 2 && old.staff.length === s0.staff.length && !old.config.pairing && JSON.stringify(old.schedule) === before && !/讀不出來|打不開/.test(await text(p, 'main')));
    await restore(p, withPairs); await wait(true); await p.reload(); await p.waitForSelector('h1'); const back = await S(p);
    ok('有搭配設定的備份還原後設定和搭配都在', back.config.pairing === true && JSON.stringify(back.staff.find((x) => x.id === 'd1').pairing) === '{"a1":"fixed","a2":"no"}' && back.schedule[first.d][first.k].pairs.d1[0] === 'a2');
    ok('搭配模式全程沒有程式錯誤、沒有對外連線', !p.errors.length && !p.outside.length, p.errors.join('；'));
  },
};
// 搭配模式會連續重排好幾次，和其他情境一起跑會互搶，其他情境的等待時間會不夠，所以排在後面單獨跑
const run = ([n, f]) => f().catch((e) => ok(n, false, e.message.split('\n')[0])), alone = (n) => n === '搭配模式';
await Promise.all(Object.entries(jobs).filter(([n]) => !alone(n)).map(run));
for (const j of Object.entries(jobs).filter(([n]) => alone(n))) await run(j);
await b.close();
process.exit(bad ? 1 : 0);
