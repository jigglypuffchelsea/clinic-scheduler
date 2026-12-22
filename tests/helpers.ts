/** 測試共用的小工具：建立狀態、填班表、填排休 */
import { defaultState } from '../src/domain/defaults';
import { leaveKey } from '../src/domain/leave';
import type {
  Alert,
  AppState,
  Assignment,
  AutoScheduleResult,
  DayPlan,
  ISODate,
  LeaveKind,
  RuleId,
  SessionId,
} from '../src/domain/types';

export const blankAssignment = (): Assignment => ({ doctors: [], assistants: [], receptionists: [], floaters: [] });

export const blankDay = (): DayPlan => ({ m: blankAssignment(), a: blankAssignment(), e: blankAssignment() });

/** 預設資料，但班表與排休清空（每次都是新的物件） */
export function freshState(): AppState {
  return defaultState();
}

/** 標記這幾天「已經排過」（沒有人上班） */
export function markScheduled(state: AppState, ...dates: ISODate[]): void {
  for (const date of dates) state.schedule[date] ??= blankDay();
}

/** 把人加進某一診；sessions 可以一次給多診，例如 'ma'、'mae' */
export function work(
  state: AppState,
  date: ISODate,
  sessions: string,
  ids: { doctors?: string[]; assistants?: string[]; receptionists?: string[]; floaters?: string[] },
): void {
  const plan = (state.schedule[date] ??= blankDay());
  for (const ch of sessions) {
    const asg = plan[ch as SessionId];
    for (const key of ['doctors', 'assistants', 'receptionists', 'floaters'] as const) {
      for (const id of ids[key] ?? []) if (!asg[key].includes(id)) asg[key].push(id);
    }
  }
}

/** 讓一位助理在這幾天上指定的診（最常用的寫法） */
export function assistantWorks(state: AppState, staffId: string, sessions: string, ...dates: ISODate[]): void {
  for (const date of dates) work(state, date, sessions, { assistants: [staffId] });
}

export function setLeave(state: AppState, staffId: string, days: Record<ISODate, LeaveKind>): void {
  const byMonth = new Map<string, Record<ISODate, LeaveKind>>();
  for (const [date, kind] of Object.entries(days)) {
    const ym = date.slice(0, 7);
    byMonth.set(ym, { ...(byMonth.get(ym) ?? {}), [date]: kind });
  }
  for (const [ym, part] of byMonth) {
    const key = leaveKey(ym, staffId);
    const prev = state.leaves[key];
    state.leaves[key] = {
      staffId,
      ym,
      days: { ...(prev?.days ?? {}), ...part },
      note: '',
      submittedAt: '2026-01-01T00:00:00.000Z',
    };
  }
}

export function applyResult(state: AppState, result: AutoScheduleResult): AppState {
  return { ...state, schedule: { ...state.schedule, ...result.days } };
}

export const ofRule = (alerts: Alert[], ruleId: RuleId, staffId?: string): Alert[] =>
  alerts.filter((a) => a.ruleId === ruleId && (staffId === undefined || a.staffId === staffId));

/** 一段連續日期：dates('2027-01-11', 5) → 1/11 到 1/15 */
export function dates(start: ISODate, count: number): ISODate[] {
  const out: ISODate[] = [];
  const [y, m, d] = start.split('-').map(Number);
  for (let k = 0; k < count; k++) {
    const dt = new Date(Date.UTC(y, m - 1, d + k));
    out.push(dt.toISOString().slice(0, 10));
  }
  return out;
}
