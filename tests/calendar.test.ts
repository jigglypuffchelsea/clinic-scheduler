import { describe, expect, it } from 'vitest';
import {
  addDays,
  addMonths,
  daysInMonth,
  diffDays,
  ELECTION_DAYS,
  HOLIDAYS,
  holidayOn,
  minutesOf,
  monthDates,
  nthWeekdayOfMonth,
  observedHolidayOn,
  openSessionsOn,
  parseDate,
  sessionHours,
  toISO,
  weekdayOf,
  weekRange,
} from '../src/domain/calendar';
import { freshState } from './helpers';

describe('日期運算', () => {
  it('parseDate 落在當地正午，toISO 轉回同一天', () => {
    const d = parseDate('2027-01-04');
    expect(d.getHours()).toBe(12);
    expect(d.getDate()).toBe(4);
    expect(toISO(d)).toBe('2027-01-04');
    expect(toISO(new Date(2026, 11, 31, 23, 59))).toBe('2026-12-31');
  });

  it('addDays 跨月、跨年、閏年', () => {
    expect(addDays('2026-08-31', 1)).toBe('2026-09-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2027-02-28', 1)).toBe('2027-03-01');
    expect(addDays('2026-08-01', 0)).toBe('2026-08-01');
  });

  it('diffDays：b 在後為正', () => {
    expect(diffDays('2026-08-01', '2026-08-31')).toBe(30);
    expect(diffDays('2027-01-01', '2026-12-31')).toBe(-1);
    expect(diffDays('2026-01-01', '2027-01-01')).toBe(365);
  });

  it('weekdayOf 與實際星期一致', () => {
    expect(weekdayOf('2026-08-01')).toBe(6);
    expect(weekdayOf('2027-01-01')).toBe(5);
    expect(weekdayOf('2027-01-04')).toBe(1);
    expect(weekdayOf('2026-11-28')).toBe(6);
    // 與 JS Date 逐日對照一整年
    for (let k = 0; k < 400; k++) {
      const iso = addDays('2026-06-01', k);
      expect(weekdayOf(iso)).toBe(parseDate(iso).getDay());
    }
  });

  it('daysInMonth、monthDates、addMonths', () => {
    expect(daysInMonth('2026-08')).toBe(31);
    expect(daysInMonth('2027-02')).toBe(28);
    expect(daysInMonth('2028-02')).toBe(29);
    expect(daysInMonth('2026-12')).toBe(31);
    const aug = monthDates('2026-08');
    expect(aug).toHaveLength(31);
    expect(aug[0]).toBe('2026-08-01');
    expect(aug[30]).toBe('2026-08-31');
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(addMonths('2027-01', -1)).toBe('2026-12');
    expect(addMonths('2026-08', -8)).toBe('2025-12');
    expect(addMonths('2026-08', 17)).toBe('2028-01');
  });

  it('weekRange 依每週起算日', () => {
    expect(weekRange('2026-08-01', 1)).toEqual({ start: '2026-07-27', end: '2026-08-02' });
    expect(weekRange('2026-08-02', 1)).toEqual({ start: '2026-07-27', end: '2026-08-02' });
    expect(weekRange('2026-08-02', 0)).toEqual({ start: '2026-08-02', end: '2026-08-08' });
    expect(weekRange('2026-08-03', 1)).toEqual({ start: '2026-08-03', end: '2026-08-09' });
  });

  it('nthWeekdayOfMonth：當月第幾個星期幾', () => {
    expect(nthWeekdayOfMonth('2026-08-04')).toBe(1);
    expect(nthWeekdayOfMonth('2026-08-11')).toBe(2);
    expect(nthWeekdayOfMonth('2026-08-18')).toBe(3);
    expect(nthWeekdayOfMonth('2026-08-25')).toBe(4);
    expect(nthWeekdayOfMonth('2026-08-31')).toBe(5);
  });
});

describe('國定假日', () => {
  it('一年 16 天（紀念日及節日實施條例），不含政府補假日與投票日', () => {
    for (const year of ['2026', '2027']) {
      const days = HOLIDAYS.filter((h) => !h.observed && h.date.startsWith(year));
      expect(days).toHaveLength(16);
      for (const h of days) expect(holidayOn(h.date)).not.toBeNull();
    }
  });

  it('政府機關補假日只當參考，不是診所的國定假日', () => {
    expect(holidayOn('2026-02-20')).toBeNull();
    expect(observedHolidayOn('2026-02-20')?.name).toContain('補假');
    expect(holidayOn('2027-03-01')).toBeNull();
    expect(observedHolidayOn('2027-01-01')).toBeNull();
    expect(holidayOn('2027-01-01')?.name).toContain('開國紀念日');
  });

  it('投票日是有條件放假，不當成一般國定假日', () => {
    expect(holidayOn('2026-11-28')).toBeNull();
    expect(observedHolidayOn('2026-11-28')).toBeNull();
    expect(HOLIDAYS.some((h) => h.date === '2026-11-28')).toBe(false);
    expect(ELECTION_DAYS.map((h) => h.date)).toContain('2026-11-28');
  });
});

describe('開診時段', () => {
  it('預設：週一至五三診、週六早午、週日休', () => {
    const { config } = freshState();
    expect(openSessionsOn(config, '2026-08-03')).toEqual(['m', 'a', 'e']);
    expect(openSessionsOn(config, '2026-08-01')).toEqual(['m', 'a']);
    expect(openSessionsOn(config, '2026-08-02')).toEqual([]);
  });

  it('國定假日休診；補假日與投票日照常', () => {
    const { config } = freshState();
    expect(openSessionsOn(config, '2027-01-01')).toEqual([]);
    expect(openSessionsOn(config, '2026-02-20')).toEqual(['m', 'a', 'e']);
    expect(openSessionsOn(config, '2026-11-28')).toEqual(['m', 'a']);
    config.closedOnHolidays = false;
    expect(openSessionsOn(config, '2027-01-01')).toEqual(['m', 'a', 'e']);
  });

  it('單日覆寫優先於國定假日與每週設定', () => {
    const { config } = freshState();
    config.dayOverrides['2027-01-01'] = ['e', 'm'];
    config.dayOverrides['2026-08-03'] = [];
    config.dayOverrides['2026-08-02'] = ['a'];
    expect(openSessionsOn(config, '2027-01-01')).toEqual(['m', 'e']);
    expect(openSessionsOn(config, '2026-08-03')).toEqual([]);
    expect(openSessionsOn(config, '2026-08-02')).toEqual(['a']);
  });

  it('工時用各診實際起訖，不是固定 3 小時', () => {
    const { config } = freshState();
    expect(minutesOf('09:30')).toBe(570);
    expect(sessionHours(config, 'm')).toBe(3);
    expect(sessionHours(config, 'a')).toBe(3.5);
    expect(sessionHours(config, 'e')).toBe(3.5);
    config.sessions.e.end = '00:30';
    expect(sessionHours(config, 'e')).toBe(6.5);
  });
});
