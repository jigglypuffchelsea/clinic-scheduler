/**
 * 檢查備份檔或瀏覽器裡的舊資料。
 * 逐欄重建：看得懂的留下、缺的補預設值、來路不明的欄位丟掉。結構不對就整份拒絕，不勉強匯入。
 */
import { dayNumber, isoFromDayNumber } from './calendar';
import { defaultRules, defaultState, RULE_DEFS } from './defaults';
import { leaveKey } from './leave';
import type { AppState, Assignment, ConfigEra, DayPlan, DoctorSlot, HourSystem, ISODate, LeaveKind, LeaveRequest, PairPref, Role, SessionId, Staff, Weekday } from './types';
import { SESSION_IDS } from './types';

type Obj = Record<string, unknown>;
const ROLES: Role[] = ['doctor', 'assistant', 'reception', 'floater'];
const SYSTEMS: HourSystem[] = ['normal', 'w2', 'w4', 'w8'];
const WEEKDAYS: Weekday[] = [0, 1, 2, 3, 4, 5, 6];
const WEEKS: DoctorSlot['weeks'][] = ['every', 'odd', 'even', 'altA', 'altB'];
const ID = /^[a-z0-9]{1,8}$/, DATE = /^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, YM_RE = /^20\d\d-(0[1-9]|1[0-2])$/, TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const isDate = (v: unknown): v is ISODate => typeof v === 'string' && DATE.test(v) && isoFromDayNumber(dayNumber(v)) === v;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const own = (o: Obj, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);
const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);
const num = (v: unknown, min: number, max: number): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : null);
const ids = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && ID.test(x)))] : []);
const sessions = (v: unknown, d: SessionId[]): SessionId[] => (Array.isArray(v) ? SESSION_IDS.filter((s) => v.includes(s)) : d);

/** 醫師代碼 → 跟診的人。只留格式正確的；人還在不在這一診，由 pairing.ts 讀的時候判斷 */
function pairs(v: unknown): Record<string, string[]> | null {
  if (!isObj(v)) return null;
  const out: Record<string, string[]> = {};
  for (const [d, list] of Object.entries(v)) {
    const helpers = ids(list);
    if (ID.test(d) && helpers.length) out[d] = helpers;
  }
  return Object.keys(out).length ? out : null;
}

function assignment(v: unknown): Assignment {
  const a = isObj(v) ? v : {}, p = pairs(a.pairs);
  return { doctors: ids(a.doctors), assistants: ids(a.assistants), receptionists: ids(a.receptionists), floaters: ids(a.floaters), ...(a.locked === true ? { locked: true } : {}), ...(p ? { pairs: p } : {}) };
}

export function normalizeState(raw: unknown): AppState | null {
  if (!isObj(raw) || (raw.schemaVersion !== 1 && raw.schemaVersion !== 2) || !Array.isArray(raw.staff) || !isObj(raw.config) || !isObj(raw.schedule) || !isObj(raw.leaves)) return null;

  const staff: Staff[] = [], seen = new Set<string>();
  for (const p of raw.staff as unknown[]) {
    if (!isObj(p) || typeof p.id !== 'string' || !ID.test(p.id) || typeof p.name !== 'string' || !ROLES.includes(p.role as Role) || seen.has(p.id)) return null;
    seen.add(p.id);
    const role = p.role as Role, off = num(p.monthlyOffDays, 0, 31);
    // 搭配設定只有醫師有；對象是不是還在名單上，等全部讀完再篩
    const pairing = role === 'doctor' && isObj(p.pairing)
      ? Object.fromEntries(Object.entries(p.pairing).filter(([id, v]) => ID.test(id) && (v === 'fixed' || v === 'no'))) as Record<string, PairPref>
      : {};
    staff.push({
      id: p.id, name: p.name.trim().slice(0, 20) || '未命名', role, active: bool(p.active, true), underLaborLaw: bool(p.underLaborLaw, role !== 'doctor'),
      partTime: bool(p.partTime, false), nightRestricted: bool(p.nightRestricted, false), monthlyOffDays: off === null ? null : Math.round(off),
      ...(Object.keys(pairing).length ? { pairing } : {}),
    });
  }
  const roleOf = new Map(staff.map((s) => [s.id, s.role]));
  for (const s of staff) {
    if (!s.pairing) continue;
    const kept = Object.fromEntries(Object.entries(s.pairing).filter(([id]) => roleOf.get(id) === 'assistant'));
    if (Object.keys(kept).length) s.pairing = kept;
    else delete s.pairing;
  }

  const base = defaultState().config, c = raw.config;
  const cs = isObj(c.sessions) ? c.sessions : {}, co = isObj(c.openSessions) ? c.openSessions : {}, cp = isObj(c.doctorPattern) ? c.doctorPattern : {};
  const readSessions = (cs: Obj): AppState['config']['sessions'] => Object.fromEntries(SESSION_IDS.map((id) => {
      const s = isObj(cs[id]) ? cs[id] : {}, d = base.sessions[id];
      const text = (v: unknown, x: string, n: number) => (typeof v === 'string' && v.trim() ? v.slice(0, n) : x);
      const time = (v: unknown, x: string) => (typeof v === 'string' && TIME.test(v) ? v : x);
      return [id, { id, name: text(s.name, d.name, 8), short: text(s.short, d.short, 2), start: time(s.start, d.start), end: time(s.end, d.end) }];
    })) as AppState['config']['sessions'];
  const readOpen = (co: Obj) => Object.fromEntries(WEEKDAYS.map((w) => [w, sessions(co[w], base.openSessions[w])])) as AppState['config']['openSessions'];
  const history: ConfigEra[] = (Array.isArray(c.history) ? (c.history as unknown[]) : [])
    .filter((e): e is Obj => isObj(e) && isDate(e.until) && isObj(e.sessions) && isObj(e.openSessions))
    .map((e) => ({ until: e.until as ISODate, sessions: readSessions(e.sessions as Obj), openSessions: readOpen(e.openSessions as Obj), closedOnHolidays: bool(e.closedOnHolidays, base.closedOnHolidays) }))
    .sort((x, y) => x.until.localeCompare(y.until));
  const config: AppState['config'] = {
    sessions: readSessions(cs),
    openSessions: readOpen(co),
    closedOnHolidays: bool(c.closedOnHolidays, base.closedOnHolidays),
    dayOverrides: Object.fromEntries(Object.entries(isObj(c.dayOverrides) ? c.dayOverrides : {}).filter(([d, v]) => isDate(d) && Array.isArray(v)).map(([d, v]) => [d, sessions(v, [])])),
    doctorPattern: Object.fromEntries(WEEKDAYS.map((w) => {
      const day = isObj(cp[w]) ? cp[w] : {};
      return [w, Object.fromEntries(SESSION_IDS.map((s) => [s, (Array.isArray(day[s]) ? (day[s] as unknown[]) : [])
        .filter((x): x is Obj => isObj(x) && typeof x.staffId === 'string' && seen.has(x.staffId))
        .map((x): DoctorSlot => ({ staffId: x.staffId as string, weeks: WEEKS.includes(x.weeks as DoctorSlot['weeks']) ? (x.weeks as DoctorSlot['weeks']) : 'every' }))]))];
    })) as AppState['config']['doctorPattern'],
    hourSystem: SYSTEMS.includes(c.hourSystem as HourSystem) ? (c.hourSystem as HourSystem) : base.hourSystem,
    cycleStart: isDate(c.cycleStart) ? c.cycleStart : base.cycleStart,
    weekStart: c.weekStart === 0 || c.weekStart === 1 ? c.weekStart : base.weekStart,
    overtimeConsent: bool(c.overtimeConsent, base.overtimeConsent),
    ...(history.length ? { history } : {}),
    ...(c.pairing === true ? { pairing: true } : {}),
  };

  const rules = defaultRules(), rr = isObj(raw.rules) ? raw.rules : {};
  for (const def of RULE_DEFS) {
    const r = own(rr, def.id);
    if (!isObj(r)) continue;
    const value = def.range ? num(r.value, def.range.min, def.range.max) : null;
    rules[def.id] = { enabled: def.canDisable ? bool(r.enabled, true) : true, value: value ?? def.defaultValue };
  }

  const schedule: AppState['schedule'] = {};
  for (const [d, v] of Object.entries(raw.schedule)) {
    if (isDate(d) && isObj(v)) schedule[d] = Object.fromEntries(SESSION_IDS.map((s) => [s, assignment(v[s])])) as DayPlan;
  }

  const leaves: AppState['leaves'] = {};
  for (const l of Object.values(raw.leaves)) {
    if (!isObj(l) || typeof l.staffId !== 'string' || !seen.has(l.staffId) || typeof l.ym !== 'string' || !YM_RE.test(l.ym) || !isObj(l.days)) continue;
    const ym = l.ym, at = typeof l.submittedAt === 'string' ? Date.parse(l.submittedAt) : NaN;
    const days = Object.fromEntries(Object.entries(l.days).filter(([d, k]) => isDate(d) && d.startsWith(ym) && (k === 'off' || k === 'annual'))) as Record<ISODate, LeaveKind>;
    const req: LeaveRequest = { staffId: l.staffId, ym, days, note: typeof l.note === 'string' ? l.note.slice(0, 60) : '', submittedAt: new Date(Number.isFinite(at) ? at : 0).toISOString() };
    leaves[leaveKey(ym, l.staffId)] = req;
  }
  return { schemaVersion: 2, staff, config, rules, schedule, leaves };
}
