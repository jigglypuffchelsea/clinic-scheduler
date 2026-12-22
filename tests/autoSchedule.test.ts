/** 自動排班：排得滿、不違法、尊重排休與鎖定、同 seed 同結果、夠快 */
import { describe, expect, it, vi } from 'vitest';
import { autoSchedule } from '../src/domain/autoSchedule';
import { monthDates, openSessionsOn, weekdayOf, weekRange } from '../src/domain/calendar';
import { evaluateMonth, staffStats } from '../src/domain/rules';
import type { Alert, AppState, AutoScheduleResult, ISODate, SessionId, YM } from '../src/domain/types';
import { applyResult, assistantWorks, dates, freshState, setLeave } from './helpers';

const SESSIONS: SessionId[] = ['m', 'a', 'e'];
const SUPPORT = (s: AppState): string[] => s.staff.filter((x) => x.role !== 'doctor').map((x) => x.id);

/** 某人某天上了哪幾診 */
function sessionsOf(result: AutoScheduleResult, id: string, date: ISODate): SessionId[] {
  const plan = result.days[date];
  return SESSIONS.filter((sid) =>
    [...plan[sid].doctors, ...plan[sid].assistants, ...plan[sid].receptionists, ...plan[sid].floaters].includes(id),
  );
}

function totals(result: AutoScheduleResult): { doctors: number; assistants: number; receptionists: number; floaters: number } {
  const t = { doctors: 0, assistants: 0, receptionists: 0, floaters: 0 };
  for (const plan of Object.values(result.days)) {
    for (const sid of SESSIONS) {
      t.doctors += plan[sid].doctors.length;
      t.assistants += plan[sid].assistants.length;
      t.receptionists += plan[sid].receptionists.length;
      t.floaters += plan[sid].floaters.length;
    }
  }
  return t;
}

/** 缺額以外的違法警示（自動排班不該自己造成） */
const lawCriticals = (alerts: Alert[]): Alert[] =>
  alerts.filter((a) => a.severity === 'critical' && a.ruleId !== 'C-ASSIST' && a.ruleId !== 'C-RECEPTION');

/** 缺額警示要和 result.shortages 一一對應 */
function expectShortagesMatch(alerts: Alert[], result: AutoScheduleResult): void {
  const fromAlerts = alerts
    .filter((a) => a.ruleId === 'C-ASSIST' || a.ruleId === 'C-RECEPTION')
    .map((a) => `${a.date}|${a.sessionId}|${a.ruleId === 'C-ASSIST' ? 'assistant' : 'reception'}`)
    .sort();
  const fromResult = result.shortages.map((x) => `${x.date}|${x.sessionId}|${x.role}`).sort();
  expect(fromAlerts).toEqual(fromResult);
}

/** 硬限制：每天最多 2 診、每週（週一起算）最多上 5 天、最多連續 5 天、不排到請假的人 */
function expectHardLimits(state: AppState, ym: YM, result: AutoScheduleResult): void {
  const all = monthDates(ym);
  for (const id of SUPPORT(state)) {
    const perWeek = new Map<string, number>();
    let streak = 0;
    for (const date of all) {
      const on = sessionsOf(result, id, date);
      expect(on.length, `${id} ${date} 診數`).toBeLessThanOrEqual(2);
      if (on.length) {
        const wk = weekRange(date, 1).start;
        perWeek.set(wk, (perWeek.get(wk) ?? 0) + 1);
        streak++;
        expect(streak, `${id} ${date} 連續天數`).toBeLessThanOrEqual(5);
        expect(state.leaves[`${ym}:${id}`]?.days[date], `${id} ${date} 請假卻被排班`).toBeUndefined();
      } else {
        streak = 0;
      }
    }
    for (const [wk, n] of perWeek) expect(n, `${id} ${wk} 那週上班天數`).toBeLessThanOrEqual(5);
  }
}

describe('2026-08：舊版的需求量', () => {
  const state = freshState();
  const result = autoSchedule(state, '2026-08');
  const next = applyResult(state, result);
  const alerts = evaluateMonth(next, '2026-08');
  const stats = staffStats(next, '2026-08');

  it('回傳這個月每一天；休診日是空的', () => {
    expect(Object.keys(result.days).sort()).toEqual(monthDates('2026-08'));
    expect(totals({ ...result, days: { x: result.days['2026-08-02'] } }).doctors).toBe(0);
    expect(result.days['2026-08-01'].e.doctors).toEqual([]);
  });

  it('醫師依固定門診帶入，醫師 G 只在當月第 1、3、5 個週二、週四', () => {
    expect(result.days['2026-08-03'].e.doctors).toEqual(['d1', 'd3', 'd5', 'd8']);
    expect(result.days['2026-08-04'].m.doctors).toEqual(['d6', 'd7']);
    expect(result.days['2026-08-11'].m.doctors).toEqual(['d6']);
    expect(result.days['2026-08-18'].a.doctors).toEqual(['d6', 'd5', 'd7']);
    expect(result.days['2026-08-13'].e.doctors).toEqual(['d2', 'd5']);
  });

  it('需求量 407 診全部排滿：醫師 155、助理 155、櫃檯 97，沒有動用流動', () => {
    expect(totals(result)).toEqual({ doctors: 155, assistants: 155, receptionists: 97, floaters: 0 });
    expect(result.shortages).toEqual([]);
  });

  it('工時是實際值 1376.5 小時，不是舊版每診 3 小時算出來的 1221', () => {
    const hours = stats.reduce((a, s) => a + s.hours, 0);
    expect(hours).toBe(1376.5);
    expect(stats.reduce((a, s) => a + s.sessions, 0)).toBe(407);
    expect(407 * 3).toBe(1221);
  });

  it('沒有任何違法或缺人的警示，也沒有加班', () => {
    expect(alerts.filter((a) => a.severity === 'critical')).toEqual([]);
    expect(alerts.filter((a) => a.severity === 'cost')).toEqual([]);
    expect(stats.every((s) => s.overtimeHours === 0)).toBe(true);
    expectHardLimits(state, '2026-08', result);
  });

  it('每人都休到應休天數', () => {
    for (const s of stats) expect(s.offDays, s.staffId).toBeGreaterThanOrEqual(s.offTarget);
    expect(result.notes.filter((n) => n.includes('少於應休'))).toEqual([]);
  });

  it('同職務的工時、晚診、週六分配平均', () => {
    for (const role of ['assistant', 'reception'] as const) {
      const ids = state.staff.filter((s) => s.role === role).map((s) => s.id);
      const rows = stats.filter((s) => ids.includes(s.staffId));
      const spread = (f: (s: (typeof rows)[number]) => number): number => Math.max(...rows.map(f)) - Math.min(...rows.map(f));
      // 一診 3 至 3.5 小時，差距不到一診多一點
      expect(spread((s) => s.hours), `${role} 工時差距`).toBeLessThanOrEqual(4);
      expect(spread((s) => s.eveningSessions), `${role} 晚診差距`).toBeLessThanOrEqual(2);
      const saturdays = ids.map((id) => monthDates('2026-08').filter((d) => weekdayOf(d) === 6 && sessionsOf(result, id, d).length).length);
      expect(Math.max(...saturdays) - Math.min(...saturdays), `${role} 週六差距`).toBeLessThanOrEqual(1);
    }
  });

  it('同一天兩診盡量相連：沒有人早診加晚診中間空一段', () => {
    let split = 0;
    for (const id of SUPPORT(state)) {
      for (const date of monthDates('2026-08')) {
        if (sessionsOf(result, id, date).join('') === 'me') split++;
      }
    }
    expect(split).toBe(0);
  });

  it('每一診的人數剛好等於需求，同一診不重複排同一人', () => {
    for (const [date, plan] of Object.entries(result.days)) {
      for (const sid of SESSIONS) {
        const a = plan[sid];
        const docs = a.doctors.length;
        expect(a.assistants.length, `${date} ${sid}`).toBe(docs);
        expect(a.receptionists.length, `${date} ${sid}`).toBe(docs > 2 ? 2 : docs ? 1 : 0);
        expect(new Set([...a.assistants, ...a.receptionists, ...a.floaters]).size).toBe(a.assistants.length + a.receptionists.length + a.floaters.length);
      }
    }
  });
});

describe('2027-01：含國定假日', () => {
  const state = freshState();
  const result = autoSchedule(state, '2027-01');
  const next = applyResult(state, result);

  it('元旦休診不排人；其餘排滿、沒有違法或加班警示', () => {
    expect(totals({ ...result, days: { x: result.days['2027-01-01'] } })).toEqual({ doctors: 0, assistants: 0, receptionists: 0, floaters: 0 });
    expect(result.shortages).toEqual([]);
    const alerts = evaluateMonth(next, '2027-01');
    expect(alerts.filter((a) => a.severity !== 'notice')).toEqual([]);
    expectHardLimits(state, '2027-01', result);
    const t = totals(result);
    expect(t.doctors).toBe(t.assistants);
    expect(t.floaters).toBe(0);
  });

  it('應休天數多了元旦那一天，大家都休得到', () => {
    for (const s of staffStats(next, '2027-01')) {
      expect(s.offTarget).toBe(11);
      expect(s.offDays).toBeGreaterThanOrEqual(11);
    }
  });

  it('國定假日開診時照樣排人，並提醒要加倍工資', () => {
    const s = freshState();
    s.config.dayOverrides['2027-01-01'] = ['m', 'a'];
    const r = autoSchedule(s, '2027-01');
    expect(r.days['2027-01-01'].a.doctors).toEqual(['d1', 'd2']);
    expect(r.days['2027-01-01'].a.assistants).toHaveLength(2);
    expect(r.shortages).toEqual([]);
    const alerts = evaluateMonth(applyResult(s, r), '2027-01');
    expect(alerts.filter((a) => a.severity === 'critical')).toEqual([]);
    expect(alerts.filter((a) => a.ruleId === 'HD-01').length).toBeGreaterThan(0);
  });
});

describe('2027-02：春節連假', () => {
  it('連假休診，前後照常排；不違法、不產生休息日出勤', () => {
    const state = freshState();
    const result = autoSchedule(state, '2027-02');
    for (const d of dates('2027-02-04', 5)) expect(openSessionsOn(state.config, d)).toEqual([]);
    expect(result.shortages).toEqual([]);
    const alerts = evaluateMonth(applyResult(state, result), '2027-02');
    expect(alerts.filter((a) => a.severity !== 'notice')).toEqual([]);
    // 2/1 至 2/3 之後接三天國定假日：國定假日不算休息日，所以每人這三天最多上兩天
    for (const id of SUPPORT(state)) {
      const worked = dates('2027-02-01', 3).filter((d) => sessionsOf(result, id, d).length).length;
      expect(worked, id).toBeLessThanOrEqual(2);
    }
  });
});

describe('排休與請假', () => {
  it('排休、特休的人不會被排；請假的醫師不帶入', () => {
    const state = freshState();
    setLeave(state, 'a1', Object.fromEntries(dates('2026-08-10', 6).map((d) => [d, 'annual' as const])));
    setLeave(state, 'r2', { '2026-08-03': 'off', '2026-08-04': 'off' });
    setLeave(state, 'd1', { '2026-08-03': 'off' });
    const result = autoSchedule(state, '2026-08');
    for (const d of dates('2026-08-10', 6)) expect(sessionsOf(result, 'a1', d)).toEqual([]);
    expect(sessionsOf(result, 'r2', '2026-08-03')).toEqual([]);
    expect(sessionsOf(result, 'r2', '2026-08-04')).toEqual([]);
    // 週一早診原本是醫師 A、B；A 請假只剩 B，助理需求也跟著變 1 位
    expect(result.days['2026-08-03'].m.doctors).toEqual(['d2']);
    expect(result.days['2026-08-03'].m.assistants).toHaveLength(1);
    expect(result.days['2026-08-03'].e.doctors).toEqual(['d3', 'd5', 'd8']);
    expect(result.days['2026-08-10'].m.doctors).toEqual(['d1', 'd2']);
    expect(result.notes.some((n) => n.includes('醫師 A') && n.includes('請假'))).toBe(true);
    expect(result.shortages).toEqual([]);
    const alerts = evaluateMonth(applyResult(state, result), '2026-08');
    expect(alerts.filter((a) => a.severity !== 'notice')).toEqual([]);
    expectHardLimits(state, '2026-08', result);
  });

  it('多人同一天排休造成人力不足：留缺額、動用流動，不硬塞也不違法', () => {
    const state = freshState();
    // 8/3（一）需要助理 2＋3＋4 = 9 診。5 位助理排休，只剩 2 位，各最多 2 診
    for (const id of ['a1', 'a2', 'a3', 'a4', 'a5']) setLeave(state, id, { '2026-08-03': 'off' });
    const result = autoSchedule(state, '2026-08');
    const day = result.days['2026-08-03'];
    for (const id of ['a1', 'a2', 'a3', 'a4', 'a5']) expect(sessionsOf(result, id, '2026-08-03')).toEqual([]);
    for (const id of ['a6', 'a7', 'f1']) expect(sessionsOf(result, id, '2026-08-03').length).toBe(2);
    const filled = SESSIONS.reduce((n, sid) => n + day[sid].assistants.length + day[sid].floaters.length, 0);
    expect(filled).toBe(6);
    const missing = result.shortages.filter((x) => x.date === '2026-08-03');
    expect(missing.every((x) => x.role === 'assistant')).toBe(true);
    expect(missing.reduce((n, x) => n + x.missing, 0)).toBe(3);
    // 其他日子不受影響
    expect(result.shortages.filter((x) => x.date !== '2026-08-03')).toEqual([]);

    const alerts = evaluateMonth(applyResult(state, result), '2026-08');
    expect(lawCriticals(alerts)).toEqual([]);
    expectShortagesMatch(alerts, result);
    expect(alerts.some((a) => a.ruleId === 'C-OFFCAP' && a.date === '2026-08-03')).toBe(true);
    expect(result.notes.some((n) => n.includes('8/3（一）') && n.includes('5 位排休'))).toBe(true);
    expect(result.notes.some((n) => n.includes('動用流動'))).toBe(true);
    expectHardLimits(state, '2026-08', result);
  });

  it('人力長期不足（只剩 3 位助理）：缺額如實列出，仍然沒有任何人違法或加班', () => {
    const state = freshState();
    for (const id of ['a4', 'a5', 'a6', 'a7']) state.staff.find((s) => s.id === id)!.active = false;
    const result = autoSchedule(state, '2026-08');
    expect(result.shortages.length).toBeGreaterThan(0);
    const next = applyResult(state, result);
    const alerts = evaluateMonth(next, '2026-08');
    expect(lawCriticals(alerts)).toEqual([]);
    expect(alerts.filter((a) => a.severity === 'cost')).toEqual([]);
    expectShortagesMatch(alerts, result);
    expectHardLimits(state, '2026-08', result);
    for (const id of ['a4', 'a5', 'a6', 'a7']) {
      expect(monthDates('2026-08').every((d) => sessionsOf(result, id, d).length === 0)).toBe(true);
    }
    expect(staffStats(next, '2026-08').every((s) => s.overtimeHours === 0)).toBe(true);
  });

  it('流動會頂班：週一要 9 診、4 個人各 2 診最多 8 診，所以每個週一剛好只缺 1 診', () => {
    const state = freshState();
    for (const id of ['a4', 'a5', 'a6', 'a7']) state.staff.find((s) => s.id === id)!.active = false;
    const result = autoSchedule(state, '2026-08');
    for (const monday of ['2026-08-03', '2026-08-10', '2026-08-17', '2026-08-24', '2026-08-31']) {
      const day = result.days[monday];
      expect(SESSIONS.reduce((n, sid) => n + day[sid].doctors.length, 0), monday).toBe(9);
      const missing = result.shortages.filter((x) => x.date === monday).reduce((n, x) => n + x.missing, 0);
      expect(missing, monday).toBe(1);
      // 3 位助理加流動都上滿 2 診
      for (const id of ['a1', 'a2', 'a3', 'f1']) expect(sessionsOf(result, id, monday).length, `${monday} ${id}`).toBe(2);
    }
    expect(totals(result).floaters).toBeGreaterThan(0);
    expect(result.notes.some((n) => n.includes('動用流動'))).toBe(true);
  });

  it('人手夠的時候不動用流動', () => {
    const result = autoSchedule(freshState(), '2026-08');
    expect(totals(result).floaters).toBe(0);
  });
});

describe('鎖定的診次與相鄰月份', () => {
  it('鎖定的診次原樣保留，並納入計算', () => {
    const state = freshState();
    const locked = { doctors: ['d3'], assistants: ['a7'], receptionists: ['r4'], floaters: [], locked: true };
    state.schedule['2026-08-05'] = {
      m: { ...locked },
      a: { doctors: ['d3', 'd5'], assistants: ['a7', 'a6'], receptionists: ['r4'], floaters: [], locked: true },
      e: { doctors: ['d9'], assistants: ['a1'], receptionists: [], floaters: [] },
    };
    const result = autoSchedule(state, '2026-08');
    expect(result.days['2026-08-05'].m).toEqual(locked);
    expect(result.days['2026-08-05'].a).toEqual(state.schedule['2026-08-05'].a);
    // 沒鎖的晚診照固定門診重排
    expect(result.days['2026-08-05'].e.doctors).toEqual(['d5', 'd4']);
    expect(result.days['2026-08-05'].e.locked).toBeUndefined();
    // a7、r4 當天已經 2 診，不會再被排晚診
    expect(sessionsOf(result, 'a7', '2026-08-05')).toEqual(['m', 'a']);
    expect(sessionsOf(result, 'r4', '2026-08-05')).toEqual(['m', 'a']);
    expect(result.shortages).toEqual([]);
    expectHardLimits(state, '2026-08', result);
  });

  it('鎖定的診次本來就缺人 → 列在缺額裡，但不算自動排班造成的違法', () => {
    const state = freshState();
    state.schedule['2026-08-05'] = {
      m: { doctors: ['d3', 'd5'], assistants: ['a1'], receptionists: ['r1'], floaters: [], locked: true },
      a: { doctors: [], assistants: [], receptionists: [], floaters: [] },
      e: { doctors: [], assistants: [], receptionists: [], floaters: [] },
    };
    const result = autoSchedule(state, '2026-08');
    expect(result.shortages).toEqual([{ date: '2026-08-05', sessionId: 'm', role: 'assistant', missing: 1 }]);
    const alerts = evaluateMonth(applyResult(state, result), '2026-08');
    expect(lawCriticals(alerts)).toEqual([]);
    expectShortagesMatch(alerts, result);
  });

  it('上個月月底已經連上 5 天的人，這個月第一天不會再排', () => {
    const state = freshState();
    // 7/27（一）到 7/31（五）連上 5 天；8/1（六）再上就是同一週第 6 天
    assistantWorks(state, 'a1', 'ma', ...dates('2026-07-27', 5));
    for (const seed of [1, 2, 3, 4, 5]) {
      const result = autoSchedule(state, '2026-08', seed);
      expect(sessionsOf(result, 'a1', '2026-08-01')).toEqual([]);
      expect(evaluateMonth(applyResult(state, result), '2026-08').filter((a) => a.severity !== 'notice')).toEqual([]);
    }
  });

  it('不會改到傳入的資料', () => {
    const state = freshState();
    setLeave(state, 'a1', { '2026-08-03': 'off' });
    assistantWorks(state, 'a2', 'ma', '2026-07-31');
    const snapshot = JSON.stringify(state);
    autoSchedule(state, '2026-08');
    expect(JSON.stringify(state)).toBe(snapshot);
  });
});

describe('其他診所設定', () => {
  it('妊娠或哺乳期間的同仁不會被排到碰到晚上 10 點以後的診', () => {
    const state = freshState();
    state.config.sessions.e.end = '22:30';
    state.staff.find((s) => s.id === 'a1')!.nightRestricted = true;
    const result = autoSchedule(state, '2026-08');
    for (const date of monthDates('2026-08')) expect(sessionsOf(result, 'a1', date)).not.toContain('e');
    expect(lawCriticals(evaluateMonth(applyResult(state, result), '2026-08'))).toEqual([]);
  });

  it('兩診只隔 15 分鐘時，不會讓同一人連上這兩診', () => {
    const state = freshState();
    state.config.sessions.e.start = '17:45';
    const result = autoSchedule(state, '2026-08');
    for (const id of SUPPORT(state)) {
      for (const date of monthDates('2026-08')) expect(sessionsOf(result, id, date).join('')).not.toBe('ae');
    }
    expect(lawCriticals(evaluateMonth(applyResult(state, result), '2026-08'))).toEqual([]);
  });

  it('2 週、4 週、8 週變形工時與每日 3 診上限：都不會自己造成違法', () => {
    for (const hourSystem of ['w2', 'w4', 'w8'] as const) {
      const state = freshState();
      state.config.hourSystem = hourSystem;
      state.rules['C-DAILY'].value = 3;
      const result = autoSchedule(state, '2027-01');
      const alerts = evaluateMonth(applyResult(state, result), '2027-01');
      expect(lawCriticals(alerts), hourSystem).toEqual([]);
      expect(alerts.filter((a) => a.severity === 'cost'), hourSystem).toEqual([]);
      expectShortagesMatch(alerts, result);
      expect(result.shortages, hourSystem).toEqual([]);
    }
  });

  it('全年無休的診所：每人每 7 天仍休 2 天、不連上超過 5 天', () => {
    const state = freshState();
    state.config.openSessions[0] = ['m', 'a'];
    state.config.doctorPattern[0] = { m: [{ staffId: 'd8', weeks: 'every' }], a: [{ staffId: 'd8', weeks: 'every' }], e: [] };
    const result = autoSchedule(state, '2026-08');
    const alerts = evaluateMonth(applyResult(state, result), '2026-08');
    expect(alerts.filter((a) => a.severity !== 'notice')).toEqual([]);
    expect(alerts.filter((a) => a.ruleId === 'C-STREAK' || a.ruleId === 'DO-03')).toEqual([]);
    expect(result.shortages).toEqual([]);
    expectHardLimits(state, '2026-08', result);
  });

  it('就算把加班提醒關掉，自動排班也不會開始排加班', () => {
    const state = freshState();
    for (const id of ['WH-01', 'WH-02', 'DO-01B', 'C-DAILY', 'C-STREAK'] as const) state.rules[id].enabled = false;
    for (const id of ['a4', 'a5', 'a6', 'a7']) state.staff.find((s) => s.id === id)!.active = false;
    const result = autoSchedule(state, '2026-08');
    const stats = staffStats(applyResult(state, result), '2026-08');
    expect(stats.every((s) => s.overtimeHours === 0)).toBe(true);
  });
});

describe('決定性與效能', () => {
  it('同樣的資料加同樣的 seed，結果完全相同', () => {
    const state = freshState();
    setLeave(state, 'a3', { '2026-08-12': 'off', '2026-08-13': 'off' });
    const a = autoSchedule(state, '2026-08', 7);
    const b = autoSchedule(state, '2026-08', 7);
    expect(b).toEqual(a);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    // 沒給 seed 時也是固定的
    expect(autoSchedule(state, '2026-08')).toEqual(autoSchedule(state, '2026-08'));
  });

  it('不同 seed 都排得滿、都不違法', () => {
    const state = freshState();
    for (const seed of [0, 1, 2, 3, 42, 20260801]) {
      const result = autoSchedule(state, '2026-08', seed);
      expect(result.shortages, `seed ${seed}`).toEqual([]);
      expect(evaluateMonth(applyResult(state, result), '2026-08').filter((a) => a.severity !== 'notice'), `seed ${seed}`).toEqual([]);
    }
  });

  it('不讀現在時間、不用 Math.random', () => {
    const random = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('引擎不可以用 Math.random');
    });
    const now = vi.spyOn(Date, 'now').mockImplementation(() => {
      throw new Error('引擎不可以讀現在時間');
    });
    try {
      const state = freshState();
      const result = autoSchedule(state, '2026-08', 3);
      const next = applyResult(state, result);
      evaluateMonth(next, '2026-08');
      staffStats(next, '2026-08');
      expect(random).not.toHaveBeenCalled();
      expect(now).not.toHaveBeenCalled();
    } finally {
      random.mockRestore();
      now.mockRestore();
    }
  });

  it('需求遠超過人力時（每位醫師配 2 至 3 位助理、流動整個月請假）也在 1 秒內，而且照樣不違法、不排加班', () => {
    for (const assistPerDoctor of [2, 3]) {
      for (const floaterAway of [false, true]) {
        const state = freshState();
        state.rules['C-ASSIST'].value = assistPerDoctor;
        if (floaterAway) setLeave(state, 'f1', Object.fromEntries(monthDates('2026-08').map((d) => [d, 'off' as const])));
        const label = `每位醫師 ${assistPerDoctor} 位助理${floaterAway ? '、流動請假' : ''}`;
        const t0 = performance.now();
        const result = autoSchedule(state, '2026-08');
        expect(performance.now() - t0, label).toBeLessThan(1000);
        expect(result.shortages.length, label).toBeGreaterThan(0);
        const next = applyResult(state, result);
        const alerts = evaluateMonth(next, '2026-08');
        expect(lawCriticals(alerts), label).toEqual([]);
        expect(alerts.filter((a) => a.severity === 'cost'), label).toEqual([]);
        expectShortagesMatch(alerts, result);
        expectHardLimits(state, '2026-08', result);
        expect(totals(result).floaters > 0, label).toBe(!floaterAway);
      }
    }
  });

  it('每位醫師配 2 位助理：週一要 18 診、8 個人各 2 診最多 16 診，缺額剛好就是排不進去的那幾診', () => {
    const state = freshState();
    state.rules['C-ASSIST'].value = 2;
    const result = autoSchedule(state, '2026-08');
    for (const monday of ['2026-08-03', '2026-08-10', '2026-08-17', '2026-08-24', '2026-08-31']) {
      const missing = result.shortages.filter((x) => x.date === monday).reduce((n, x) => n + x.missing, 0);
      expect(missing, monday).toBe(2);
    }
    // 週三、週五、週六的需求在人力範圍內，不該缺人
    for (const date of monthDates('2026-08')) {
      if ([3, 5, 6].includes(weekdayOf(date))) expect(result.shortages.filter((x) => x.date === date), date).toEqual([]);
    }
  });

  it('一個月的自動排班在 1 秒內；警示重算在 50 毫秒內', () => {
    const state = freshState();
    autoSchedule(state, '2026-08'); // 暖機
    const t0 = performance.now();
    const result = autoSchedule(state, '2026-08');
    const auto = performance.now() - t0;
    const next = applyResult(state, result);
    evaluateMonth(next, '2026-08');
    const t1 = performance.now();
    evaluateMonth(next, '2026-08');
    const evaluate = performance.now() - t1;
    expect(auto).toBeLessThan(1000);
    expect(evaluate).toBeLessThan(50);
  });
});
