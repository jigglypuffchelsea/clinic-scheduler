/** 班表下載檔：一列一個人、一欄一天 */
import { describe, expect, it } from 'vitest';
import { staffStats } from '../src/domain/rules';
import { rosterRows, toCsv } from '../src/ui/rosterCsv';
import { assistantWorks, freshState, setLeave, work } from './helpers';

const rowOf = (rows: (string | number)[][], name: string) => rows.find((r) => r[0] === name)!;

describe('rosterRows 班表下載的內容', () => {
  it('表頭是月份、日期和星期，最後三欄是工時、休天數、應休天數', () => {
    const rows = rosterRows(freshState(), '2027-01');
    expect(rows[0]![0]).toBe('2027 年 1 月');
    expect(rows[0]!.slice(1, 32)).toEqual(Array.from({ length: 31 }, (_, i) => i + 1));
    expect(rows[0]!.slice(32)).toEqual(['工時', '休天數', '應休天數']);
    // 2027/1/1 是週五
    expect(rows[1]!.slice(0, 4)).toEqual(['人員', '五', '六', '日']);
  });

  it('每一列欄數一樣，28 天和 31 天的月份都對', () => {
    for (const [ym, days] of [['2027-01', 31], ['2027-02', 28], ['2028-02', 29]] as const) {
      const rows = rosterRows(freshState(), ym);
      expect(new Set(rows.map((r) => r.length))).toEqual(new Set([days + 4]));
    }
  });

  it('職務順序和人員檢視一樣：跟診助理、櫃檯、流動、醫師', () => {
    const rows = rosterRows(freshState(), '2027-01'), firstCol = rows.map((r) => r[0]);
    const at = ['跟診助理', '櫃檯', '流動', '醫師'].map((x) => firstCol.indexOf(x));
    expect(at.every((i) => i > 1)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    // 職務那一列其他格都是空的
    expect(rows[at[0]!]!.slice(1).every((v) => v === '')).toBe(true);
    expect(rows[at[0]! + 1]![0]).toBe('助理 A');
  });

  it('有上班寫診別，沒上班的排休寫「休」、特休寫「特」，其他留空', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'ma', '2027-01-04');
    assistantWorks(s, 'a1', 'e', '2027-01-05');
    assistantWorks(s, 'a1', 'mae', '2027-01-06');
    setLeave(s, 'a1', { '2027-01-06': 'off', '2027-01-07': 'off', '2027-01-08': 'annual' });
    const r = rowOf(rosterRows(s, '2027-01'), '助理 A');
    // 第 N 天在第 N 欄（第 0 欄是名字）：3 日到 8 日
    expect(r.slice(3, 9)).toEqual(['', '早午', '晚', '早午晚', '休', '特']);
  });

  it('流動人員排進助理或櫃檯的位置也算上班', () => {
    const s = freshState(), f = s.staff.find((x) => x.role === 'floater')!;
    work(s, '2027-01-04', 'm', { assistants: [f.id] });
    work(s, '2027-01-05', 'a', { floaters: [f.id] });
    // 範例裡這個人就叫「流動」，和職務那一列同名，要拿後面那一列
    const mine = rosterRows(s, '2027-01').filter((x) => x[0] === f.name).at(-1)!;
    expect(mine.slice(4, 6)).toEqual(['早', '午']);
  });

  it('診別簡稱跟著設定走', () => {
    const s = freshState();
    s.config.sessions.m.short = '上';
    assistantWorks(s, 'a1', 'm', '2027-01-04');
    expect(rowOf(rosterRows(s, '2027-01'), '助理 A')[4]).toBe('上');
  });

  it('工時和休假天數是數字，和統計一致；醫師沒有應休', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'mae', '2027-01-04', '2027-01-05');
    work(s, '2027-01-04', 'm', { doctors: ['d1'] });
    const rows = rosterRows(s, '2027-01'), st = staffStats(s, '2027-01');
    const a = rowOf(rows, '助理 A'), sa = st.find((x) => x.staffId === 'a1')!;
    expect(a.slice(-3)).toEqual([Math.round(sa.hours * 10) / 10, sa.offDays, sa.offTarget]);
    expect(a.slice(-3).every((v) => typeof v === 'number')).toBe(true);
    expect(sa.hours).toBeGreaterThan(0);
    const d = rowOf(rows, '醫師 A'), sd = st.find((x) => x.staffId === 'd1')!;
    expect(d.slice(-2)).toEqual([sd.offDays, '']);
  });

  it('停用的人：這個月有班才列出來，名字後面標明', () => {
    const s = freshState();
    s.staff.find((x) => x.id === 'a2')!.active = false;
    s.staff.find((x) => x.id === 'a3')!.active = false;
    assistantWorks(s, 'a2', 'm', '2027-01-04');
    const names = rosterRows(s, '2027-01').map((r) => r[0]);
    expect(names).toContain('助理 B（已停用）');
    expect(names.some((n) => String(n).startsWith('助理 C'))).toBe(false);
  });
});

describe('toCsv 寫成檔案', () => {
  it('開頭有 BOM，換行是 CRLF，數字不加引號', () => {
    const t = toCsv([['人員', 1, 2], ['助理 A', '早午', 7.5]]);
    expect(t.charCodeAt(0)).toBe(0xfeff);
    expect(t.slice(1)).toBe('"人員",1,2\r\n"助理 A","早午",7.5');
  });

  it('以 = + - @ 開頭的名字前面補單引號，引號變兩個', () => {
    const s = freshState();
    s.staff.find((x) => x.id === 'a1')!.name = '=SUM(A1)';
    s.staff.find((x) => x.id === 'a2')!.name = '小"美"';
    const t = toCsv(rosterRows(s, '2027-01'));
    expect(t).toContain('\r\n"\'=SUM(A1)",');
    expect(t).toContain('\r\n"小""美""",');
    for (const bad of ['+1', '-1', '@x']) expect(toCsv([[bad]])).toBe(`\uFEFF"'${bad}"`);
  });

  it('整份檔案每一行逗號數一樣（名字沒有逗號時）', () => {
    const lines = toCsv(rosterRows(freshState(), '2027-01')).slice(1).split('\r\n');
    expect(new Set(lines.map((l) => l.split(',').length)).size).toBe(1);
    expect(lines.length).toBeGreaterThan(20);
  });
});
