/**
 * 實測報告：印出自動排班的數字。平常不輸出，要看的時候執行
 *   SCHEDULE_REPORT=1 pnpm vitest run tests/report.test.ts
 */
import { describe, expect, it } from 'vitest';
import { autoSchedule } from '../src/domain/autoSchedule';
import { evaluateMonth, staffStats } from '../src/domain/rules';
import type { AppState, YM } from '../src/domain/types';
import { applyResult, freshState } from './helpers';

const SHOW = !!(globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.SCHEDULE_REPORT;

function report(state: AppState, ym: YM, label: string): { ms: number; critical: number; shortage: number } {
  const t0 = performance.now();
  const result = autoSchedule(state, ym);
  const elapsed = performance.now() - t0;
  const next = applyResult(state, result);
  const t1 = performance.now();
  const alerts = evaluateMonth(next, ym);
  const evalMs = performance.now() - t1;
  const stats = staffStats(next, ym);
  const nameOf = new Map(state.staff.map((s) => [s.id, s.name]));
  const count = (sev: string): number => alerts.filter((a) => a.severity === sev).length;
  if (SHOW) {
    const lines: string[] = [];
    lines.push(`\n===== ${label}（${ym}）=====`);
    lines.push(`autoSchedule ${elapsed.toFixed(0)} ms；evaluateMonth ${evalMs.toFixed(1)} ms`);
    lines.push(`缺額 ${result.shortages.reduce((a, s) => a + s.missing, 0)} 位（${result.shortages.length} 診）`);
    lines.push(`警示：違法或缺人 ${count('critical')}、加班費 ${count('cost')}、提醒 ${count('notice')}`);
    lines.push('人員      診數  工時   上班天 休  應休 晚診 最長連續 加班');
    let sessions = 0;
    let hours = 0;
    for (const s of stats) {
      sessions += s.sessions;
      hours += s.hours;
      lines.push(
        `${(nameOf.get(s.staffId) ?? s.staffId).padEnd(6, '　')} ${String(s.sessions).padStart(4)} ${s.hours.toFixed(1).padStart(6)} ${String(s.workDays).padStart(5)} ${String(s.offDays).padStart(4)} ${String(s.offTarget).padStart(4)} ${String(s.eveningSessions).padStart(4)} ${String(s.longestStreak).padStart(6)} ${String(s.overtimeHours).padStart(5)}`,
      );
    }
    lines.push(`合計 ${sessions} 診、${hours.toFixed(1)} 小時`);
    let split = 0;
    let single = 0;
    for (const s of state.staff) {
      if (s.role === 'doctor') continue;
      for (const [date, plan] of Object.entries(result.days)) {
        const on = (['m', 'a', 'e'] as const).filter((sid) =>
          [...plan[sid].assistants, ...plan[sid].receptionists, ...plan[sid].floaters].includes(s.id),
        );
        const open = (['m', 'a', 'e'] as const).filter((sid) => next.config.openSessions[new Date(`${date}T12:00:00`).getDay() as 0][0] !== undefined && plan[sid].doctors.length + plan[sid].assistants.length > 0);
        if (on.length === 1 && open.length >= 2) single++;
        if (on.length === 2 && on[0] === 'm' && on[1] === 'e') split++;
      }
    }
    lines.push(`早晚中間空一診 ${split} 人次；當天只上一診 ${single} 人次`);
    for (const n of result.notes) lines.push(`說明：${n}`);
    for (const a of alerts.slice(0, 12)) lines.push(`[${a.severity}] ${a.message}${a.suggestion ? ` → ${a.suggestion}` : ''}`);
    console.log(lines.join('\n'));
  }
  return { ms: elapsed, critical: count('critical'), shortage: result.shortages.length };
}

describe('實測報告', () => {
  it('2026-08 與 2027-01 都排得滿', () => {
    const aug = report(freshState(), '2026-08', '舊版需求量');
    const jan = report(freshState(), '2027-01', '含國定假日');
    expect(aug.critical).toBe(0);
    expect(aug.shortage).toBe(0);
    expect(jan.critical).toBe(0);
    expect(jan.shortage).toBe(0);
  });
});
