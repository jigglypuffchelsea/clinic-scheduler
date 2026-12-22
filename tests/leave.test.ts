/** 排休表單、員工端即時試算、排休衝突 */
import { describe, expect, it } from 'vitest';
import { analyzeLeave, buildLeaveForm, leaveKey, offConflicts } from '../src/domain/leave';
import { decodeForm, encodeForm } from '../src/domain/leaveCode';
import type { ISODate, LeaveForm, LeaveKind } from '../src/domain/types';
import { assistantWorks, dates, freshState, setLeave } from './helpers';

const picks = (kind: LeaveKind, ...days: ISODate[]): Record<ISODate, LeaveKind> =>
  Object.fromEntries(days.map((d) => [d, kind]));

describe('buildLeaveForm 排休表單', () => {
  it('leaveKey 是「年月:代碼」', () => {
    expect(leaveKey('2026-08', 'a1')).toBe('2026-08:a1');
  });

  it('列出休診日、國定假日、每人應休天數；只列在職人員', () => {
    const s = freshState();
    s.staff.find((x) => x.id === 'a7')!.active = false;
    s.staff.find((x) => x.id === 'a2')!.monthlyOffDays = 8;
    const form = buildLeaveForm(s, '2026-08', '2026-07-20');
    expect(form).toMatchObject({ v: 1, ym: '2026-08', deadline: '2026-07-20', weekStart: 1, maxStreak: 5 });
    expect(form.closed).toEqual([2, 9, 16, 23, 30]);
    expect(form.holidays).toEqual([]);
    expect(form.staff).toHaveLength(s.staff.length - 1);
    expect(form.staff.some((x) => x.id === 'a7')).toBe(false);
    expect(form.staff.find((x) => x.id === 'a1')).toEqual({ id: 'a1', name: '助理 A', role: 'assistant', offTotal: 10, carryStreak: 0 });
    expect(form.staff.find((x) => x.id === 'a2')?.offTotal).toBe(8);
    // 週一至五取最長兩診 7 小時（21 天）、週六 6.5 小時（5 天）
    expect(form.dayHours).toBe(6.9);
  });

  it('國定假日休診也列入休診日；投票日與補假日不列', () => {
    const s = freshState();
    const jan = buildLeaveForm(s, '2027-01', null);
    expect(jan.deadline).toBeNull();
    expect(jan.closed).toEqual([1, 3, 10, 17, 24, 31]);
    expect(jan.holidays).toEqual([{ d: 1, name: '中華民國開國紀念日' }]);
    const nov = buildLeaveForm(s, '2026-11', null);
    expect(nov.holidays).toEqual([]);
    expect(nov.closed).not.toContain(28);
  });

  it('不含班表，也不含任何人的排休內容', () => {
    const s = freshState();
    setLeave(s, 'a2', { '2026-08-12': 'off' });
    assistantWorks(s, 'a3', 'ma', '2026-08-12');
    const form = buildLeaveForm(s, '2026-08', null);
    expect(Object.keys(form).sort()).toEqual(['closed', 'dayHours', 'deadline', 'holidays', 'maxStreak', 'staff', 'v', 'weekStart', 'ym']);
    for (const row of form.staff) expect(Object.keys(row).sort()).toEqual(['carryStreak', 'id', 'name', 'offTotal', 'role']);
    expect(JSON.stringify(form)).not.toContain('2026-08-12');
  });

  it('carryStreak 取上個月月底已連續上班的天數；沒有班表就是 0', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'ma', ...dates('2026-07-29', 3));
    assistantWorks(s, 'a2', 'ma', '2026-07-29', '2026-07-30');
    const form = buildLeaveForm(s, '2026-08', null);
    expect(form.staff.find((x) => x.id === 'a1')?.carryStreak).toBe(3);
    expect(form.staff.find((x) => x.id === 'a2')?.carryStreak).toBe(0);
    expect(form.staff.find((x) => x.id === 'a3')?.carryStreak).toBe(0);
  });

  it('連續上班上限取診所設定與法定 6 天較嚴者', () => {
    const s = freshState();
    s.rules['C-STREAK'].enabled = false;
    expect(buildLeaveForm(s, '2026-08', null).maxStreak).toBe(6);
    s.rules['C-STREAK'] = { enabled: true, value: 4 };
    expect(buildLeaveForm(s, '2026-08', null).maxStreak).toBe(4);
  });

  it('可以寫進排休連結再讀回來', () => {
    const form = buildLeaveForm(freshState(), '2027-01', '2026-12-28');
    expect(decodeForm(encodeForm(form))).toEqual(form);
  });
});

describe('analyzeLeave 員工端試算', () => {
  const form = (): LeaveForm => buildLeaveForm(freshState(), '2026-08', null);

  it('休診日自動算休：應休 10 天、5 個週日已休，還要自己選 5 天', () => {
    const r = analyzeLeave(form(), 'a1', {});
    expect(r).toMatchObject({ offTotal: 10, closedOff: 5, toPick: 5, picked: 0, remaining: 5, annual: 0 });
    expect(r.canSubmit).toBe(false);
    expect(r.messages[0]).toEqual({ tone: 'warn', text: '還沒選。這個月要選 5 天排休。' });
    expect(r.workDays).toBe(26);
    expect(r.estimatedHours).toBe(179.4);
  });

  it('沒選滿 → 提醒還差幾天，但可以送出', () => {
    const r = analyzeLeave(form(), 'a1', picks('off', '2026-08-05', '2026-08-12', '2026-08-19'));
    expect(r).toMatchObject({ picked: 3, remaining: 2, canSubmit: true, workDays: 23 });
    expect(r.messages.some((m) => m.tone === 'warn' && m.text === '還差 2 天沒選。')).toBe(true);
  });

  it('剛好選滿', () => {
    const r = analyzeLeave(form(), 'a1', picks('off', '2026-08-05', '2026-08-12', '2026-08-19', '2026-08-26', '2026-08-31'));
    expect(r).toMatchObject({ picked: 5, remaining: 0, canSubmit: true });
    expect(r.messages).toEqual([{ tone: 'ok', text: '排休選好了，共 5 天。' }]);
    expect(r.longStreaks).toEqual([]);
  });

  it('選超過 → 提醒，仍可送出，由主管決定', () => {
    const r = analyzeLeave(form(), 'a1', picks('off', ...dates('2026-08-03', 6)));
    expect(r).toMatchObject({ picked: 6, remaining: -1, canSubmit: true });
    expect(r.messages.some((m) => m.text.includes('多選了 1 天'))).toBe(true);
  });

  it('選在休診日的不計；別的月份的日期不計', () => {
    const r = analyzeLeave(form(), 'a1', picks('off', '2026-08-02', '2026-09-01', '2026-08-05'));
    expect(r.picked).toBe(1);
    expect(r.closedOff).toBe(5);
  });

  it('特休不算在排休天數裡，但那天不用上班', () => {
    const r = analyzeLeave(form(), 'a1', { ...picks('annual', '2026-08-06', '2026-08-07'), ...picks('off', '2026-08-12') });
    expect(r).toMatchObject({ picked: 1, annual: 2, remaining: 4, workDays: 31 - 5 - 1 - 2, canSubmit: true });
    expect(r.messages.some((m) => m.text === '特休 2 天，不算在排休天數裡。')).toBe(true);
  });

  it('只選特休也算有選，可以送出', () => {
    const r = analyzeLeave(form(), 'a1', picks('annual', '2026-08-06'));
    expect(r.canSubmit).toBe(true);
    expect(r.picked).toBe(0);
  });

  it('連續上班超過上限的區段：整週沒選就是週一到週六連 6 天', () => {
    const r = analyzeLeave(form(), 'a1', picks('off', '2026-08-05', '2026-08-12', '2026-08-19', '2026-08-26'));
    // 8/3、8/10、8/17 那三週都有選；8/24 那週選了 8/26；沒有連續超過 5 天的
    expect(r.longStreaks).toEqual([]);
    const r2 = analyzeLeave(form(), 'a1', picks('off', '2026-08-05'));
    expect(r2.longStreaks).toEqual([
      { start: '2026-08-10', end: '2026-08-15', days: 6 },
      { start: '2026-08-17', end: '2026-08-22', days: 6 },
      { start: '2026-08-24', end: '2026-08-29', days: 6 },
    ]);
    expect(r2.longestStreak).toBe(6);
    expect(r2.messages.some((m) => m.tone === 'warn' && m.text.startsWith('8/10–8/15 連續上班 6 天'))).toBe(true);
  });

  it('月初的連續天數會接上上個月月底', () => {
    const s = freshState();
    // 7/27（一）到 7/31（五）上了 5 天；8/1（六）再上就是第 6 天
    assistantWorks(s, 'a1', 'ma', ...dates('2026-07-27', 5));
    const f = buildLeaveForm(s, '2026-08', null);
    const r = analyzeLeave(f, 'a1', picks('off', '2026-08-05', '2026-08-12', '2026-08-19', '2026-08-26'));
    expect(r.longStreaks).toEqual([{ start: '2026-07-27', end: '2026-08-01', days: 6 }]);
    // 8/1 選休就沒事
    const r2 = analyzeLeave(f, 'a1', picks('off', '2026-08-01', '2026-08-05', '2026-08-12', '2026-08-19', '2026-08-26'));
    expect(r2.longStreaks).toEqual([]);
    // 別人不受影響
    expect(analyzeLeave(f, 'a2', picks('off', '2026-08-05', '2026-08-12', '2026-08-19', '2026-08-26')).longStreaks).toEqual([]);
  });

  it('全年無休的診所：完整落在本月卻沒有休息日的週要提醒；特休不算休息日', () => {
    const s = freshState();
    s.config.openSessions[0] = ['m'];
    const f = buildLeaveForm(s, '2026-08', null);
    expect(f.closed).toEqual([]);
    const r = analyzeLeave(f, 'a1', { ...picks('off', '2026-08-05', '2026-08-25'), ...picks('annual', '2026-08-12') });
    // 完整的週：8/3–8/9、8/10–8/16、8/17–8/23、8/24–8/30；頭尾不完整的週不列
    expect(r.weeksWithoutOff).toEqual([
      { start: '2026-08-10', end: '2026-08-16' },
      { start: '2026-08-17', end: '2026-08-23' },
    ]);
    expect(r.messages[0]).toEqual({ tone: 'error', text: '8/10–8/16 這一週沒有休息日，至少選 1 天休。' });
    expect(r.toPick).toBe(10);
  });

  it('預設診所每週日休診，不會有整週沒休的情形', () => {
    expect(analyzeLeave(form(), 'a1', picks('off', '2026-08-05')).weeksWithoutOff).toEqual([]);
  });

  it('應休天數已被休診日滿足時，不用另外選', () => {
    const s = freshState();
    s.staff.find((x) => x.id === 'a1')!.monthlyOffDays = 5;
    const r = analyzeLeave(buildLeaveForm(s, '2026-08', null), 'a1', {});
    expect(r).toMatchObject({ toPick: 0, remaining: 0 });
    expect(r.messages[0].tone).toBe('ok');
  });

  it('連結裡找不到這個人 → 不能送出', () => {
    const r = analyzeLeave(form(), 'zz', picks('off', '2026-08-05'));
    expect(r.canSubmit).toBe(false);
    expect(r.messages[0].tone).toBe('error');
  });
});

describe('offConflicts 排休衝突', () => {
  it('同一天同職務排休（含特休）超過上限才列出', () => {
    const s = freshState();
    setLeave(s, 'a1', { '2026-08-12': 'off', '2026-08-13': 'off' });
    setLeave(s, 'a2', { '2026-08-12': 'annual', '2026-08-13': 'off' });
    setLeave(s, 'a3', { '2026-08-12': 'off' });
    setLeave(s, 'r1', { '2026-08-12': 'off' });
    expect(offConflicts(s, '2026-08')).toEqual([{ date: '2026-08-12', role: 'assistant', staffIds: ['a1', 'a2', 'a3'] }]);
    expect(offConflicts(s, '2026-09')).toEqual([]);
  });

  it('依診所設定的上限；規則關閉就不列', () => {
    const s = freshState();
    setLeave(s, 'r1', { '2026-08-12': 'off' });
    setLeave(s, 'r2', { '2026-08-12': 'off' });
    expect(offConflicts(s, '2026-08')).toEqual([]);
    s.rules['C-OFFCAP'].value = 1;
    expect(offConflicts(s, '2026-08')).toEqual([{ date: '2026-08-12', role: 'reception', staffIds: ['r1', 'r2'] }]);
    s.rules['C-OFFCAP'].enabled = false;
    expect(offConflicts(s, '2026-08')).toEqual([]);
  });

  it('離職人員、休診日不算', () => {
    const s = freshState();
    for (const id of ['a1', 'a2', 'a3']) setLeave(s, id, { '2026-08-12': 'off', '2026-08-16': 'off' });
    s.staff.find((x) => x.id === 'a3')!.active = false;
    expect(offConflicts(s, '2026-08')).toEqual([]);
  });
});
