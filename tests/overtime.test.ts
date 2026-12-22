/** 加班時數：逐日入帳、不重複計、跨月的週、每月與每三個月上限 */
import { describe, expect, it } from 'vitest';
import { evaluateMonth, staffStats } from '../src/domain/rules';
import type { AppState, YM } from '../src/domain/types';
import { assistantWorks, dates, freshState, markScheduled, ofRule, work } from './helpers';

const overtime = (s: AppState, ym: YM, id = 'a1'): number => staffStats(s, ym).find((x) => x.staffId === id)!.overtimeHours;

/** 週一至五每天三診（10 小時）、週六早午診（6.5 小時）：日超時 2×5 ＋ 休息日 6.5 ＝ 16.5 小時 */
function heavyWeek(s: AppState, monday: string, id = 'a1'): void {
  assistantWorks(s, id, 'mae', ...dates(monday, 5));
  assistantWorks(s, id, 'ma', dates(monday, 6)[5]);
}

describe('加班不重複計', () => {
  it('一般工時：一週 6 天共 41.5 小時 → 加班是休息日那天的 6.5 小時，不是再加上超過 40 的 1.5', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'ae', ...dates('2027-01-11', 5));
    assistantWorks(s, 'a1', 'ma', '2027-01-16');
    expect(overtime(s, '2027-01')).toBe(6.5);
    const alerts = evaluateMonth(s, '2027-01');
    expect(ofRule(alerts, 'WH-02')).toHaveLength(0);
    expect(ofRule(alerts, 'DO-01B')).toHaveLength(1);
  });

  it('日超時與休息日出勤分開入帳：5 天各超 2 小時 ＋ 休息日 6.5 小時 ＝ 16.5', () => {
    const s = freshState();
    heavyWeek(s, '2027-01-11');
    expect(overtime(s, '2027-01')).toBe(16.5);
  });

  it('每天不超過 8 小時、一週 5 天 → 沒有加班', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'ae', ...dates('2027-01-11', 5));
    expect(overtime(s, '2027-01')).toBe(0);
  });

  it('休息日出勤全部時數都算，即使整週工時很少', () => {
    const s = freshState();
    // 6 天都只上早診 3 小時，整週才 18 小時，但第 6 天仍是休息日出勤
    assistantWorks(s, 'a1', 'm', ...dates('2027-01-11', 6));
    expect(overtime(s, '2027-01')).toBe(3);
  });

  it('醫師與不適用勞基法的人：工時照算，加班為 0', () => {
    const s = freshState();
    for (const d of dates('2027-01-11', 6)) work(s, d, 'ma', { doctors: ['d1'], assistants: ['a1'], receptionists: ['r1'] });
    const doc = staffStats(s, '2027-01').find((x) => x.staffId === 'd1')!;
    expect(doc.hours).toBe(39);
    expect(doc.overtimeHours).toBe(0);
  });
});

describe('國定假日出勤', () => {
  it('8 小時以內不計入加班，超過的部分才計', () => {
    const s = freshState();
    s.config.dayOverrides['2027-01-01'] = ['m', 'a', 'e'];
    assistantWorks(s, 'a1', 'ae', '2027-01-01');
    assistantWorks(s, 'a2', 'mae', '2027-01-01');
    expect(overtime(s, '2027-01', 'a1')).toBe(0);
    expect(overtime(s, '2027-01', 'a2')).toBe(2);
    const stats = staffStats(s, '2027-01');
    expect(stats.find((x) => x.staffId === 'a1')!.holidayWorkDays).toBe(1);
  });

  it('國定假日的工時不佔用該週 40 小時的額度', () => {
    const s = freshState();
    s.config.dayOverrides['2027-01-01'] = ['m', 'a', 'e'];
    // 12/28（一）到 12/31（四）各 8 小時以內，1/1 國定假日上 7 小時
    assistantWorks(s, 'a1', 'ae', ...dates('2026-12-28', 5));
    expect(overtime(s, '2026-12')).toBe(0);
    expect(overtime(s, '2027-01')).toBe(0);
    expect(ofRule(evaluateMonth(s, '2027-01'), 'HD-01', 'a1')).toHaveLength(1);
  });
});

describe('國定假日超過 8 小時', () => {
  it('多出來的時數有警示，和加班統計對得上', () => {
    const s = freshState();
    s.config.dayOverrides['2027-01-01'] = ['m', 'a', 'e'];
    assistantWorks(s, 'a1', 'mae', '2027-01-01');
    const found = ofRule(evaluateMonth(s, '2027-01'), 'WH-01', 'a1');
    expect(found).toHaveLength(1);
    expect(found[0].message).toContain('國定假日超過 8 小時的 2 小時算加班');
    expect(overtime(s, '2027-01', 'a1')).toBe(2);
  });
});

describe('跨月的週', () => {
  // 2026-07-27（一）到 2026-08-02（日）橫跨 7、8 月；8/1 是週六

  it('另一半還沒排：只憑 8/1 上班不能斷定違規，不誤報', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'ma', '2026-08-01');
    expect(evaluateMonth(s, '2026-08').filter((a) => a.staffId === 'a1')).toHaveLength(0);
    expect(overtime(s, '2026-08')).toBe(0);
  });

  it('7 月那幾天排了 5 天班 → 8/1 是第 6 天，算休息日出勤，加班計入 8 月而不是 7 月', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'ma', ...dates('2026-07-27', 5), '2026-08-01');
    const aug = ofRule(evaluateMonth(s, '2026-08'), 'DO-01B', 'a1');
    expect(aug).toHaveLength(1);
    expect(aug[0].date).toBe('2026-08-01');
    expect(ofRule(evaluateMonth(s, '2026-07'), 'DO-01B', 'a1')).toHaveLength(0);
    expect(overtime(s, '2026-08')).toBe(6.5);
    expect(overtime(s, '2026-07')).toBe(0);
  });

  it('7 月那幾天已排、但只上 4 天 → 8/1 上班沒問題', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'ma', ...dates('2026-07-27', 4), '2026-08-01');
    markScheduled(s, '2026-07-31');
    expect(evaluateMonth(s, '2026-08').filter((a) => a.staffId === 'a1')).toHaveLength(0);
  });

  it('日超時各算各月：7/31 的 2 小時算 7 月，8/3 的 2 小時算 8 月', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'mae', '2026-07-31', '2026-08-03');
    expect(overtime(s, '2026-07')).toBe(2);
    expect(overtime(s, '2026-08')).toBe(2);
  });

  it('每週工時統計含相鄰月份的那幾天', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'ma', ...dates('2026-07-27', 4), '2026-08-01');
    const weeks = staffStats(s, '2026-08').find((x) => x.staffId === 'a1')!.weeks;
    expect(weeks[0]).toEqual({ start: '2026-07-27', end: '2026-08-02', hours: 32.5 });
    expect(weeks).toHaveLength(6);
    expect(weeks[5]).toMatchObject({ start: '2026-08-31', end: '2026-09-06' });
  });
});

describe('變形工時的加班', () => {
  it('2 週變形：單週 50 小時只多算 2 小時，每天 10 小時本身不算加班', () => {
    const s = freshState();
    s.config.hourSystem = 'w2';
    assistantWorks(s, 'a1', 'mae', ...dates('2027-01-04', 5));
    expect(overtime(s, '2027-01')).toBe(2);
  });

  it('2 週變形：兩週合計只休 2 天 → 最後兩個上班日算休息日出勤，全部時數計入', () => {
    const s = freshState();
    s.config.hourSystem = 'w2';
    // 兩週都是週一到五午晚診（7 小時）、週六早午診（6.5 小時），只有兩個週日休
    for (const monday of ['2027-01-04', '2027-01-11']) {
      assistantWorks(s, 'a1', 'ae', ...dates(monday, 5));
      assistantWorks(s, 'a1', 'ma', dates(monday, 6)[5]);
    }
    expect(overtime(s, '2027-01')).toBe(13.5);
    const alerts = evaluateMonth(s, '2027-01');
    expect(ofRule(alerts, 'DO-01', 'a1')).toHaveLength(0);
    const found = ofRule(alerts, 'DO-01B', 'a1');
    expect(found).toHaveLength(1);
    expect(found[0].date).toBe('2027-01-15');
    expect(found[0].message).toContain('2 週週期休不到 4 天');
  });

  it('2 週變形：第一週上 6 天、第二週上 4 天，合計休 4 天 → 合法，沒有加班', () => {
    const s = freshState();
    s.config.hourSystem = 'w2';
    assistantWorks(s, 'a1', 'ae', ...dates('2027-01-04', 6).slice(0, 5));
    assistantWorks(s, 'a1', 'ma', '2027-01-09');
    assistantWorks(s, 'a1', 'ae', ...dates('2027-01-11', 4));
    markScheduled(s, '2027-01-15', '2027-01-16');
    expect(overtime(s, '2027-01')).toBe(0);
    expect(evaluateMonth(s, '2027-01').filter((a) => a.staffId === 'a1' && a.severity !== 'notice')).toHaveLength(0);
  });

  it('8 週變形：每天超過 8 小時就算加班', () => {
    const s = freshState();
    s.config.hourSystem = 'w8';
    assistantWorks(s, 'a1', 'mae', '2027-01-11', '2027-01-12');
    expect(overtime(s, '2027-01')).toBe(4);
  });

  it('週期起算日以前的月份也能正確切週期（2026-08 早於 2027-01-04）', () => {
    const s = freshState();
    s.config.hourSystem = 'w2';
    // 由 2027-01-04 往回推，2026-08-03 與 08-17 都是週期第一天
    assistantWorks(s, 'a1', 'mae', ...dates('2026-08-03', 5));
    expect(overtime(s, '2026-08')).toBe(2);
    expect(ofRule(evaluateMonth(s, '2026-08'), 'WH-02', 'a1')[0].date).toBe('2026-08-07');
  });
});

describe('OT-02 每月加班上限、C-OTWARN 預警', () => {
  it('單月加班 37 小時 → 只預警；49.5 小時 → 超過 46 小時上限', () => {
    const warn = freshState();
    heavyWeek(warn, '2027-01-04');
    heavyWeek(warn, '2027-01-11');
    assistantWorks(warn, 'a1', 'mae', '2027-01-18', '2027-01-19');
    expect(overtime(warn, '2027-01')).toBe(37);
    const w = evaluateMonth(warn, '2027-01');
    expect(ofRule(w, 'OT-02')).toHaveLength(0);
    const notice = ofRule(w, 'C-OTWARN', 'a1');
    expect(notice).toHaveLength(1);
    expect(notice[0]).toMatchObject({ severity: 'notice', date: '2027-01-19' });

    const over = freshState();
    for (const monday of ['2027-01-04', '2027-01-11', '2027-01-18']) heavyWeek(over, monday);
    expect(overtime(over, '2027-01')).toBe(49.5);
    const o = evaluateMonth(over, '2027-01');
    const found = ofRule(o, 'OT-02', 'a1');
    expect(found).toHaveLength(1);
    expect(found[0].severity).toBe('critical');
    // 累計：兩週 33 小時，第三週一至五各 2 小時到 43，週六 6.5 小時才超過 46
    expect(found[0].date).toBe('2027-01-23');
    expect(found[0].message).toContain('加班累計 49.5 小時');
    expect(ofRule(o, 'C-OTWARN', 'a1')).toHaveLength(0);
  });

  it('加班 33 小時 → 還沒到預警線', () => {
    const s = freshState();
    heavyWeek(s, '2027-01-04');
    heavyWeek(s, '2027-01-11');
    const alerts = evaluateMonth(s, '2027-01');
    expect(ofRule(alerts, 'C-OTWARN')).toHaveLength(0);
    expect(ofRule(alerts, 'OT-02')).toHaveLength(0);
  });

  it('已同意放寬：上限變 54 小時，49.5 小時不違法', () => {
    const s = freshState();
    s.config.overtimeConsent = true;
    for (const monday of ['2027-01-04', '2027-01-11', '2027-01-18']) heavyWeek(s, monday);
    const alerts = evaluateMonth(s, '2027-01');
    expect(ofRule(alerts, 'OT-02')).toHaveLength(0);
    expect(ofRule(alerts, 'C-OTWARN', 'a1')).toHaveLength(1);
  });
});

describe('OT-03 每三個月加班上限', () => {
  function threeMonths(consent: boolean): AppState {
    const s = freshState();
    s.config.overtimeConsent = consent;
    // 1 月 49.5、2 月 33、3 月 66 → 三個月 148.5 小時
    for (const monday of ['2027-01-04', '2027-01-11', '2027-01-18']) heavyWeek(s, monday);
    for (const monday of ['2027-02-15', '2027-02-22']) heavyWeek(s, monday);
    for (const monday of ['2027-03-01', '2027-03-08', '2027-03-15', '2027-03-22']) heavyWeek(s, monday);
    return s;
  }

  it('已同意放寬：三個月合計超過 138 小時 → 違法；只在超過的那個月出現', () => {
    const s = threeMonths(true);
    expect(overtime(s, '2027-02')).toBe(33);
    expect(ofRule(evaluateMonth(s, '2027-02'), 'OT-03')).toHaveLength(0);
    const found = ofRule(evaluateMonth(s, '2027-03'), 'OT-03', 'a1');
    expect(found).toHaveLength(1);
    expect(found[0].severity).toBe('critical');
    expect(found[0].message).toContain('1 月至 3 月加班累計 148.5 小時');
    // 1、2 月合計 82.5；3 月前三週 49.5 → 132；第四週一至三各 2 小時到 138，週四才超過
    expect(found[0].date).toBe('2027-03-25');
  });

  it('沒有放寬的診所不檢查這一條（改由每月 46 小時把關）', () => {
    const s = threeMonths(false);
    const mar = evaluateMonth(s, '2027-03');
    expect(ofRule(mar, 'OT-03')).toHaveLength(0);
    expect(ofRule(mar, 'OT-02', 'a1')).toHaveLength(1);
  });

  it('三個月合計沒超過 → 不出現', () => {
    const s = freshState();
    s.config.overtimeConsent = true;
    for (const monday of ['2027-01-04', '2027-01-11', '2027-01-18']) heavyWeek(s, monday);
    for (const monday of ['2027-03-01', '2027-03-08', '2027-03-15']) heavyWeek(s, monday);
    expect(ofRule(evaluateMonth(s, '2027-03'), 'OT-03')).toHaveLength(0);
  });
});
