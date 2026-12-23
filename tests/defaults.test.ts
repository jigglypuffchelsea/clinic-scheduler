import { describe, expect, it } from 'vitest';
import {
  defaultRules,
  defaultState,
  HOUR_SYSTEM_LABEL,
  HOUR_SYSTEMS,
  OVERTIME_LIMITS,
  ROLE_LABEL,
  RULE_DEFS,
} from '../src/domain/defaults';
import type { RuleId } from '../src/domain/types';

const ALL_RULES: RuleId[] = [
  'C-ASSIST', 'C-RECEPTION', 'C-PAIR', 'C-DAILY', 'C-STREAK', 'C-LEAVE', 'C-OFFCAP', 'C-OFFMIN', 'C-OTWARN',
  'WH-01', 'WH-02', 'OT-01', 'OT-02', 'OT-03', 'RS-01', 'RS-04', 'DO-01', 'DO-01B', 'DO-03', 'HD-01', 'NF-02', 'PT-01',
];

describe('預設資料', () => {
  const state = defaultState();

  it('人員沿用舊版：醫師 9、助理 7、櫃檯 4、流動 1', () => {
    const ids = (role: string): string[] => state.staff.filter((s) => s.role === role).map((s) => s.id);
    expect(ids('doctor')).toEqual(['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'd8', 'd9']);
    expect(ids('assistant')).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']);
    expect(ids('reception')).toEqual(['r1', 'r2', 'r3', 'r4']);
    expect(ids('floater')).toEqual(['f1']);
    expect(state.staff.find((s) => s.id === 'd7')?.name).toBe('醫師 G');
    expect(state.staff.every((s) => s.active && !s.partTime && !s.nightRestricted && s.monthlyOffDays === null)).toBe(true);
  });

  it('診所受僱醫師不適用勞基法，其他人適用', () => {
    for (const s of state.staff) expect(s.underLaborLaw).toBe(s.role !== 'doctor');
  });

  it('診別時間與開診日', () => {
    const { sessions, openSessions } = state.config;
    expect([sessions.m.start, sessions.m.end]).toEqual(['09:30', '12:30']);
    expect([sessions.a.start, sessions.a.end]).toEqual(['14:00', '17:30']);
    expect([sessions.e.start, sessions.e.end]).toEqual(['18:00', '21:30']);
    expect(openSessions[0]).toEqual([]);
    for (const wd of [1, 2, 3, 4, 5] as const) expect(openSessions[wd]).toEqual(['m', 'a', 'e']);
    expect(openSessions[6]).toEqual(['m', 'a']);
    expect(state.config).toMatchObject({
      closedOnHolidays: true,
      hourSystem: 'normal',
      weekStart: 1,
      overtimeConsent: false,
      cycleStart: '2027-01-04',
      dayOverrides: {},
    });
    expect(state.schedule).toEqual({});
    expect(state.leaves).toEqual({});
  });

  it('固定門診照舊版，醫師 G 只在單數週', () => {
    const p = state.config.doctorPattern;
    const ids = (wd: 0 | 1 | 2 | 3 | 4 | 5 | 6, s: 'm' | 'a' | 'e'): string[] => p[wd][s].map((x) => x.staffId);
    expect(ids(1, 'm')).toEqual(['d1', 'd2']);
    expect(ids(1, 'e')).toEqual(['d1', 'd3', 'd5', 'd8']);
    expect(ids(2, 'e')).toEqual(['d6', 'd5', 'd7', 'd9']);
    expect(ids(3, 'e')).toEqual(['d5', 'd4']);
    expect(ids(4, 'a')).toEqual(['d2', 'd7', 'd5']);
    expect(ids(5, 'e')).toEqual(['d1', 'd2', 'd9']);
    expect(ids(6, 'm')).toEqual(['d8']);
    expect(ids(6, 'e')).toEqual([]);
    expect(ids(0, 'm')).toEqual([]);
    const all = Object.values(p).flatMap((day) => Object.values(day).flat());
    for (const slot of all) expect(slot.weeks).toBe(slot.staffId === 'd7' ? 'odd' : 'every');
    expect(all.filter((s) => s.staffId === 'd7')).toHaveLength(6);
  });

  it('每次呼叫都是新的物件', () => {
    const other = defaultState();
    other.staff[0].name = '改掉';
    other.config.openSessions[1].pop();
    expect(defaultState().staff[0].name).toBe('醫師 A');
    expect(defaultState().config.openSessions[1]).toEqual(['m', 'a', 'e']);
  });
});

describe('規則說明與預設值', () => {
  it('每條規則都有一份說明，而且只有一份', () => {
    expect(RULE_DEFS.map((d) => d.id).sort()).toEqual([...ALL_RULES].sort());
    for (const def of RULE_DEFS) {
      expect(def.title.length).toBeGreaterThan(0);
      expect(def.description.length).toBeGreaterThan(5);
      if (def.source === 'law') {
        expect(def.article).toBeTruthy();
        expect(def.url).toMatch(/^https:\/\/(law\.moj\.gov\.tw|www\.mol\.gov\.tw)\//);
      } else {
        expect(def.article).toBeNull();
      }
    }
  });

  it('預設門檻', () => {
    const rules = defaultRules();
    expect(Object.keys(rules).sort()).toEqual([...ALL_RULES].sort());
    expect(Object.values(rules).every((r) => r.enabled)).toBe(true);
    const value = (id: RuleId): number | null => rules[id].value;
    expect(value('C-ASSIST')).toBe(1);
    expect(value('C-RECEPTION')).toBe(2);
    expect(value('C-DAILY')).toBe(2);
    expect(value('C-STREAK')).toBe(5);
    expect(value('C-OFFCAP')).toBe(2);
    expect(value('C-OTWARN')).toBe(36);
    expect(value('OT-01')).toBe(12);
    expect(value('RS-01')).toBe(11);
    expect(value('DO-03')).toBe(6);
    for (const id of ['WH-01', 'WH-02', 'OT-02', 'OT-03', 'DO-01'] as const) expect(value(id)).toBeNull();
  });

  it('違法等級的法定規則不能關閉；法定值只能調嚴', () => {
    const def = (id: RuleId) => RULE_DEFS.find((d) => d.id === id)!;
    for (const d of RULE_DEFS) {
      if (d.source === 'law' && d.severity === 'critical') expect(d.canDisable).toBe(false);
      if (d.source === 'clinic') expect(d.canDisable).toBe(true);
    }
    expect(def('OT-01').range?.max).toBe(12);
    expect(def('RS-01').range?.min).toBe(11);
    expect(def('DO-03').range?.max).toBe(6);
    for (const id of ['WH-01', 'WH-02', 'OT-02', 'OT-03', 'DO-01'] as const) expect(def(id).range).toBeNull();
  });

  it('工時制度常數與法條一致', () => {
    expect(HOUR_SYSTEMS.normal).toMatchObject({ cycleWeeks: 1, dailyNormal: 8, cycleNormal: 40, restDaysPerCycle: 2 });
    expect(HOUR_SYSTEMS.w2).toMatchObject({ cycleWeeks: 2, dailyNormal: 10, weeklyCap: 48, cycleNormal: 80, restDaysPerCycle: 4 });
    expect(HOUR_SYSTEMS.w4).toMatchObject({ cycleWeeks: 4, dailyNormal: 10, weeklyCap: null, cycleNormal: 160, restDaysPerCycle: 8 });
    expect(HOUR_SYSTEMS.w8).toMatchObject({ cycleWeeks: 8, dailyNormal: 8, weeklyCap: 48, cycleNormal: 320, restDaysPerCycle: 16 });
    expect(HOUR_SYSTEMS.w4.mandatoryRest).toEqual({ everyWeeks: 2, days: 2 });
    expect(HOUR_SYSTEMS.w4.streakLimitApplies).toBe(false);
    for (const id of ['normal', 'w2', 'w8'] as const) {
      expect(HOUR_SYSTEMS[id].mandatoryRest).toEqual({ everyWeeks: 1, days: 1 });
      expect(HOUR_SYSTEMS[id].streakLimitApplies).toBe(true);
    }
    expect(OVERTIME_LIMITS).toMatchObject({ monthly: 46, monthlyWithConsent: 54, quarterWithConsent: 138 });
    expect(Object.keys(HOUR_SYSTEM_LABEL).sort()).toEqual(['normal', 'w2', 'w4', 'w8']);
    expect(ROLE_LABEL.reception).toBe('櫃檯');
  });
});
