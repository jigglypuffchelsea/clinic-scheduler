/**
 * 完整操作流程測試，在瀏覽器裡對建置後的成品執行（會改動該網址的 localStorage，不要在正式使用的分頁跑）。
 * 用法：pnpm build 後以本機伺服器開 dist/，清空 localStorage、重新整理，再執行本檔，約 5 秒後讀 window.__flow。
 */
window.__flow = '';
(async () => {
  const out = [];
  const w = (ms = 60) => new Promise((r) => setTimeout(r, ms));
  const q = (s) => document.querySelector(s), qa = (s) => [...document.querySelectorAll(s)];
  const redo = async () => { const b = qa('.sheet button').find((x) => x.textContent === '整個月重排'); if (b) { b.click(); await w(250); } };
  const btn = (t) => qa('button,a').find((b) => b.textContent.includes(t));
  const set = (el, v) => {
    const P = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : el.tagName === 'SELECT' ? HTMLSelectElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(P.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const drop = (text) => {
    const dt = new DataTransfer(), i = q('input[type=file]');
    dt.items.add(new File([text], 'x.json'));
    i.files = dt.files;
    i.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const S = () => JSON.parse(localStorage.getItem('clinic-scheduler.v1'));
  const ok = (n, c, x = '') => out.push(`${c ? 'PASS' : 'FAIL'} ${n} ${x}`);
  const go = async (p) => { location.hash = `#/${p}`; await w(); };
  const alertsText = () => q('.panel')?.innerText.replace(/\s+/g, ' ') ?? '';
  try {
    location.hash = '#/roster'; await w(150);
    const ym = Object.keys(S().schedule)[0]?.slice(0, 7);
    ok('開啟就有範例班表', !!ym, ym);
    ok('畫面沒有診所名稱', !/牙醫|醫美|皮膚科|泌尿科/.test(document.documentElement.innerText + document.title), document.title);

    // 排休貼回
    await go('leave');
    const code = 'SR1.2701.a1.uxc9.149x6o.0.tqfnc0.-.7kvviw';
    set(q('textarea'), `下午 3:01 助理 A\n【排休回傳】2027 年 1 月\n${code}\n下午 3:02 主管 收到\nSR1.2701.a1.XXXX.0.tqfqau.-.bad`); await w();
    btn('讀取排休').click(); await w();
    ok('貼回 LINE 對話', !!S().leaves['2027-01:a1'], q('.import-result')?.innerText.replace(/\n+/g, ' / '));
    btn('用這些排休排班').click(); await w(200); await redo();
    const off = Object.keys(S().leaves['2027-01:a1'].days);
    ok('自動排班避開排休', off.length > 0 && off.every((d) => !['m', 'a', 'e'].some((s) => S().schedule[d]?.[s]?.assistants.includes('a1'))), off.join(','));
    ok('排完沒有違規缺人', /沒有違規/.test(alertsText()), alertsText().slice(0, 40));

    // 手動改班 → 警示、鎖定、重排不蓋掉
    qa('.segmented button')[0].click(); await w();
    const slot = qa('.roster-main .day .slot').find((b) => b.getAttribute('aria-label').startsWith('1 月 7 日'));
    slot.click(); await w();
    const chip = qa('.role').find((r) => r.textContent.includes('跟診助理')).querySelector('.chip');
    const removed = chip.textContent.trim(); chip.click(); await w();
    ok('移掉助理會顯示缺人', /還缺 1 位/.test(q('.panel').innerText), removed);
    ok('手動改過自動鎖定', S().schedule['2027-01-07'].m.locked === true);
    ok('缺人時候選名單自動展開', qa('.candidates button').length > 0);
    const a1 = qa('.candidates button').find((b) => b.textContent.includes('助理 A'));
    ok('候選名單標出排休的人', /排休/.test(a1?.textContent ?? ''), a1?.textContent);
    a1.click(); await w();
    ok('硬排排休的人會警示', /排休/.test(q('.panel').innerText), q('.panel .inline-alerts')?.innerText.replace(/\s+/g, ' ').slice(0, 60));
    const before = JSON.stringify(S().schedule['2027-01-07'].m);
    btn('自動排班').click(); await w(200);
    ok('已經排好的月份會先問', /已經排過班了/.test(q('.sheet')?.innerText ?? '')); await redo();
    ok('重新排班保留手動改的', JSON.stringify(S().schedule['2027-01-07'].m) === before);
    const locked = JSON.stringify(S().schedule['2027-01-07'].m), other = S().schedule['2027-01-08'];
    btn('清空') ?? btn('輸出').click(); await w();
    btn('清空這個月的班表').click(); await w(); qa('.sheet button').find((b) => b.textContent === '清空這個月').click(); await w();
    const cleared = !Object.keys(S().schedule).some((d) => d.startsWith('2027-01'));
    q('[aria-label="復原上一步"]').click(); await w();
    ok('清空後可以復原', cleared && JSON.stringify(S().schedule['2027-01-07'].m) === locked && !!other);

    // 規則
    await go('rules');
    qa('.rule').find((r) => r.textContent.includes('最多連續上班幾天')).querySelector('.stepper button').click(); await w();
    ok('改警示條件馬上重算', S().rules['C-STREAK'].value === 4, qa('.rule').find((r) => r.textContent.includes('最多連續上班幾天')).querySelector('.hits').textContent + ' 次');
    ok('法定規則不能關', qa('.rule').filter((r) => r.querySelector('.locked')).every((r) => !r.querySelector('.switch')));
    set(q('#hour-system'), 'w4'); await w();
    ok('切換變形工時', S().config.hourSystem === 'w4' && !!q('#cycle-start'));

    // 設定、備份
    await go('settings');
    drop('not json'); await w(150);
    ok('壞檔案不匯入', /不是排班備份/.test(q('.toast')?.textContent ?? ''));
    const backup = JSON.stringify(S());
    btn('清掉範例，重新開始').click(); await w();
    qa('.sheet button').find((b) => b.textContent === '清掉範例').click(); await w(150);
    ok('清掉範例', S().staff.length === 0 && !q('.banner'));
    for (const p of ['roster', 'leave', 'hours', 'rules', 'settings']) { await go(p); ok(`空白狀態 ${p}`, !!q('h1')); }
    for (const [role, name] of [[0, '測試醫師'], [1, '測試助理'], [2, '測試櫃檯']]) {
      qa('.group .link').filter((b) => b.textContent.includes('新增'))[role].click(); await w();
      set(q('.sheet input[type=text]'), name); await w(); q('.sheet form .btn.primary').click(); await w();
    }
    ok('新增三種人員', S().staff.map((s) => s.name).join() === '測試醫師,測試助理,測試櫃檯');
    qa('.pattern-cell')[0].click(); await w(); q('.sheet .switch').click(); await w(); q('.sheet .icon-btn')?.click(); await w();
    set(q('input[type=time]'), '23:00'); await w();
    ok('時間倒置被擋', S().config.sessions.m.start === '09:30');
    await go('roster'); btn('自動排班').click(); await w(200);
    const mon = Object.entries(S().schedule).find(([, d]) => d.m.doctors.length)?.[1].m;
    ok('自己的診所排得出來', mon?.assistants.length === 1 && mon?.receptionists.length === 1, alertsText().slice(0, 40));
    await go('settings'); drop(backup); await w(200);
    ok('還原備份', S().staff.length === 21 && !!S().leaves['2027-01:a1']);
  } catch (e) { out.push(`ERR ${e.stack}`); }
  window.__flow = out.join('\n');
})();
'started';
