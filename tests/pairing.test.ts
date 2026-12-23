/** 醫師和跟診助理的搭配：誰跟誰的推算、資料讀寫、警示、自動排班 */
import { describe, expect, it } from 'vitest';
import { autoSchedule } from '../src/domain/autoSchedule';
import { monthDates } from '../src/domain/calendar';
import { resolveParams } from '../src/domain/core';
import { buildLeaveForm } from '../src/domain/leave';
import { encodeForm } from '../src/domain/leaveCode';
import { normalizeState } from '../src/domain/normalize';
import { dropPairingOf, pairSession, pairsToStore } from '../src/domain/pairing';
import { evaluateMonth, staffStats } from '../src/domain/rules';
import type { AppState, Assignment, PairPref, Staff, YM } from '../src/domain/types';
import { BASELINE, CASES, fingerprint } from './autoScheduleBaseline.test';
import { applyResult, blankAssignment, freshState, ofRule, setLeave, work } from './helpers';

const YM_AUG: YM = '2026-08';
const mapOf = (s: AppState): Map<string, Staff> => new Map(s.staff.map((x) => [x.id, x]));
const prefer = (s: AppState, doctor: string, prefs: Record<string, PairPref>): void => {
  s.staff.find((x) => x.id === doctor)!.pairing = prefs;
};
const on = (): AppState => {
  const s = freshState();
  s.config.pairing = true;
  return s;
};
const asg = (doctors: string[], assistants: string[], more: Partial<Assignment> = {}): Assignment => ({ ...blankAssignment(), doctors, assistants, ...more });
/** 寫成「d1+a1 d2+缺」方便比對 */
const show = (s: AppState, a: Assignment, k = 1): string => {
  const r = pairSession(a, mapOf(s), k);
  return r.rows.map((row) => `${row.doctorId}+${row.helpers.map((h) => h.id + (h.sub ? '代' : '')).join('/') || '缺'}`).join(' ') + (r.extra.length ? ` 其他:${r.extra.join('/')}` : '');
};

describe('一診裡誰跟誰', () => {
  it('沒有任何設定：照名單順序，一位醫師一位助理', () => {
    const s = on();
    expect(show(s, asg(['d1', 'd2', 'd3'], ['a1', 'a2', 'a3']))).toBe('d1+a1 d2+a2 d3+a3');
  });

  it('助理比醫師少：後面的醫師缺人；助理比較多：多的列在其他', () => {
    const s = on();
    expect(show(s, asg(['d1', 'd2', 'd3'], ['a1', 'a2']))).toBe('d1+a1 d2+a2 d3+缺');
    expect(show(s, asg(['d1'], ['a1', 'a2']))).toBe('d1+a1 其他:a2');
    expect(show(s, asg([], ['a1']))).toBe(' 其他:a1');
    expect(show(s, asg(['d1'], []))).toBe('d1+缺');
    expect(pairSession(undefined, mapOf(s), 1)).toEqual({ rows: [], extra: [] });
  });

  it('固定搭配的排在一起，不管名單順序', () => {
    const s = on();
    prefer(s, 'd1', { a3: 'fixed' });
    prefer(s, 'd3', { a1: 'fixed' });
    expect(show(s, asg(['d1', 'd2', 'd3'], ['a1', 'a2', 'a3']))).toBe('d1+a3 d2+a2 d3+a1');
  });

  it('避開不搭配：換個配法就配得起來時，不會出現不搭配的組合', () => {
    const s = on();
    prefer(s, 'd1', { a1: 'no' });
    expect(show(s, asg(['d1', 'd2'], ['a1', 'a2']))).toBe('d1+a2 d2+a1');
    // 避開不搭配比固定搭配優先：d2 的固定助理 a2 是 d1 唯一能配的人
    prefer(s, 'd2', { a2: 'fixed' });
    expect(show(s, asg(['d1', 'd2'], ['a1', 'a2']))).toBe('d1+a2 d2+a1代');
  });

  it('真的避不開時照樣配在一起（由警示提醒），不會把人藏起來', () => {
    const s = on();
    prefer(s, 'd1', { a1: 'no' });
    const r = pairSession(asg(['d1'], ['a1']), mapOf(s), 1);
    expect(r.rows[0].helpers).toEqual([{ id: 'a1', pref: 'no', sub: false }]);
    expect(r.extra).toEqual([]);
  });

  it('代班：醫師有固定搭配的助理，這一診跟診的不是他', () => {
    const s = on();
    prefer(s, 'd1', { a1: 'fixed' });
    expect(show(s, asg(['d1', 'd2'], ['a2', 'a3']))).toBe('d1+a2代 d2+a3');
    // 固定的助理離職（停用）之後，不再把別人標成代班
    s.staff.find((x) => x.id === 'a1')!.active = false;
    expect(show(s, asg(['d1', 'd2'], ['a2', 'a3']))).toBe('d1+a2 d2+a3');
  });

  it('流動也能跟診，但助理優先；流動沒有搭配設定', () => {
    const s = on();
    expect(show(s, asg(['d1'], ['a1'], { floaters: ['f1'] }))).toBe('d1+a1 其他:f1');
    expect(show(s, asg(['d1', 'd2'], ['a1'], { floaters: ['f1'] }))).toBe('d1+a1 d2+f1');
    prefer(s, 'd1', { f1: 'no' as PairPref });
    expect(pairSession(asg(['d1'], [], { floaters: ['f1'] }), mapOf(s), 1).rows[0].helpers[0].pref).toBe('ok');
  });

  it('已經記下來的搭配照用；人不在這一診了就忽略，缺的再推算', () => {
    const s = on();
    prefer(s, 'd1', { a1: 'fixed' });
    // 主管指定 d1 配 a2（即使 a1 是固定的）
    expect(show(s, asg(['d1', 'd2'], ['a1', 'a2'], { pairs: { d1: ['a2'] } }))).toBe('d1+a2代 d2+a1');
    // a2 被拿掉了
    expect(show(s, asg(['d1', 'd2'], ['a1', 'a3'], { pairs: { d1: ['a2'], d2: ['a3'] } }))).toBe('d1+a1 d2+a3');
    // 同一個人被記在兩位醫師底下：只算第一位
    expect(show(s, asg(['d1', 'd2'], ['a1', 'a2'], { pairs: { d1: ['a2'], d2: ['a2'] } }))).toBe('d1+a2代 d2+a1');
    // 不在這一診的醫師、不認得的代碼都不影響
    expect(show(s, asg(['d1'], ['a1'], { pairs: { d9: ['a1'], zz: ['a1'] } }))).toBe('d1+a1');
    // 重新推算時不看記下來的
    expect(pairSession(asg(['d1', 'd2'], ['a1', 'a2'], { pairs: { d1: ['a2'] } }), mapOf(s), 1, false).rows[0].helpers[0].id).toBe('a1');
  });

  it('每位醫師配 2 位', () => {
    const s = on();
    prefer(s, 'd2', { a1: 'fixed' });
    expect(show(s, asg(['d1', 'd2'], ['a1', 'a2', 'a3']), 2)).toBe('d1+a2/a3 d2+a1');
    const r = pairSession(asg(['d1', 'd2'], ['a1', 'a2', 'a3']), mapOf(s), 2);
    expect(r.rows.map((x) => x.missing)).toEqual([0, 1]);
    // 人不夠時，每位醫師都先有一位，不會一位配兩個、另一位沒人
    expect(show(s, asg(['d1', 'd2'], ['a2', 'a3']), 2)).toBe('d1+a2 d2+a3代');
    prefer(s, 'd1', { a2: 'fixed', a3: 'fixed' });
    expect(show(s, asg(['d1', 'd2'], ['a2', 'a3']), 2)).toBe('d1+a2 d2+a3代');
    // 已經指定的照用，剩下的補給還沒有人的醫師
    expect(show(s, asg(['d1', 'd2'], ['a2', 'a3', 'a4']), 2).startsWith('d1+a2/')).toBe(true);
    expect(show(s, asg(['d1', 'd2'], ['a2', 'a3', 'a4'], { pairs: { d1: ['a2', 'a3'] } }), 2)).toBe('d1+a2/a3 d2+a4代');
  });

  it('同樣的資料算出同樣的結果；存起來的格式不留空物件', () => {
    const s = on();
    prefer(s, 'd1', { a2: 'fixed' });
    const a = asg(['d1', 'd2', 'd3'], ['a3', 'a1', 'a2']);
    expect(show(s, a)).toBe(show(s, a));
    expect(pairsToStore(pairSession(a, mapOf(s), 1).rows)).toEqual({ d1: ['a2'], d2: ['a3'], d3: ['a1'] });
    expect(pairsToStore(pairSession(asg(['d1'], []), mapOf(s), 1).rows)).toBeUndefined();
  });

  it('人數很多也算得快（不是窮舉）', () => {
    const s = on();
    for (let n = 0; n < 30; n++) {
      s.staff.push({ id: `x${n}`, name: `助 ${n}`, role: 'assistant', active: true, underLaborLaw: true, partTime: false, nightRestricted: false, monthlyOffDays: null });
      s.staff.push({ id: `y${n}`, name: `醫 ${n}`, role: 'doctor', active: true, underLaborLaw: false, partTime: false, nightRestricted: false, monthlyOffDays: null, pairing: { [`x${(n * 7) % 30}`]: 'fixed', [`x${n}`]: 'no' } });
    }
    const a = asg(Array.from({ length: 30 }, (_, n) => `y${n}`), Array.from({ length: 30 }, (_, n) => `x${n}`));
    const t0 = performance.now();
    const r = pairSession(a, mapOf(s), 1);
    expect(performance.now() - t0).toBeLessThan(50);
    expect(r.rows.every((row) => row.helpers.length === 1 && row.helpers[0].pref !== 'no')).toBe(true);
    expect(new Set(r.rows.map((row) => row.helpers[0].id)).size).toBe(30);
  });

  it('移除人員時，所有醫師對他的設定一起清掉', () => {
    const s = on();
    prefer(s, 'd1', { a1: 'fixed', a2: 'no' });
    prefer(s, 'd2', { a1: 'no' });
    const next = dropPairingOf(s.staff, 'a1');
    expect(next.find((x) => x.id === 'd1')!.pairing).toEqual({ a2: 'no' });
    expect('pairing' in next.find((x) => x.id === 'd2')!).toBe(false);
    expect(next.find((x) => x.id === 'd3')).toBe(s.staff.find((x) => x.id === 'd3'));
  });
});

describe('規則參數', () => {
  it('沒開搭配：和以前一樣，搭配規則不檢查', () => {
    const s = freshState();
    const p = resolveParams(s.rules, s.config, 'alert');
    expect(p.pairing).toBe(false);
    expect(p.on['C-PAIR']).toBe(false);
    expect(resolveParams(s.rules, s.config, 'auto').on['C-PAIR']).toBe(false);
    s.rules['C-ASSIST'].value = 0.5;
    expect(resolveParams(s.rules, s.config, 'alert').assist).toBe(0.5);
  });

  it('開了搭配：每位醫師的跟診人數取整數、至少 1', () => {
    const s = on();
    for (const [value, expected] of [[0, 1], [0.5, 1], [1, 1], [1.5, 2], [2, 2], [3, 3]]) {
      s.rules['C-ASSIST'].value = value;
      expect(resolveParams(s.rules, s.config, 'alert').assist, `設 ${value}`).toBe(expected);
    }
  });

  it('提醒可以關，但自動排班照樣遵守', () => {
    const s = on();
    s.rules['C-PAIR'].enabled = false;
    expect(resolveParams(s.rules, s.config, 'alert').on['C-PAIR']).toBe(false);
    expect(resolveParams(s.rules, s.config, 'auto').on['C-PAIR']).toBe(true);
  });
});

describe('資料讀寫', () => {
  it('舊版（版本 1）的備份照樣讀得進來，讀完是版本 2，預設沒開搭配', () => {
    const old = JSON.parse(JSON.stringify(freshState()));
    old.schemaVersion = 1;
    delete old.rules['C-PAIR'];
    const s = normalizeState(old)!;
    expect(s.schemaVersion).toBe(2);
    expect(s.config.pairing).toBeUndefined();
    expect(s.rules['C-PAIR']).toEqual({ enabled: true, value: null });
    expect(s.staff.every((x) => !('pairing' in x))).toBe(true);
    expect(evaluateMonth(s, YM_AUG)).toEqual(evaluateMonth(freshState(), YM_AUG));
  });

  it('搭配設定、開關、每一診的搭配都留得住，存兩次結果一樣', () => {
    const s = on();
    prefer(s, 'd1', { a1: 'fixed', a2: 'no' });
    work(s, '2026-08-03', 'm', { doctors: ['d1', 'd2'], assistants: ['a1', 'a2'], receptionists: ['r1'] });
    s.schedule['2026-08-03'].m.pairs = { d1: ['a2'], d2: ['a1'] };
    const once = normalizeState(JSON.parse(JSON.stringify(s)))!;
    expect(once).toEqual(s);
    expect(JSON.stringify(normalizeState(once))).toBe(JSON.stringify(once));
  });

  it('亂掉的搭配資料不會讓畫面壞掉：看不懂的丟掉，其他照舊', () => {
    const raw = JSON.parse(JSON.stringify(on()));
    raw.config.pairing = 'yes';
    raw.staff[0].pairing = { a1: 'fixed', a2: 'maybe', zz: 'no', r1: 'no', 'bad id': 'no', d2: 'fixed' };
    raw.staff.find((x: Staff) => x.id === 'a1').pairing = { a2: 'fixed' };
    raw.schedule['2026-08-03'] = { m: { doctors: ['d1'], assistants: ['a1'], receptionists: [], floaters: [], pairs: { d1: ['a1', 'a1', 7, 'BAD'], 'x y': ['a1'], d2: [], d3: 'a1' } }, a: { pairs: null }, e: { pairs: [] } };
    const s = normalizeState(raw)!;
    expect(s.config.pairing).toBeUndefined();
    expect(s.staff[0].pairing).toEqual({ a1: 'fixed' });
    expect('pairing' in s.staff.find((x) => x.id === 'a1')!).toBe(false);
    expect(s.schedule['2026-08-03'].m.pairs).toEqual({ d1: ['a1'] });
    expect('pairs' in s.schedule['2026-08-03'].a).toBe(false);
    expect('pairs' in s.schedule['2026-08-03'].e).toBe(false);
    evaluateMonth(s, YM_AUG);
    autoSchedule(s, YM_AUG);
  });

  it('搭配設定不會出現在給員工的排休連結裡', () => {
    const s = on();
    prefer(s, 'd1', { a1: 'fixed', a2: 'no' });
    const plain = freshState();
    for (const id of ['a1', 'a2', null]) {
      const form = buildLeaveForm(s, YM_AUG, id);
      expect(JSON.stringify(form)).not.toMatch(/pairing|fixed|"no"/);
      expect(encodeForm(form)).toBe(encodeForm(buildLeaveForm(plain, YM_AUG, id)));
    }
  });
});

describe('警示', () => {
  const base = (): AppState => {
    const s = on();
    prefer(s, 'd1', { a1: 'no' });
    work(s, '2026-08-03', 'm', { doctors: ['d1'], assistants: ['a1'], receptionists: ['r1'] });
    return s;
  };

  it('手動排了不搭配的組合：列為要處理，說法中性、不寫原因', () => {
    const found = ofRule(evaluateMonth(base(), YM_AUG), 'C-PAIR');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'critical', staffId: 'a1', date: '2026-08-03', sessionId: 'm', source: 'clinic' });
    expect(found[0].message).toBe('8/3（一）早診：醫師 A 的跟診排了 助理 A，和搭配設定不符');
    expect(found[0].suggestion).toContain('換一位');
  });

  it('同一診有別的配法就不算違反', () => {
    const s = base();
    work(s, '2026-08-03', 'm', { doctors: ['d2'], assistants: ['a2'] });
    expect(ofRule(evaluateMonth(s, YM_AUG), 'C-PAIR')).toHaveLength(0);
    // 但主管硬是指定 d1 配 a1，就照樣提醒
    s.schedule['2026-08-03'].m.pairs = { d1: ['a1'], d2: ['a2'] };
    expect(ofRule(evaluateMonth(s, YM_AUG), 'C-PAIR')).toHaveLength(1);
  });

  it('沒開搭配、或把這條提醒關掉，就不檢查', () => {
    const off = base();
    delete off.config.pairing;
    expect(ofRule(evaluateMonth(off, YM_AUG), 'C-PAIR')).toHaveLength(0);
    const muted = base();
    muted.rules['C-PAIR'].enabled = false;
    expect(ofRule(evaluateMonth(muted, YM_AUG), 'C-PAIR')).toHaveLength(0);
  });

  it('代班不是違規，不出警示', () => {
    const s = on();
    prefer(s, 'd1', { a1: 'fixed' });
    work(s, '2026-08-03', 'm', { doctors: ['d1'], assistants: ['a2'], receptionists: ['r1'] });
    expect(evaluateMonth(s, YM_AUG).filter((a) => a.date === '2026-08-03' && a.sessionId === 'm')).toEqual([]);
  });

  it('開了搭配、每位醫師 0.5 位助理的診所：缺額照每位醫師 1 位算', () => {
    const s = on();
    s.rules['C-ASSIST'].value = 0.5;
    work(s, '2026-08-03', 'm', { doctors: ['d1', 'd2'], assistants: ['a1'], receptionists: ['r1'] });
    expect(ofRule(evaluateMonth(s, YM_AUG), 'C-ASSIST')[0].message).toContain('缺 1 位跟診助理');
    delete s.config.pairing;
    expect(ofRule(evaluateMonth(s, YM_AUG), 'C-ASSIST')).toHaveLength(0);
  });
});

describe('自動排班', () => {
  const pairsOf = (s: AppState, r: ReturnType<typeof autoSchedule>, date: string, sid: 'm' | 'a' | 'e') => pairSession(r.days[date][sid], mapOf(s), resolveParams(s.rules, s.config, 'auto').assist);
  const each = (s: AppState, r: ReturnType<typeof autoSchedule>, ym: YM, fn: (date: string, sid: 'm' | 'a' | 'e', rows: ReturnType<typeof pairSession>) => void): void => {
    for (const date of monthDates(ym)) for (const sid of ['m', 'a', 'e'] as const) fn(date, sid, pairsOf(s, r, date, sid));
  };
  const clean = (s: AppState, r: ReturnType<typeof autoSchedule>, ym: YM): void => {
    const alerts = evaluateMonth(applyResult(s, r), ym);
    expect(alerts.filter((a) => a.severity === 'critical' && a.ruleId !== 'C-ASSIST' && a.ruleId !== 'C-RECEPTION')).toEqual([]);
    expect(alerts.filter((a) => a.severity === 'cost')).toEqual([]);
  };

  it('開關開著、但沒設任何固定或不搭配：班表和沒開時逐格相同', () => {
    for (const c of CASES.filter((x) => !x.name.includes('0.5'))) {
      const s = c.build();
      s.config.pairing = true;
      expect(fingerprint(autoSchedule(s, c.ym, c.seed)), c.name).toBe(BASELINE[c.name]);
    }
  });

  it('開關關著：就算以前設過搭配，班表也和沒這個功能時逐格相同，而且不寫搭配紀錄', () => {
    for (const c of CASES.slice(0, 6)) {
      const s = c.build();
      prefer(s, 'd1', { a1: 'fixed', a2: 'no' });
      prefer(s, 'd3', { a4: 'no', a5: 'no', a6: 'fixed' });
      const r = autoSchedule(s, c.ym, c.seed);
      expect(fingerprint(r), c.name).toBe(BASELINE[c.name]);
      expect(Object.values(r.days).every((d) => (['m', 'a', 'e'] as const).every((x) => !('pairs' in d[x])))).toBe(true);
    }
  });

  it('固定搭配：助理能排的時候一定跟自己的醫師，而且記在班表上', () => {
    const s = on();
    prefer(s, 'd1', { a1: 'fixed' });
    const r = autoSchedule(s, YM_AUG);
    let together = 0, apart = 0;
    each(s, r, YM_AUG, (date, sid, p) => {
      const row = p.rows.find((x) => x.doctorId === 'd1');
      if (!row) return;
      expect(row.helpers, `${date}${sid}`).toHaveLength(1);
      const asgn = r.days[date][sid];
      expect(asgn.pairs?.d1, `${date}${sid}`).toEqual([row.helpers[0].id]);
      if (row.helpers[0].id === 'a1') together++;
      else {
        apart++;
        expect(row.helpers[0].sub, `${date}${sid} 代班要標出來`).toBe(true);
        // 沒排在一起一定有原因：a1 當天已經上滿 2 診
        const count = (['m', 'a', 'e'] as const).filter((x) => r.days[date][x].assistants.includes('a1')).length;
        expect(count, `${date}${sid}`).toBe(2);
      }
    });
    // 醫師 A 週一 3 診、週五 2 診：8 月有 5 個週一、4 個週五 → 18 診在一起，5 個週一晚診由別人代班
    expect([together, apart]).toEqual([18, 5]);
    expect(r.shortages).toEqual([]);
    clean(s, r, YM_AUG);
  });

  it('固定的助理排休：那天由別人代班，不硬排', () => {
    const s = on();
    prefer(s, 'd1', { a1: 'fixed' });
    setLeave(s, 'a1', { '2026-08-07': 'off', '2026-08-10': 'annual' });
    const r = autoSchedule(s, YM_AUG);
    for (const date of ['2026-08-07', '2026-08-10']) {
      for (const sid of ['m', 'a', 'e'] as const) {
        expect(r.days[date][sid].assistants, `${date}${sid}`).not.toContain('a1');
        const row = pairsOf(s, r, date, sid).rows.find((x) => x.doctorId === 'd1');
        if (row) expect(row.helpers.map((h) => h.sub), `${date}${sid}`).toEqual([true]);
      }
    }
    expect(r.shortages).toEqual([]);
    clean(s, r, YM_AUG);
  });

  it('一位醫師有兩位固定助理：輪流跟，都不用別人代班', () => {
    const s = on();
    prefer(s, 'd2', { a2: 'fixed', a3: 'fixed' });
    const r = autoSchedule(s, YM_AUG);
    const seen = new Map<string, number>();
    each(s, r, YM_AUG, (_d, _s, p) => {
      const row = p.rows.find((x) => x.doctorId === 'd2');
      if (row) for (const h of row.helpers) seen.set(h.id, (seen.get(h.id) ?? 0) + 1);
    });
    expect([...seen.keys()].sort()).toEqual(['a2', 'a3']);
    expect(Math.abs(seen.get('a2')! - seen.get('a3')!)).toBeLessThanOrEqual(5);
    clean(s, r, YM_AUG);
  });

  it('固定搭配的助理工時跟著醫師走，但照樣休得到應休天數、不會排到加班', () => {
    const s = on();
    prefer(s, 'd1', { a1: 'fixed' });
    // 醫師 E 一週看 7 診，是全診所最多的
    prefer(s, 'd5', { a2: 'fixed' });
    const r = autoSchedule(s, YM_AUG);
    const stats = staffStats(applyResult(s, r), YM_AUG).filter((x) => x.staffId.startsWith('a'));
    for (const st of stats) {
      expect(st.offDays, st.staffId).toBeGreaterThanOrEqual(st.offTarget);
      expect(st.overtimeHours, st.staffId).toBe(0);
    }
    const hours = new Map(stats.map((x) => [x.staffId, x.hours]));
    expect(hours.get('a2')).toBe(Math.max(...hours.values()));
    expect(r.shortages).toEqual([]);
    clean(s, r, YM_AUG);
  });

  it('不搭配：隨機設定、多組 seed，自動排班從來不會排出不搭配的組合，也不會因此違法', () => {
    let rnd = 12345;
    const next = (): number => { rnd = (Math.imul(rnd, 1103515245) + 12345) >>> 0; return rnd / 4294967296; };
    for (let round = 0; round < 8; round++) {
      const s = on();
      if (round % 3 === 2) s.rules['C-ASSIST'].value = 2;
      for (const d of s.staff.filter((x) => x.role === 'doctor')) {
        const prefs: Record<string, PairPref> = {};
        for (const a of s.staff.filter((x) => x.role === 'assistant')) {
          const v = next();
          if (v < 0.3) prefs[a.id] = 'no';
          else if (v < 0.4) prefs[a.id] = 'fixed';
        }
        if (Object.keys(prefs).length) d.pairing = prefs;
      }
      if (round % 2) setLeave(s, 'a3', { '2026-08-04': 'off', '2026-08-05': 'off', '2026-08-06': 'off' });
      const ym = round % 4 === 3 ? '2027-02' : YM_AUG;
      const r = autoSchedule(s, ym, round + 1);
      each(s, r, ym, (date, sid, p) => {
        for (const row of p.rows) for (const h of row.helpers) expect(h.pref, `第 ${round} 輪 ${date}${sid} ${row.doctorId}+${h.id}`).not.toBe('no');
      });
      const after = applyResult(s, r);
      expect(ofRule(evaluateMonth(after, ym), 'C-PAIR'), `第 ${round} 輪`).toEqual([]);
      clean(s, r, ym);
      // 缺額和警示對得起來
      const short = evaluateMonth(after, ym).filter((a) => a.ruleId === 'C-ASSIST').length;
      expect(r.shortages.filter((x) => x.role === 'assistant').length, `第 ${round} 輪`).toBe(short);
    }
  });

  it('所有助理都和某位醫師不搭配：請流動跟診；流動也排不了就留缺額，並說明原因', () => {
    const s = on();
    prefer(s, 'd8', Object.fromEntries(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'].map((id) => [id, 'no' as PairPref])));
    const r = autoSchedule(s, YM_AUG);
    let byFloater = 0;
    each(s, r, YM_AUG, (_d, _s, p) => {
      const row = p.rows.find((x) => x.doctorId === 'd8');
      if (!row) return;
      for (const h of row.helpers) {
        expect(h.id).toBe('f1');
        byFloater++;
      }
    });
    expect(byFloater).toBeGreaterThan(0);
    clean(s, r, YM_AUG);

    setLeave(s, 'f1', Object.fromEntries(monthDates(YM_AUG).map((d) => [d, 'off' as const])));
    const r2 = autoSchedule(s, YM_AUG);
    expect(r2.shortages.length).toBeGreaterThan(0);
    each(s, r2, YM_AUG, (date, sid, p) => {
      const row = p.rows.find((x) => x.doctorId === 'd8');
      if (row) expect(row.helpers, `${date}${sid}`).toEqual([]);
    });
    expect(r2.notes.some((n) => n.includes('搭配設定不符'))).toBe(true);
    clean(s, r2, YM_AUG);
  });

  it('鎖定的診不動，主管指定的搭配留著；其他診重新排', () => {
    const s = on();
    prefer(s, 'd1', { a1: 'fixed' });
    const first = autoSchedule(s, YM_AUG);
    s.schedule = { ...first.days };
    const day = s.schedule['2026-08-03'];
    s.schedule['2026-08-03'] = { ...day, m: { ...day.m, assistants: ['a5', 'a6'], pairs: { d1: ['a6'], d2: ['a5'] }, locked: true } };
    const r = autoSchedule(s, YM_AUG);
    expect(r.days['2026-08-03'].m).toEqual(s.schedule['2026-08-03'].m);
    expect(r.days['2026-08-03'].m.pairs).not.toBe(s.schedule['2026-08-03'].m.pairs);
    expect(r.days['2026-08-03'].a.pairs?.d1).toEqual(['a1']);
    clean(s, r, YM_AUG);
  });

  it('同樣的資料加同樣的 seed 結果相同；一個月在 1 秒內', () => {
    const build = (): AppState => {
      const s = on();
      prefer(s, 'd1', { a1: 'fixed', a7: 'no' });
      prefer(s, 'd3', { a4: 'no', a5: 'no' });
      prefer(s, 'd5', { a2: 'fixed', a3: 'fixed' });
      return s;
    };
    const t0 = performance.now();
    const a = autoSchedule(build(), '2027-01', 3);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(JSON.stringify(autoSchedule(build(), '2027-01', 3))).toBe(JSON.stringify(a));
  });
});
