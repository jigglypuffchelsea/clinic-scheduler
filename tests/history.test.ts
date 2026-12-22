/** 改過門診設定之後，以前的班表和工時要照當時的算；真正隔週的門診不能連兩週 */
import { describe, expect, it } from 'vitest';
import { autoSchedule } from '../src/domain/autoSchedule';
import { openSessionsOn } from '../src/domain/calendar';
import { buildLeaveForm } from '../src/domain/leave';
import { normalizeState } from '../src/domain/normalize';
import { evaluateMonth, staffStats } from '../src/domain/rules';
import type { AppState, ConfigEra } from '../src/domain/types';
import { assistantWorks, freshState } from './helpers';

const YM = '2027-01';
const eraOf = (s: AppState, until: string): ConfigEra => structuredClone({ until, sessions: s.config.sessions, openSessions: s.config.openSessions, closedOnHolidays: s.config.closedOnHolidays });
const planned = (): AppState => { const s = freshState(); return { ...s, schedule: autoSchedule(s, YM, 1).days }; };
const hours = (s: AppState, id = 'a1', ym = YM) => staffStats(s, ym).find((x) => x.staffId === id)!.hours;

describe('門診設定的歷史', () => {
  it('整個月都在舊設定裡：關診、改時間都不影響工時和警示', () => {
    const before = planned(), after = structuredClone(before);
    after.config.history = [eraOf(before, '2027-01-31')];
    after.config.openSessions[1] = ['m', 'a'];
    after.config.sessions.a.end = '16:00';
    expect(staffStats(after, YM)).toEqual(staffStats(before, YM));
    expect(evaluateMonth(after, YM)).toEqual(evaluateMonth(before, YM));
    expect(buildLeaveForm(after, YM, null)).toEqual(buildLeaveForm(before, YM, null));
  });
  it('月中改時間：改之前的日子用舊時數，之後用新時數', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'e', '2027-01-05', '2027-01-19');
    expect(hours(s)).toBe(7);
    s.config.history = [eraOf(s, '2027-01-12')];
    s.config.sessions.e.end = '20:00';
    expect(hours(s)).toBe(3.5 + 2);
  });
  it('換班間隔跨過改設定那天，兩邊各用自己的時間', () => {
    const s = freshState();
    s.config.sessions.e.end = '23:00';
    assistantWorks(s, 'a1', 'e', '2027-01-12');
    assistantWorks(s, 'a1', 'm', '2027-01-13');
    const rest = (x: AppState) => evaluateMonth(x, YM).filter((a) => a.ruleId === 'RS-01').map((a) => a.message);
    const before = rest(s);
    expect(before).toHaveLength(1);
    s.config.history = [eraOf(s, '2027-01-12')];
    s.config.sessions.e.end = '21:00';
    expect(rest(s)).toEqual(before);
  });
  it('單日調整優先於任何一份設定', () => {
    const s = freshState();
    s.config.history = [eraOf(s, '2027-01-31')];
    s.config.dayOverrides['2027-01-05'] = ['e'];
    expect(openSessionsOn(s.config, '2027-01-05')).toEqual(['e']);
  });
  it('多次修改：每一天對到當時那一份', () => {
    const s = freshState();
    const a = eraOf(s, '2027-01-10'), b = eraOf(s, '2027-01-20');
    a.openSessions[2] = ['m']; b.openSessions[2] = ['a']; s.config.openSessions[2] = ['e'];
    s.config.history = [a, b];
    expect(['2027-01-05', '2027-01-12', '2027-01-26'].map((d) => openSessionsOn(s.config, d)[0])).toEqual(['m', 'a', 'e']);
  });
  it('備份還原後還在；壞掉的那筆丟掉，不影響其他資料', () => {
    const s = freshState();
    s.config.history = [eraOf(s, '2027-01-20')];
    expect(normalizeState(JSON.parse(JSON.stringify(s)))!.config.history).toEqual(s.config.history);
    const bad = JSON.parse(JSON.stringify(s));
    bad.config.history.push({ until: 'x' }, null, 5);
    expect(normalizeState(bad)!.config.history).toEqual(s.config.history);
  });
});

describe('隔週看診', () => {
  it('連排三個月，兩組輪流、每次剛好隔 14 天，跨月也一樣', () => {
    for (const weeks of ['altA', 'altB'] as const) {
      const s = freshState();
      for (const d of [0, 1, 2, 3, 4, 5, 6] as const) for (const x of ['m', 'a', 'e'] as const) s.config.doctorPattern[d][x] = [];
      s.config.doctorPattern[2].m = [{ staffId: 'dA', weeks }];
      const id = s.staff.find((p) => p.role === 'doctor')!.id;
      s.config.doctorPattern[2].m = [{ staffId: id, weeks }];
      const days = ['2027-03', '2027-04', '2027-05'].flatMap((ym) => Object.entries(autoSchedule(s, ym, 1).days).filter(([, p]) => p.m.doctors.includes(id)).map(([d]) => d)).sort();
      const gaps = days.slice(1).map((d, i) => (Date.parse(d) - Date.parse(days[i]!)) / 864e5);
      expect(days.length).toBeGreaterThanOrEqual(6);
      expect(new Set(gaps)).toEqual(new Set([14]));
    }
  });
});

describe('沒有名字的人', () => {
  it('讀進來時補上「未命名」，不會印成空白', () => {
    const s = freshState();
    s.staff[0]!.name = '  ';
    expect(normalizeState(JSON.parse(JSON.stringify(s)))!.staff[0]!.name).toBe('未命名');
  });
});
