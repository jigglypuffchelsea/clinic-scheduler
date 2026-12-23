import { describe, expect, it } from 'vitest';
import { autoSchedule } from '../src/domain/autoSchedule';
import { defaultState } from '../src/domain/defaults';
import { buildLeaveForm } from '../src/domain/leave';
import { normalizeState } from '../src/domain/normalize';
import { evaluateMonth, staffStats } from '../src/domain/rules';
import type { AppState } from '../src/domain/types';

const YM = '2027-01';
const base = (): AppState => {
  const s = defaultState();
  return { ...s, schedule: autoSchedule(s, YM, 1).days, leaves: { [`${YM}:a1`]: { staffId: 'a1', ym: YM, days: { '2027-01-05': 'off' }, note: '回診', submittedAt: '2026-12-22T06:00:00.000Z' } } };
};
const broken = (fn: (s: any) => void): unknown => { const s = structuredClone(base()); fn(s); return s; };
/** 每個畫面會用到的計算都跑一次，任何一個丟錯就是白畫面 */
const usable = (s: AppState | null): void => {
  expect(s).not.toBeNull();
  evaluateMonth(s!, YM); staffStats(s!, YM); buildLeaveForm(s!, YM, null); autoSchedule(s!, YM);
};

describe('備份檢查', () => {
  it('自己產生的備份原封不動，連欄位順序都一樣', () => {
    const s = base(), once = normalizeState(JSON.parse(JSON.stringify(s)));
    expect(once).toEqual(s);
    expect(JSON.stringify(normalizeState(once))).toBe(JSON.stringify(once));
  });
  it.each<[string, (s: any) => void]>([
    ['缺 dayOverrides', (s) => delete s.config.dayOverrides],
    ['缺晚診設定', (s) => delete s.config.sessions.e],
    ['缺每週門診', (s) => delete s.config.doctorPattern],
    ['規則是 null', (s) => { s.rules['C-DAILY'] = null; }],
    ['某天班表缺陣列', (s) => { s.schedule['2027-01-05'] = { m: { doctors: ['d1'] } }; }],
    ['某天班表是 null', (s) => { s.schedule['2027-01-05'] = null; }],
    ['排休缺日期', (s) => { s.leaves[`${YM}:a1`].days = null; }],
    ['時間格式錯誤', (s) => { s.config.sessions.m.start = '99:99'; }],
    ['不存在的日期', (s) => { s.schedule['2027-02-31'] = s.schedule['2027-01-05']; s.config.cycleStart = '2027-02-31'; }],
  ])('%s：補成可用的資料，不會讓畫面壞掉', (_, fn) => usable(normalizeState(broken(fn))));
  it('只有骨架的檔案也能用', () => usable(normalizeState({ schemaVersion: 1, staff: [], config: { sessions: {}, openSessions: {}, doctorPattern: {} }, schedule: {}, leaves: {} })));
  it.each<[string, unknown]>([
    ['null', null], ['陣列', []], ['別的 JSON', { a: 1 }], ['版本比這一頁新', broken((s) => { s.schemaVersion = 3; })], ['沒有版本', broken((s) => { delete s.schemaVersion; })],
    ['人員沒有職務', broken((s) => delete s.staff[0].role)], ['人員代碼重複', broken((s) => { s.staff[1].id = s.staff[0].id; })],
  ])('%s：整份拒絕', (_, v) => expect(normalizeState(v)).toBeNull());
  it('法定規則不能靠改備份檔關掉', () => {
    const s = normalizeState(broken((x) => { x.rules['DO-03'] = { enabled: false, value: null }; }));
    expect(s!.rules['DO-03'].enabled).toBe(true);
  });
  it('排休的歸屬以內容為準，不看被改過的 key', () => {
    const s = normalizeState(broken((x) => { x.leaves['__proto__x'] = x.leaves[`${YM}:a1`]; delete x.leaves[`${YM}:a1`]; }));
    expect(Object.keys(s!.leaves)).toEqual([`${YM}:a1`]);
  });
});

describe('已停用的人', () => {
  it('這個月上過班的仍列在工時統計，沒上班的不列', () => {
    const s = base(), off = (id: string): AppState => ({ ...s, staff: s.staff.map((p) => (p.id === id ? { ...p, active: false } : p)) });
    expect(staffStats(off('a2'), YM).some((x) => x.staffId === 'a2')).toBe(true);
    expect(staffStats(off('f1'), YM).some((x) => x.staffId === 'f1')).toBe(false);
  });
});
