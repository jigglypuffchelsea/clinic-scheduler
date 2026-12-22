/** 勞基法規則：每條至少一個會觸發、一個不會觸發的案例，並驗證邊界值 */
import { describe, expect, it } from 'vitest';
import { evaluateMonth } from '../src/domain/rules';
import type { AppState } from '../src/domain/types';
import { assistantWorks, dates, freshState, markScheduled, ofRule, setLeave, work } from './helpers';

const YM = '2027-01';
const MON = '2027-01-11';
const staffOf = (s: AppState, id: string) => s.staff.find((x) => x.id === id)!;

/** 三診加起來 13 小時、兩診之間剛好隔 30 分鐘 */
function longSessions(s: AppState): void {
  s.config.sessions.m = { ...s.config.sessions.m, start: '08:00', end: '12:30' };
  s.config.sessions.a = { ...s.config.sessions.a, start: '13:00', end: '17:30' };
  s.config.sessions.e = { ...s.config.sessions.e, start: '18:00', end: '22:00' };
}

describe('WH-01 單日正常工時', () => {
  it('一天 10 小時 → 超過 8 小時的 2 小時算加班；7 小時不算', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'mae', MON);
    assistantWorks(s, 'a2', 'ae', MON);
    const found = ofRule(evaluateMonth(s, YM), 'WH-01');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ staffId: 'a1', severity: 'cost', source: 'law', date: MON });
    expect(found[0].message).toBe('助理 A 1/11（一）排了 10 小時，超過 8 小時的 2 小時算加班');
  });

  it('2 週變形：單日正常工時可到 10 小時', () => {
    const s = freshState();
    s.config.hourSystem = 'w2';
    assistantWorks(s, 'a1', 'mae', MON);
    expect(ofRule(evaluateMonth(s, YM), 'WH-01')).toHaveLength(0);
  });

  it('8 週變形：單日正常工時仍是 8 小時', () => {
    const s = freshState();
    s.config.hourSystem = 'w8';
    assistantWorks(s, 'a1', 'mae', MON);
    expect(ofRule(evaluateMonth(s, YM), 'WH-01')).toHaveLength(1);
  });

  it('醫師不適用', () => {
    const s = freshState();
    work(s, MON, 'mae', { doctors: ['d1'], assistants: ['a1', 'a2'], receptionists: ['r1'] });
    expect(ofRule(evaluateMonth(s, YM), 'WH-01', 'd1')).toHaveLength(0);
  });
});

describe('WH-02 單週或週期正常工時', () => {
  it('2 週變形：單週 50 小時 → 超過 48 的 2 小時算加班；47 小時不算', () => {
    const s = freshState();
    s.config.hourSystem = 'w2';
    assistantWorks(s, 'a1', 'mae', ...dates('2027-01-04', 5));
    assistantWorks(s, 'a2', 'mae', ...dates('2027-01-04', 4));
    assistantWorks(s, 'a2', 'ae', '2027-01-08');
    const found = ofRule(evaluateMonth(s, YM), 'WH-02');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ staffId: 'a1', severity: 'cost', date: '2027-01-08' });
    expect(found[0].message).toContain('這週工時超過 48 小時');
    expect(found[0].message).toContain('多出的 2 小時算加班');
  });

  it('2 週變形：兩週合計超過 80 小時的部分算加班', () => {
    const s = freshState();
    s.config.hourSystem = 'w2';
    // 第一週 47 小時、第二週四天各 10 小時 → 第四天累計 87，超過 7 小時
    assistantWorks(s, 'a1', 'mae', ...dates('2027-01-04', 4));
    assistantWorks(s, 'a1', 'ae', '2027-01-08');
    assistantWorks(s, 'a1', 'mae', ...dates('2027-01-11', 4));
    const found = ofRule(evaluateMonth(s, YM), 'WH-02', 'a1');
    expect(found).toHaveLength(1);
    expect(found[0].date).toBe('2027-01-14');
    expect(found[0].message).toContain('2 週週期的正常工時超過 80 小時');
    expect(found[0].message).toContain('多出的 7 小時算加班');
  });

  it('4 週變形：四週合計 160 小時剛好不算，多一診才算', () => {
    const s = freshState();
    s.config.hourSystem = 'w4';
    for (const monday of ['2027-01-04', '2027-01-11', '2027-01-18', '2027-01-25']) {
      assistantWorks(s, 'a1', 'mae', ...dates(monday, 4));
    }
    expect(ofRule(evaluateMonth(s, YM), 'WH-02')).toHaveLength(0);
    assistantWorks(s, 'a1', 'a', '2027-01-29');
    const found = ofRule(evaluateMonth(s, YM), 'WH-02');
    expect(found).toHaveLength(1);
    expect(found[0].date).toBe('2027-01-29');
    expect(found[0].message).toContain('多出的 3.5 小時算加班');
  });

  it('一般工時：一週 5 天各 8 小時以內不會觸發', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'ae', ...dates(MON, 5));
    const alerts = evaluateMonth(s, YM).filter((a) => a.staffId === 'a1');
    expect(alerts).toHaveLength(0);
  });
});

describe('OT-01 單日工時上限', () => {
  it('一天 13 小時 → 違法；10 小時不違法（只是加班）', () => {
    const s = freshState();
    longSessions(s);
    assistantWorks(s, 'a1', 'mae', MON);
    const found = ofRule(evaluateMonth(s, YM), 'OT-01');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ staffId: 'a1', severity: 'critical', date: MON });
    expect(found[0].message).toContain('排了 13 小時，超過單日上限 12 小時');

    const normal = freshState();
    assistantWorks(normal, 'a1', 'mae', MON);
    expect(ofRule(evaluateMonth(normal, YM), 'OT-01')).toHaveLength(0);
  });

  it('可以調得更嚴，不能放寬，也不能關閉', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'mae', MON);
    s.rules['OT-01'].value = 9;
    expect(ofRule(evaluateMonth(s, YM), 'OT-01')).toHaveLength(1);

    const loose = freshState();
    longSessions(loose);
    assistantWorks(loose, 'a1', 'mae', MON);
    loose.rules['OT-01'] = { enabled: false, value: 20 };
    expect(ofRule(evaluateMonth(loose, YM), 'OT-01')).toHaveLength(1);
  });
});

describe('RS-01 換班休息間隔', () => {
  it('晚診 22:30 下班、隔天早診 08:30 上班，只休 10 小時 → 違法', () => {
    const s = freshState();
    s.config.sessions.e.end = '22:30';
    s.config.sessions.m.start = '08:30';
    assistantWorks(s, 'a1', 'e', MON);
    assistantWorks(s, 'a1', 'm', '2027-01-12');
    const found = ofRule(evaluateMonth(s, YM), 'RS-01');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ staffId: 'a1', severity: 'critical', date: '2027-01-12', sessionId: 'm' });
    expect(found[0].message).toContain('22:30 下班');
    expect(found[0].message).toContain('中間只休 10 小時');
  });

  it('剛好 11 小時合法；預設時段是 12 小時', () => {
    const s = freshState();
    s.config.sessions.m.start = '08:30';
    assistantWorks(s, 'a1', 'e', MON);
    assistantWorks(s, 'a1', 'm', '2027-01-12');
    expect(ofRule(evaluateMonth(s, YM), 'RS-01')).toHaveLength(0);

    const d = freshState();
    assistantWorks(d, 'a1', 'ae', MON);
    assistantWorks(d, 'a1', 'ma', '2027-01-12');
    expect(ofRule(evaluateMonth(d, YM), 'RS-01')).toHaveLength(0);
  });

  it('兩天班次完全相同（沒有換班）→ 只提醒，不列違法', () => {
    const s = freshState();
    s.config.sessions.e.end = '22:30';
    s.config.sessions.m.start = '08:30';
    assistantWorks(s, 'a1', 'me', MON, '2027-01-12');
    const found = ofRule(evaluateMonth(s, YM), 'RS-01');
    expect(found).toHaveLength(1);
    expect(found[0].severity).toBe('notice');
    expect(found[0].message).toContain('班次沒有更換');
  });

  it('可以設得更長：設 13 小時，預設的 12 小時間隔就不夠', () => {
    const s = freshState();
    s.rules['RS-01'].value = 13;
    assistantWorks(s, 'a1', 'e', MON);
    assistantWorks(s, 'a1', 'm', '2027-01-12');
    expect(ofRule(evaluateMonth(s, YM), 'RS-01')).toHaveLength(1);
    s.rules['RS-01'].value = 8;
    expect(ofRule(evaluateMonth(s, YM), 'RS-01')).toHaveLength(0);
    s.config.sessions.e.end = '22:45';
    expect(ofRule(evaluateMonth(s, YM), 'RS-01')).toHaveLength(1);
  });
});

describe('RS-04 連續工作 4 小時要休息 30 分鐘', () => {
  it('午診 17:30 結束、晚診 18:00 開始，剛好隔 30 分鐘 → 不算連續', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'ae', ...dates(MON, 5));
    expect(ofRule(evaluateMonth(s, YM), 'RS-04')).toHaveLength(0);
  });

  it('兩診只隔 15 分鐘 → 視為連續 7.5 小時，違法', () => {
    const s = freshState();
    s.config.sessions.e.start = '17:45';
    assistantWorks(s, 'a1', 'ae', MON);
    assistantWorks(s, 'a2', 'me', MON);
    const found = ofRule(evaluateMonth(s, YM), 'RS-04');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ staffId: 'a1', severity: 'critical', date: MON });
    expect(found[0].message).toContain('連續工作 7.5 小時');
  });

  it('單獨一診就超過 4 小時 → 整間診所只出一則提醒，不是每個人各一則違法', () => {
    const s = freshState();
    s.config.sessions.a = { ...s.config.sessions.a, start: '13:00', end: '17:30' };
    work(s, MON, 'a', { assistants: ['a1', 'a2', 'a3'] });
    work(s, '2027-01-12', 'a', { assistants: ['a1'] });
    const found = ofRule(evaluateMonth(s, YM), 'RS-04');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ staffId: null, severity: 'notice', sessionId: 'a', date: MON });
    expect(found[0].message).toContain('4.5 小時');
  });
});

describe('DO-01 例假、DO-01B 休息日出勤', () => {
  it('一週 7 天都上班 → 沒有例假，違法', () => {
    const s = freshState();
    s.config.dayOverrides['2027-01-17'] = ['m'];
    assistantWorks(s, 'a1', 'm', ...dates(MON, 7));
    const alerts = evaluateMonth(s, YM);
    const found = ofRule(alerts, 'DO-01', 'a1');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'critical', date: '2027-01-17' });
    expect(found[0].message).toContain('1/11–1/17 這一週沒有任何一天休息');
    // 同一週不再重複出休息日出勤
    expect(ofRule(alerts, 'DO-01B', 'a1')).toHaveLength(0);
  });

  it('一週上 6 天、只休 1 天 → 第 6 天是休息日出勤（要加班費，不違法）', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'ma', ...dates(MON, 6));
    const alerts = evaluateMonth(s, YM);
    expect(ofRule(alerts, 'DO-01', 'a1')).toHaveLength(0);
    const found = ofRule(alerts, 'DO-01B', 'a1');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'cost', date: '2027-01-16' });
    expect(found[0].message).toContain('1/11–1/17 這週只休 1 天，1/16（六）算休息日出勤（6.5 小時）');
  });

  it('一週上 5 天、休 2 天 → 沒事', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'ma', ...dates(MON, 5));
    const alerts = evaluateMonth(s, YM);
    expect(ofRule(alerts, 'DO-01')).toHaveLength(0);
    expect(ofRule(alerts, 'DO-01B')).toHaveLength(0);
  });

  it('國定假日沒上班不算休息日：元旦那週上 5 天 → 休息日出勤', () => {
    const s = freshState();
    // 2026-12-28（一）到 12-31（四）上班，1/1（五）國定假日休診，1/2（六）上班，1/3（日）休診
    assistantWorks(s, 'a1', 'ma', ...dates('2026-12-28', 4), '2027-01-02');
    assistantWorks(s, 'a2', 'ma', ...dates('2026-12-28', 4));
    markScheduled(s, '2027-01-02');
    const found = ofRule(evaluateMonth(s, YM), 'DO-01B');
    expect(found.map((a) => a.staffId)).toEqual(['a1']);
    expect(found[0].date).toBe('2027-01-02');
    expect(found[0].suggestion).toContain('另外排 1 天補假就好');
  });

  it('特休不算休息日，排休才算', () => {
    const s = freshState();
    setLeave(s, 'a1', { '2027-01-15': 'annual' });
    setLeave(s, 'a2', { '2027-01-15': 'off' });
    for (const id of ['a1', 'a2']) {
      assistantWorks(s, id, 'ma', ...dates(MON, 4), '2027-01-16');
    }
    markScheduled(s, '2027-01-15');
    const found = ofRule(evaluateMonth(s, YM), 'DO-01B');
    expect(found.map((a) => a.staffId)).toEqual(['a1']);
  });

  it('國定假日落在固定休診的週日：那天仍是例假，不會誤判成沒有休息', () => {
    const s = freshState();
    // 2027-02-28（日）和平紀念日、2027-10-10（日）國慶日
    assistantWorks(s, 'a1', 'ma', ...dates('2027-02-22', 5));
    assistantWorks(s, 'a1', 'ma', ...dates('2027-10-04', 5));
    for (const ym of ['2027-02', '2027-10']) {
      const alerts = evaluateMonth(s, ym).filter((a) => a.staffId === 'a1');
      expect(alerts).toHaveLength(0);
    }
    // 再多上週六：只剩週日 1 天休 → 休息日出勤，但不是「沒有例假」
    assistantWorks(s, 'a1', 'ma', '2027-02-27');
    const feb = evaluateMonth(s, '2027-02');
    expect(ofRule(feb, 'DO-01', 'a1')).toHaveLength(0);
    expect(ofRule(feb, 'DO-01B', 'a1')).toHaveLength(1);
  });

  it('全年無休的診所：整週只有國定假日沒上班 → 不判定「沒有例假」，但兩天算休息日出勤', () => {
    const s = freshState();
    s.config.openSessions[0] = ['m'];
    // 12/28（一）到 1/3（日），1/1（五）國定假日休診
    assistantWorks(s, 'a1', 'm', ...dates('2026-12-28', 4), '2027-01-02', '2027-01-03');
    const alerts = evaluateMonth(s, YM);
    expect(ofRule(alerts, 'DO-01', 'a1')).toHaveLength(0);
    const found = ofRule(alerts, 'DO-01B', 'a1');
    expect(found).toHaveLength(1);
    expect(found[0].message).toContain('等 2 天');
    expect(found[0].message).toContain('只有國定假日沒上班');
    expect(found[0].suggestion).toContain('違法');
  });

  it('全年無休的診所：特休不能抵例假', () => {
    const s = freshState();
    s.config.openSessions[0] = ['m'];
    setLeave(s, 'a1', { '2027-01-14': 'annual' });
    assistantWorks(s, 'a1', 'm', '2027-01-11', '2027-01-12', '2027-01-13', '2027-01-15', '2027-01-16', '2027-01-17');
    markScheduled(s, '2027-01-14');
    const found = ofRule(evaluateMonth(s, YM), 'DO-01', 'a1');
    expect(found).toHaveLength(1);
    expect(found[0].message).toContain('特休不能抵例假');
  });

  it('4 週變形：每 2 週至少 2 天例假，可以集中在同一週', () => {
    const s = freshState();
    s.config.hourSystem = 'w4';
    s.config.openSessions[0] = ['m'];
    // 週期 1/4 起。前兩週只有 1/17 休 → 少例假
    assistantWorks(s, 'a1', 'm', ...dates('2027-01-04', 13));
    // a2 前兩週休 1/16、1/17 → 合法
    assistantWorks(s, 'a2', 'm', ...dates('2027-01-04', 12));
    markScheduled(s, '2027-01-16', '2027-01-17');
    const alerts = evaluateMonth(s, YM);
    const found = ofRule(alerts, 'DO-01');
    expect(found.map((a) => a.staffId)).toEqual(['a1']);
    expect(found[0].message).toContain('1/4–1/17 這兩週休不到 2 天');
  });
});

describe('DO-03 連續工作日上限', () => {
  it('實際連續上班 7 天（跨週，每週都有休）→ 違法，且同一段不再出診所的連續天數提醒', () => {
    const s = freshState();
    s.config.dayOverrides['2027-01-17'] = ['m'];
    assistantWorks(s, 'a1', 'm', ...dates('2027-01-14', 7));
    const alerts = evaluateMonth(s, YM).filter((a) => a.staffId === 'a1');
    expect(alerts.map((a) => a.ruleId)).toEqual(['DO-03']);
    expect(alerts[0]).toMatchObject({ severity: 'critical', date: '2027-01-20' });
    expect(alerts[0].message).toContain('1/20（三）連續上班第 7 天');
  });

  it('連續 6 天不違法，只觸發診所自訂的 5 天提醒', () => {
    const s = freshState();
    s.config.dayOverrides['2027-01-17'] = ['m'];
    assistantWorks(s, 'a1', 'm', ...dates('2027-01-14', 6));
    const alerts = evaluateMonth(s, YM).filter((a) => a.staffId === 'a1');
    expect(alerts.map((a) => a.ruleId)).toEqual(['C-STREAK']);
  });

  it('中間夾特休：特休也是約定工作日，連 7 個工作日 → 違法（細則 §22-3 立法說明）', () => {
    const s = freshState();
    s.config.openSessions[0] = ['m'];
    setLeave(s, 'a1', { '2027-01-17': 'annual' });
    setLeave(s, 'a2', { '2027-01-17': 'off' });
    for (const id of ['a1', 'a2']) {
      assistantWorks(s, id, 'm', ...dates('2027-01-14', 3), ...dates('2027-01-18', 3));
    }
    markScheduled(s, '2027-01-17');
    const alerts = evaluateMonth(s, YM);
    const found = ofRule(alerts, 'DO-03');
    expect(found.map((a) => a.staffId)).toEqual(['a1']);
    expect(found[0].severity).toBe('critical');
    expect(found[0].message).toContain('特休也算工作日');
    expect(found[0].message).toContain('連續 7 個工作日');
    expect(ofRule(alerts, 'C-STREAK')).toHaveLength(0);
  });

  it('中間夾國定假日（平常有開診的星期）也不中斷', () => {
    const s = freshState();
    s.config.openSessions[0] = ['m'];
    // 12/29（二）到 12/31（四）、1/1（五）國定假日休診、1/2（六）到 1/4（一）
    assistantWorks(s, 'a1', 'm', ...dates('2026-12-29', 3), ...dates('2027-01-02', 3));
    const found = ofRule(evaluateMonth(s, YM), 'DO-03', 'a1');
    expect(found).toHaveLength(1);
    expect(found[0].severity).toBe('notice');
    expect(found[0].date).toBe('2027-01-04');
    expect(found[0].message).not.toContain('特休');
    expect(found[0].suggestion).toContain('本來就是本人的例假或休息日');
  });

  it('第 7 天剛好是特休：警示標在隔天有上班的那一天，不是標在特休日', () => {
    const s = freshState();
    s.config.openSessions[0] = ['m'];
    setLeave(s, 'a1', { '2027-01-17': 'annual' });
    markScheduled(s, '2027-01-17');
    assistantWorks(s, 'a1', 'm', ...dates('2027-01-11', 6), '2027-01-18');
    expect(ofRule(evaluateMonth(s, YM), 'DO-03', 'a1').map((a) => [a.severity, a.date])).toEqual([['critical', '2027-01-18']]);
  });

  it('特休和國定假日都夾到：不靠國定假日就超過 6 天才算違法', () => {
    const run = (annual: string, worked: string[]) => {
      const s = freshState();
      s.config.openSessions[0] = ['m'];
      setLeave(s, 'a1', { [annual]: 'annual' });
      markScheduled(s, annual);
      assistantWorks(s, 'a1', 'm', ...worked);
      return ofRule(evaluateMonth(s, YM), 'DO-03', 'a1').map((a) => a.severity);
    };
    // 1/1（五）國定假日。1/2 到 1/8 夾 1/5 特休＝自己就連 7 天
    expect(run('2027-01-05', ['2026-12-31', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-06', '2027-01-07', '2027-01-08'])).toEqual(['critical']);
    // 12/30 到 1/5，要把 1/1 也算進去才滿 7 天
    expect(run('2027-01-03', ['2026-12-30', '2026-12-31', '2027-01-02', '2027-01-04', '2027-01-05'])).toEqual(['notice']);
  });

  it('國定假日落在固定休診的週日：那天是真的休息，連續天數中斷', () => {
    const s = freshState();
    // 2/22（一）到 2/27（六）、2/28（日）和平紀念日休診、3/1（一）到 3/2（二）
    assistantWorks(s, 'a1', 'm', ...dates('2027-02-22', 6), '2027-03-01', '2027-03-02');
    for (const ym of ['2027-02', '2027-03']) {
      expect(ofRule(evaluateMonth(s, ym), 'DO-03')).toHaveLength(0);
    }
  });

  it('4 週變形不適用連續 6 日上限 → 只提醒', () => {
    const s = freshState();
    s.config.hourSystem = 'w4';
    s.config.dayOverrides['2027-01-17'] = ['m'];
    assistantWorks(s, 'a1', 'm', ...dates('2027-01-14', 7));
    const found = ofRule(evaluateMonth(s, YM), 'DO-03', 'a1');
    expect(found).toHaveLength(1);
    expect(found[0].severity).toBe('notice');
    expect(found[0].message).toContain('4 週變形工時沒有連續 6 天的明文上限');
    expect(evaluateMonth(s, YM).filter((a) => a.severity === 'critical')).toHaveLength(0);
  });

  it('可以設得更嚴：設 4 天，連上 5 天就算', () => {
    const s = freshState();
    s.rules['DO-03'].value = 4;
    assistantWorks(s, 'a1', 'm', ...dates(MON, 5));
    const alerts = evaluateMonth(s, YM).filter((a) => a.staffId === 'a1');
    expect(alerts.map((a) => a.ruleId)).toEqual(['DO-03']);
    expect(alerts[0].severity).toBe('critical');
    // 調高無效：法定上限就是 6 天
    s.rules['DO-03'].value = 10;
    s.config.dayOverrides['2027-01-17'] = ['m'];
    assistantWorks(s, 'a1', 'm', ...dates(MON, 7));
    expect(ofRule(evaluateMonth(s, YM), 'DO-03', 'a1')).toHaveLength(1);
  });
});

describe('HD-01 國定假日出勤', () => {
  it('國定假日開診，適用勞基法的人上班 → 要加倍工資；醫師不算', () => {
    const s = freshState();
    s.config.dayOverrides['2027-01-01'] = ['m', 'a'];
    work(s, '2027-01-01', 'ma', { doctors: ['d1'], assistants: ['a1'], receptionists: ['r1'] });
    const found = ofRule(evaluateMonth(s, YM), 'HD-01');
    expect(found.map((a) => a.staffId).sort()).toEqual(['a1', 'r1']);
    expect(found[0]).toMatchObject({ severity: 'cost', date: '2027-01-01' });
    expect(found[0].message).toContain('開國紀念日上班');
    expect(found[0].suggestion).toContain('工資加倍');
  });

  it('政府補假日、投票日上班不算國定假日出勤', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'ma', '2026-02-20');
    assistantWorks(s, 'a1', 'ma', '2026-11-28');
    expect(ofRule(evaluateMonth(s, '2026-02'), 'HD-01')).toHaveLength(0);
    expect(ofRule(evaluateMonth(s, '2026-11'), 'HD-01')).toHaveLength(0);
  });
});

describe('NF-02 妊娠或哺乳期間夜間工作', () => {
  it('晚診排到 22:30 → 妊娠或哺乳期間的同仁不得排；其他人可以', () => {
    const s = freshState();
    s.config.sessions.e.end = '22:30';
    staffOf(s, 'a1').nightRestricted = true;
    work(s, MON, 'e', { assistants: ['a1', 'a2'] });
    const found = ofRule(evaluateMonth(s, YM), 'NF-02');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ staffId: 'a1', severity: 'critical', date: MON, sessionId: 'e' });
  });

  it('剛好 22:00 結束、或預設的 21:30 → 可以排', () => {
    const s = freshState();
    staffOf(s, 'a1').nightRestricted = true;
    assistantWorks(s, 'a1', 'e', MON);
    expect(ofRule(evaluateMonth(s, YM), 'NF-02')).toHaveLength(0);
    s.config.sessions.e.end = '22:00';
    expect(ofRule(evaluateMonth(s, YM), 'NF-02')).toHaveLength(0);
    s.config.sessions.m.start = '05:30';
    assistantWorks(s, 'a1', 'm', '2027-01-13');
    expect(ofRule(evaluateMonth(s, YM), 'NF-02').map((a) => a.date)).toEqual(['2027-01-13']);
  });
});

describe('PT-01 部分工時不適用變形工時', () => {
  it('診所採 2 週變形：部分工時人員改用一般工時檢查，多出提醒時才補一則說明', () => {
    const s = freshState();
    s.config.hourSystem = 'w2';
    staffOf(s, 'a1').partTime = true;
    work(s, MON, 'mae', { assistants: ['a1', 'a2'] });
    const alerts = evaluateMonth(s, YM);
    // 全職的 a2：10 小時在 2 週變形下是正常工時
    expect(ofRule(alerts, 'WH-01', 'a2')).toHaveLength(0);
    expect(ofRule(alerts, 'PT-01', 'a2')).toHaveLength(0);
    // 部分工時的 a1：照一般工時，超過 8 小時算加班
    expect(ofRule(alerts, 'WH-01', 'a1')).toHaveLength(1);
    const found = ofRule(alerts, 'PT-01', 'a1');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'notice', date: MON });
    expect(found[0].message).toContain('不能適用2 週變形工時');
  });

  it('部分工時人員的班本來就符合一般工時 → 不出現', () => {
    const s = freshState();
    s.config.hourSystem = 'w2';
    staffOf(s, 'a1').partTime = true;
    assistantWorks(s, 'a1', 'ae', ...dates(MON, 3));
    expect(ofRule(evaluateMonth(s, YM), 'PT-01')).toHaveLength(0);
  });

  it('部分工時人員每 7 天仍要休 2 天，不能用 2 週合計 4 天來排', () => {
    const s = freshState();
    s.config.hourSystem = 'w2';
    staffOf(s, 'a1').partTime = true;
    // 兩個人都是第一週上 6 天、第二週上 4 天：全職者 2 週合計休 4 天合法
    for (const id of ['a1', 'a2']) {
      assistantWorks(s, id, 'm', ...dates('2027-01-04', 6), ...dates('2027-01-11', 4));
    }
    markScheduled(s, '2027-01-15', '2027-01-16');
    const alerts = evaluateMonth(s, YM);
    expect(ofRule(alerts, 'DO-01B').map((a) => a.staffId)).toEqual(['a1']);
    expect(ofRule(alerts, 'PT-01').map((a) => a.staffId)).toEqual(['a1']);
  });

  it('一般工時的診所、或關閉這條說明 → 不出現，但檢查方式不變', () => {
    const s = freshState();
    staffOf(s, 'a1').partTime = true;
    assistantWorks(s, 'a1', 'mae', MON);
    expect(ofRule(evaluateMonth(s, YM), 'PT-01')).toHaveLength(0);
    s.config.hourSystem = 'w2';
    s.rules['PT-01'].enabled = false;
    const alerts = evaluateMonth(s, YM);
    expect(ofRule(alerts, 'PT-01')).toHaveLength(0);
    expect(ofRule(alerts, 'WH-01', 'a1')).toHaveLength(1);
  });
});

describe('C-OFFMIN 少於應休天數', () => {
  const weekdays = (ym: string, last: number) => Array.from({ length: last }, (_, i) => `${ym}-${String(i + 1).padStart(2, '0')}`)
    .filter((d) => ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()));

  it('國定假日落在週六日、補假沒排：提醒差幾天，並說明差的是補假', () => {
    const s = freshState();
    // 2027-10：國慶日 10/10（日）、光復節 10/25（一）。平日全上、只休 10/25
    assistantWorks(s, 'a1', 'm', ...weekdays('2027-10', 31).filter((d) => d !== '2027-10-25'));
    const found = ofRule(evaluateMonth(s, '2027-10'), 'C-OFFMIN');
    expect(found.map((a) => a.staffId)).toEqual(['a1']);
    expect(found[0].message).toContain('休 11 天，少於應休 12 天');
    expect(found[0].suggestion).toContain('10/10');
    expect(found[0].suggestion).toContain('補假');
  });
  it('休到應休天數、還沒排班、醫師、關掉規則：都不提醒', () => {
    const s = freshState();
    const days = weekdays('2027-10', 31).filter((d) => d !== '2027-10-25' && d !== '2027-10-29');
    assistantWorks(s, 'a1', 'm', ...days);
    work(s, '2027-10-29', 'm', { doctors: ['d1'] });
    for (const d of weekdays('2027-10', 31)) work(s, d, 'm', { doctors: ['d1'] });
    expect(ofRule(evaluateMonth(s, '2027-10'), 'C-OFFMIN')).toEqual([]);
    assistantWorks(s, 'a1', 'm', '2027-10-29');
    expect(ofRule(evaluateMonth(s, '2027-10'), 'C-OFFMIN')).toHaveLength(1);
    s.rules['C-OFFMIN'].enabled = false;
    expect(ofRule(evaluateMonth(s, '2027-10'), 'C-OFFMIN')).toEqual([]);
  });
});
