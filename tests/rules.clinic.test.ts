/** 診所自訂規則：每條至少一個會觸發、一個不會觸發的案例 */
import { describe, expect, it } from 'vitest';
import { evaluateMonth } from '../src/domain/rules';
import { assistantWorks, dates, freshState, markScheduled, ofRule, setLeave, work } from './helpers';

const YM = '2027-01';
/** 2027-01-11 是週一 */
const MON = '2027-01-11';

describe('C-ASSIST 跟診助理人數', () => {
  it('2 位醫師只排 1 位助理 → 缺 1 位，列為人力不足', () => {
    const s = freshState();
    work(s, MON, 'm', { doctors: ['d1', 'd2'], assistants: ['a1'], receptionists: ['r1'] });
    const found = ofRule(evaluateMonth(s, YM), 'C-ASSIST');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'critical', source: 'clinic', date: MON, sessionId: 'm', staffId: null });
    expect(found[0].message).toContain('1/11（一）早診缺 1 位跟診助理');
    expect(found[0].suggestion).toContain('可以加排');
    expect(found[0].suggestion).not.toContain('助理 A');
  });

  it('人數剛好、或由流動補上 → 不缺', () => {
    const s = freshState();
    work(s, MON, 'm', { doctors: ['d1', 'd2'], assistants: ['a1', 'a2'], receptionists: ['r1'] });
    work(s, MON, 'a', { doctors: ['d1', 'd2'], assistants: ['a1'], receptionists: ['r1'], floaters: ['f1'] });
    expect(ofRule(evaluateMonth(s, YM), 'C-ASSIST')).toHaveLength(0);
  });

  it('還沒排的日子、休診的診不算缺額', () => {
    const s = freshState();
    // 1/12 沒有 key；1/17 是週日休診，就算班表裡有醫師也不檢查
    work(s, '2027-01-17', 'm', { doctors: ['d1', 'd2'] });
    expect(evaluateMonth(s, YM)).toHaveLength(0);
  });

  it('門檻改成每位醫師 2 位助理', () => {
    const s = freshState();
    s.rules['C-ASSIST'].value = 2;
    work(s, MON, 'm', { doctors: ['d1'], assistants: ['a1'], receptionists: ['r1'] });
    expect(ofRule(evaluateMonth(s, YM), 'C-ASSIST')[0].message).toContain('缺 1 位');
  });

  it('建議加排的人不包含當天排休的人', () => {
    const s = freshState();
    setLeave(s, 'a2', { [MON]: 'off' });
    work(s, MON, 'm', { doctors: ['d1', 'd2'], assistants: ['a1'], receptionists: ['r1'] });
    const [alert] = ofRule(evaluateMonth(s, YM), 'C-ASSIST');
    expect(alert.suggestion).not.toContain('助理 B');
    expect(alert.suggestion).toContain('助理 C');
  });
});

describe('C-RECEPTION 櫃檯人數', () => {
  it('超過 2 位醫師要 2 位櫃檯', () => {
    const s = freshState();
    work(s, MON, 'e', { doctors: ['d1', 'd3', 'd5'], assistants: ['a1', 'a2', 'a3'], receptionists: ['r1'] });
    const found = ofRule(evaluateMonth(s, YM), 'C-RECEPTION');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'critical', date: MON, sessionId: 'e' });
    expect(found[0].message).toContain('缺 1 位櫃檯');
  });

  it('2 位醫師 1 位櫃檯就夠；有醫師卻沒有櫃檯 → 缺', () => {
    const s = freshState();
    work(s, MON, 'm', { doctors: ['d1', 'd2'], assistants: ['a1', 'a2'], receptionists: ['r1'] });
    work(s, MON, 'a', { doctors: ['d1'], assistants: ['a1'] });
    const found = ofRule(evaluateMonth(s, YM), 'C-RECEPTION');
    expect(found.map((a) => a.sessionId)).toEqual(['a']);
  });

  it('沒有醫師看診就不需要櫃檯', () => {
    const s = freshState();
    markScheduled(s, MON);
    expect(evaluateMonth(s, YM)).toHaveLength(0);
  });

  it('流動先補助理的缺，有剩才補櫃檯', () => {
    const s = freshState();
    work(s, MON, 'm', { doctors: ['d1', 'd2'], assistants: ['a1'], floaters: ['f1'] });
    const alerts = evaluateMonth(s, YM);
    expect(ofRule(alerts, 'C-ASSIST')).toHaveLength(0);
    expect(ofRule(alerts, 'C-RECEPTION')).toHaveLength(1);
  });

  it('門檻改成 3：3 位醫師也只要 1 位櫃檯', () => {
    const s = freshState();
    s.rules['C-RECEPTION'].value = 3;
    work(s, MON, 'e', { doctors: ['d1', 'd3', 'd5'], assistants: ['a1', 'a2', 'a3'], receptionists: ['r1'] });
    expect(ofRule(evaluateMonth(s, YM), 'C-RECEPTION')).toHaveLength(0);
  });
});

describe('C-DAILY 每天最多幾診', () => {
  it('助理一天 3 診 → 提醒；2 診不提醒', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'mae', MON);
    assistantWorks(s, 'a2', 'ae', MON);
    const found = ofRule(evaluateMonth(s, YM), 'C-DAILY');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ staffId: 'a1', severity: 'notice', date: MON });
    expect(found[0].message).toBe('助理 A 1/11（一）排了 3 診，超過每天 2 診');
  });

  it('醫師不套用', () => {
    const s = freshState();
    work(s, MON, 'mae', { doctors: ['d1'], assistants: ['a1', 'a2'], receptionists: ['r1'] });
    work(s, MON, 'm', {});
    expect(ofRule(evaluateMonth(s, YM), 'C-DAILY', 'd1')).toHaveLength(0);
  });

  it('同一人同一週只出一則；不同週各一則', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'mae', '2027-01-11', '2027-01-12', '2027-01-13', '2027-01-18');
    const found = ofRule(evaluateMonth(s, YM), 'C-DAILY', 'a1');
    expect(found.map((a) => a.date)).toEqual(['2027-01-11', '2027-01-18']);
    expect(found[0].message).toContain('這週共 3 天');
  });

  it('規則關閉或門檻放寬就不提醒', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'mae', MON);
    s.rules['C-DAILY'].enabled = false;
    expect(ofRule(evaluateMonth(s, YM), 'C-DAILY')).toHaveLength(0);
    s.rules['C-DAILY'] = { enabled: true, value: 3 };
    expect(ofRule(evaluateMonth(s, YM), 'C-DAILY')).toHaveLength(0);
  });
});

describe('C-STREAK 最多連續上班幾天', () => {
  it('連續 6 天 → 第 6 天提醒；5 天不提醒', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'm', ...dates(MON, 6));
    assistantWorks(s, 'a2', 'm', ...dates(MON, 5));
    const found = ofRule(evaluateMonth(s, YM), 'C-STREAK');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ staffId: 'a1', severity: 'notice', date: '2027-01-16' });
    expect(found[0].message).toContain('助理 A 1/16（六）連續上班第 6 天');
    expect(found[0].suggestion).toContain('1/11–1/16');
  });

  it('只看實際出勤：中間排休一天就中斷', () => {
    const s = freshState();
    s.config.dayOverrides['2027-01-17'] = ['m'];
    assistantWorks(s, 'a1', 'm', '2027-01-13', '2027-01-14', '2027-01-15', '2027-01-17', '2027-01-18', '2027-01-19');
    markScheduled(s, '2027-01-16');
    expect(ofRule(evaluateMonth(s, YM), 'C-STREAK')).toHaveLength(0);
  });

  it('醫師不套用', () => {
    const s = freshState();
    for (const d of dates(MON, 6)) work(s, d, 'm', { doctors: ['d1'], assistants: ['a1'], receptionists: ['r1'] });
    const alerts = evaluateMonth(s, YM);
    expect(ofRule(alerts, 'C-STREAK', 'd1')).toHaveLength(0);
    expect(ofRule(alerts, 'C-STREAK', 'a1')).toHaveLength(1);
  });

  it('跨月的連續天數會接上上個月的班表', () => {
    const s = freshState();
    // 2026-12-28（一）到 2027-01-02（六），1/1 開診
    s.config.dayOverrides['2027-01-01'] = ['m'];
    assistantWorks(s, 'a1', 'm', ...dates('2026-12-28', 6));
    const jan = ofRule(evaluateMonth(s, '2027-01'), 'C-STREAK', 'a1');
    expect(jan).toHaveLength(1);
    expect(jan[0].date).toBe('2027-01-02');
    expect(ofRule(evaluateMonth(s, '2026-12'), 'C-STREAK', 'a1')).toHaveLength(0);
  });
});

describe('C-LEAVE 排到已排休的人', () => {
  it('排休或特休的人被排班 → 警示，醫師也檢查', () => {
    const s = freshState();
    setLeave(s, 'a1', { '2027-01-12': 'off' });
    setLeave(s, 'd1', { '2027-01-13': 'annual' });
    setLeave(s, 'a2', { '2027-01-12': 'off' });
    work(s, '2027-01-12', 'ma', { assistants: ['a1'] });
    work(s, '2027-01-13', 'm', { doctors: ['d1'], assistants: ['a3'], receptionists: ['r1'] });
    const found = ofRule(evaluateMonth(s, YM), 'C-LEAVE');
    expect(found.map((a) => a.staffId).sort()).toEqual(['a1', 'd1']);
    expect(found.every((a) => a.severity === 'critical')).toBe(true);
    expect(found.find((a) => a.staffId === 'a1')?.message).toBe('助理 A 1/12（二）已排休，卻排了早診、午診');
    expect(found.find((a) => a.staffId === 'd1')?.message).toContain('已請特休');
  });

  it('排休但沒被排班 → 不警示', () => {
    const s = freshState();
    setLeave(s, 'a1', { '2027-01-12': 'off' });
    work(s, '2027-01-12', 'm', { assistants: ['a2'] });
    expect(ofRule(evaluateMonth(s, YM), 'C-LEAVE')).toHaveLength(0);
  });
});

describe('C-OFFCAP 同一天同職務最多幾人排休', () => {
  it('3 位助理同一天排休 → 提醒；2 位不提醒', () => {
    const s = freshState();
    for (const id of ['a1', 'a2', 'a3']) setLeave(s, id, { '2027-01-12': 'off' });
    for (const id of ['a1', 'a2']) setLeave(s, id, { '2027-01-13': 'annual' });
    const found = ofRule(evaluateMonth(s, YM), 'C-OFFCAP');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ date: '2027-01-12', staffId: null, severity: 'notice' });
    expect(found[0].message).toContain('3 位跟診助理排休（助理 A、助理 B、助理 C）');
  });

  it('不同職務分開算；休診日不算', () => {
    const s = freshState();
    for (const id of ['a1', 'a2', 'r1']) setLeave(s, id, { '2027-01-12': 'off' });
    for (const id of ['a1', 'a2', 'a3']) setLeave(s, id, { '2027-01-17': 'off' });
    expect(ofRule(evaluateMonth(s, YM), 'C-OFFCAP')).toHaveLength(0);
  });

  it('門檻調成 1', () => {
    const s = freshState();
    s.rules['C-OFFCAP'].value = 1;
    for (const id of ['r1', 'r2']) setLeave(s, id, { '2027-01-12': 'off' });
    expect(ofRule(evaluateMonth(s, YM), 'C-OFFCAP')).toHaveLength(1);
  });
});

describe('警示的共通行為', () => {
  it('依嚴重度、日期排序；id 不重複且重算後不變', () => {
    const s = freshState();
    work(s, '2027-01-20', 'm', { doctors: ['d1', 'd2'], assistants: ['a1'], receptionists: ['r1'] });
    assistantWorks(s, 'a2', 'mae', '2027-01-12');
    assistantWorks(s, 'a3', 'm', ...dates(MON, 6));
    setLeave(s, 'a4', { '2027-01-14': 'off' });
    assistantWorks(s, 'a4', 'm', '2027-01-14');
    const first = evaluateMonth(s, YM);
    const rank = { critical: 0, cost: 1, notice: 2 } as const;
    for (let i = 1; i < first.length; i++) {
      const prev = first[i - 1];
      const cur = first[i];
      expect(rank[prev.severity]).toBeLessThanOrEqual(rank[cur.severity]);
      if (prev.severity === cur.severity) expect(prev.date <= cur.date).toBe(true);
    }
    expect(new Set(first.map((a) => a.severity))).toEqual(new Set(['critical', 'cost', 'notice']));
    expect(new Set(first.map((a) => a.id)).size).toBe(first.length);
    expect(evaluateMonth(s, YM)).toEqual(first);

    // 別的日子多排一個班，原本的警示 id 都還在
    assistantWorks(s, 'a5', 'mae', '2027-01-26');
    const second = new Set(evaluateMonth(s, YM).map((a) => a.id));
    for (const a of first) expect(second.has(a.id)).toBe(true);
  });

  it('只回傳發生日落在該月的警示', () => {
    const s = freshState();
    assistantWorks(s, 'a1', 'mae', '2027-01-29', '2027-02-01');
    expect(ofRule(evaluateMonth(s, '2027-01'), 'C-DAILY').map((a) => a.date)).toEqual(['2027-01-29']);
    expect(ofRule(evaluateMonth(s, '2027-02'), 'C-DAILY').map((a) => a.date)).toEqual(['2027-02-01']);
    expect(evaluateMonth(s, '2027-03')).toHaveLength(0);
  });

  it('不適用勞基法的人：診所規則照算，法定規則不算', () => {
    const s = freshState();
    s.staff.find((x) => x.id === 'a1')!.underLaborLaw = false;
    assistantWorks(s, 'a1', 'mae', ...dates(MON, 6));
    const alerts = evaluateMonth(s, YM).filter((a) => a.staffId === 'a1');
    expect(alerts.map((a) => a.ruleId).sort()).toEqual(['C-DAILY', 'C-STREAK']);
    expect(alerts.every((a) => a.source === 'clinic')).toBe(true);
  });
});
