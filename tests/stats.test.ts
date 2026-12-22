/** 工時統計、應休天數、候選人狀態 */
import { describe, expect, it } from 'vitest';
import { candidateStatus, offTarget, staffStats } from '../src/domain/rules';
import type { AppState } from '../src/domain/types';
import { assistantWorks, dates, freshState, markScheduled, setLeave, work } from './helpers';

const statOf = (s: AppState, ym: string, id: string) => staffStats(s, ym).find((x) => x.staffId === id)!;

describe('offTarget 應休天數', () => {
  it('自動計算 = 週六日天數 + 國定假日天數', () => {
    const s = freshState();
    // 2026-08：5 個週六 + 5 個週日，沒有國定假日
    expect(offTarget(s, 'a1', '2026-08')).toBe(10);
    // 2027-01：10 天週末 + 元旦
    expect(offTarget(s, 'a1', '2027-01')).toBe(11);
    // 2027-02：8 天週末 + 春節 5 天 + 和平紀念日（落在週末的國定假日要另外補假，所以兩邊都算）
    expect(offTarget(s, 'a1', '2027-02')).toBe(14);
  });

  it('政府補假日、投票日不算', () => {
    const s = freshState();
    // 2026-11：9 天週末；11/28 投票日不算
    expect(offTarget(s, 'a1', '2026-11')).toBe(9);
    // 2026-02：8 天週末 + 6 天國定假日；2/20、2/27 補假日不算
    expect(offTarget(s, 'a1', '2026-02')).toBe(14);
  });

  it('有填每月應休天數就用它；查無此人回 0', () => {
    const s = freshState();
    s.staff.find((x) => x.id === 'a1')!.monthlyOffDays = 8;
    expect(offTarget(s, 'a1', '2026-08')).toBe(8);
    expect(offTarget(s, 'a2', '2026-08')).toBe(10);
    expect(offTarget(s, 'nobody', '2026-08')).toBe(0);
  });
});

describe('staffStats 工時統計', () => {
  it('工時用各診實際起訖：早午 6.5、午晚 7，不是每診 3 小時', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'ma', '2026-08-03');
    assistantWorks(s, 'a1', 'ae', '2026-08-04');
    assistantWorks(s, 'a1', 'e', '2026-08-05');
    const st = statOf(s, '2026-08', 'a1');
    expect(st).toMatchObject({ sessions: 5, hours: 17, workDays: 3, eveningSessions: 2, overtimeHours: 0 });
  });

  it('改了診別時間，工時跟著變', () => {
    const s = freshState();
    s.config.sessions.m = { ...s.config.sessions.m, start: '08:00', end: '12:00' };
    assistantWorks(s, 'a1', 'm', '2026-08-03');
    expect(statOf(s, '2026-08', 'a1').hours).toBe(4);
  });

  it('休假天數：沒上班的日子扣掉特休；特休落在休診日不算', () => {
    const s = freshState();
    setLeave(s, 'a1', { '2026-08-06': 'annual', '2026-08-07': 'off', '2026-08-09': 'annual' });
    assistantWorks(s, 'a1', 'ma', ...dates('2026-08-03', 3));
    const st = statOf(s, '2026-08', 'a1');
    expect(st.workDays).toBe(3);
    expect(st.annualDays).toBe(1);
    expect(st.offDays).toBe(31 - 3 - 1);
    expect(st.offTarget).toBe(10);
  });

  it('只列在職人員；醫師也有工時', () => {
    const s = freshState();
    s.staff.find((x) => x.id === 'a7')!.active = false;
    work(s, '2026-08-03', 'ma', { doctors: ['d1'], assistants: ['a1'], receptionists: ['r1'] });
    const stats = staffStats(s, '2026-08');
    expect(stats).toHaveLength(s.staff.length - 1);
    expect(stats.some((x) => x.staffId === 'a7')).toBe(false);
    expect(statOf(s, '2026-08', 'd1')).toMatchObject({ sessions: 2, hours: 6.5, overtimeHours: 0 });
  });

  it('最長連續上班天數會接上相鄰月份', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'm', ...dates('2026-07-29', 4));
    assistantWorks(s, 'a1', 'm', ...dates('2026-08-10', 2));
    expect(statOf(s, '2026-08', 'a1').longestStreak).toBe(4);
    expect(statOf(s, '2026-07', 'a1').longestStreak).toBe(4);
    expect(statOf(s, '2026-09', 'a1').longestStreak).toBe(0);
  });

  it('休診的診就算班表裡有人也不計入', () => {
    const s = freshState();
    // 週六沒有晚診、週日休診
    work(s, '2026-08-01', 'mae', { assistants: ['a1'] });
    work(s, '2026-08-02', 'm', { assistants: ['a1'] });
    expect(statOf(s, '2026-08', 'a1')).toMatchObject({ sessions: 2, hours: 6.5, workDays: 1 });
  });
});

describe('candidateStatus 候選人狀態', () => {
  const byId = (rows: ReturnType<typeof candidateStatus>, id: string) => rows.find((r) => r.staffId === id)!;

  it('只列該職務的在職人員；可直接排的在前，工時少的在前', () => {
    const s = freshState();
    s.staff.find((x) => x.id === 'a7')!.active = false;
    assistantWorks(s, 'a1', 'ae', '2027-01-11', '2027-01-12');
    assistantWorks(s, 'a2', 'm', '2027-01-11');
    setLeave(s, 'a3', { '2027-01-13': 'off' });
    markScheduled(s, '2027-01-13');
    const rows = candidateStatus(s, '2027-01-13', 'm', 'assistant');
    expect(rows.map((r) => r.staffId).sort()).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6']);
    expect(rows[rows.length - 1]).toMatchObject({ staffId: 'a3', level: 'blocked', reasons: ['排休'] });
    const ok = rows.filter((r) => r.level === 'ok');
    expect(ok.map((r) => r.staffId)).toEqual(['a4', 'a5', 'a6', 'a2', 'a1']);
    expect(byId(rows, 'a1').monthHours).toBe(14);
    expect(byId(rows, 'a2').monthHours).toBe(3);
  });

  it('當天已經 2 診 → 可以排但會提醒（超過每日診數、也超過 8 小時）', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'ma', '2027-01-13');
    const row = byId(candidateStatus(s, '2027-01-13', 'e', 'assistant'), 'a1');
    expect(row.level).toBe('warn');
    expect(row.reasons).toContain('今天已 2 診');
    expect(row.reasons).toContain('當天超過 8 小時，算加班');
  });

  it('這週已經上 5 天 → 第 6 天是休息日出勤，也是連續第 6 天', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'm', ...dates('2027-01-11', 5));
    markScheduled(s, '2027-01-16');
    const row = byId(candidateStatus(s, '2027-01-16', 'm', 'assistant'), 'a1');
    expect(row.level).toBe('warn');
    expect(row.reasons).toContain('休息日出勤，要給加班費');
    expect(row.reasons).toContain('連續第 6 天');
  });

  it('會變成連續第 7 天、或整週沒有例假 → 不能排', () => {
    const s = freshState();
    s.config.dayOverrides['2027-01-17'] = ['m'];
    assistantWorks(s, 'a1', 'm', ...dates('2027-01-11', 6));
    markScheduled(s, '2027-01-17');
    const row = byId(candidateStatus(s, '2027-01-17', 'm', 'assistant'), 'a1');
    expect(row.level).toBe('blocked');
    expect(row.reasons).toContain('這週會沒有例假');
    expect(row.reasons.some((r) => r.includes('連續第 7 天'))).toBe(true);
  });

  it('補在中間那天，會把前後接成一長串', () => {
    const s = freshState();
    s.config.dayOverrides['2027-01-17'] = ['m'];
    assistantWorks(s, 'a1', 'm', ...dates('2027-01-14', 3), ...dates('2027-01-18', 3));
    markScheduled(s, '2027-01-17');
    const row = byId(candidateStatus(s, '2027-01-17', 'm', 'assistant'), 'a1');
    expect(row.level).toBe('blocked');
    expect(row.reasons.some((r) => r.includes('連續上班 7 天'))).toBe(true);
  });

  it('已經在這一診的人：顯示這一診目前造成的狀況', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'mae', '2027-01-13');
    assistantWorks(s, 'a2', 'm', '2027-01-13');
    const rows = candidateStatus(s, '2027-01-13', 'e', 'assistant');
    expect(byId(rows, 'a1').level).toBe('warn');
    expect(byId(rows, 'a1').reasons).toContain('當天排了 3 診');
    expect(byId(rows, 'a2').level).toBe('ok');
    // 查詢不會改到班表
    expect(s.schedule['2027-01-13'].e.assistants).toEqual(['a1']);
  });

  it('特休、休診的診', () => {
    const s = freshState();
    setLeave(s, 'r1', { '2027-01-13': 'annual' });
    expect(byId(candidateStatus(s, '2027-01-13', 'm', 'reception'), 'r1')).toMatchObject({ level: 'blocked', reasons: ['特休'] });
    const closed = candidateStatus(s, '2027-01-16', 'e', 'reception');
    expect(closed.every((r) => r.level === 'blocked' && r.reasons[0] === '這一診休診')).toBe(true);
  });

  it('醫師只檢查請假，不套用工時規定', () => {
    const s = freshState();
    setLeave(s, 'd2', { '2027-01-13': 'off' });
    work(s, '2027-01-13', 'ma', { doctors: ['d1'] });
    const rows = candidateStatus(s, '2027-01-13', 'e', 'doctor');
    expect(rows).toHaveLength(9);
    expect(byId(rows, 'd1').level).toBe('ok');
    expect(byId(rows, 'd2').level).toBe('blocked');
  });

  it('換班不足 11 小時 → 不能排', () => {
    const s = freshState();
    s.config.sessions.e.end = '22:30';
    s.config.sessions.m.start = '08:30';
    assistantWorks(s, 'a1', 'e', '2027-01-12');
    assistantWorks(s, 'a2', 'm', '2027-01-14');
    markScheduled(s, '2027-01-13');
    const morning = candidateStatus(s, '2027-01-13', 'm', 'assistant');
    expect(byId(morning, 'a1')).toMatchObject({ level: 'blocked', reasons: ['距離前一天下班不到 11 小時'] });
    const evening = candidateStatus(s, '2027-01-13', 'e', 'assistant');
    expect(byId(evening, 'a2')).toMatchObject({ level: 'blocked', reasons: ['距離隔天上班不到 11 小時'] });
  });

  it('本月加班快到上限時，再排加班 → 不能排', () => {
    const s = freshState();
    for (const monday of ['2027-01-04', '2027-01-11']) {
      assistantWorks(s, 'a1', 'mae', ...dates(monday, 5));
      assistantWorks(s, 'a1', 'ma', dates(monday, 6)[5]);
    }
    // 已累計 33 小時；第三週一至五各 10 小時再加 10 → 43
    assistantWorks(s, 'a1', 'mae', ...dates('2027-01-18', 5));
    markScheduled(s, '2027-01-23');
    const row = byId(candidateStatus(s, '2027-01-23', 'm', 'assistant'), 'a1');
    // 週六早診 3 小時是休息日出勤，43 + 3 = 46，沒超過
    expect(row.level).toBe('warn');
    assistantWorks(s, 'a1', 'm', '2027-01-23');
    const again = byId(candidateStatus(s, '2027-01-23', 'a', 'assistant'), 'a1');
    expect(again.level).toBe('blocked');
    expect(again.reasons).toContain('本月加班會超過 46 小時上限');
  });
});
