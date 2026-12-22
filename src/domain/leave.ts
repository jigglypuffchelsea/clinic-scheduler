/**
 * 排休：產生給員工的排休表單、員工手機端的即時試算、主管端的排休衝突。
 * analyzeLeave 只吃表單內容（LeaveForm），不需要班表，也不讀任何外部資料。
 */
import { addDays, configOn, dayNumber, daysInMonth, holidayOn, monthDates, openSessionsOn, sessionHours, weekdayOf, ymOf } from './calendar';
import { buildCtx, buildTimelines, offTargetOf, resolveParams } from './core';
import type {
  AppState,
  ISODate,
  LeaveAnalysis,
  LeaveForm,
  LeaveFormStaff,
  LeaveKind,
  Role,
  YM,
} from './types';

/** state.leaves 的 key */
export function leaveKey(ym: YM, staffId: string): string {
  return `${ym}:${staffId}`;
}

const pad2 = (n: number): string => (n < 10 ? `0${n}` : `${n}`);
const round1 = (n: number): number => Math.round(n * 10) / 10;

/**
 * 產生排休表單（會寫進給員工的連結）。
 * - 只列在職人員；不含班表，也不含任何人的排休內容。
 * - closed：這個月休診的日期（固定休診日、國定假日休診、單日覆寫為休診）。
 * - dayHours：平均每個上班日的預估工時 = 每個開診日取時數最長的幾診（診數上限由「每天最多幾診」決定）加總後平均。
 * - maxStreak：診所的連續上班天數上限與法定 6 天取較嚴者。
 * - carryStreak：上個月月底已經連續上班幾天；上個月沒有班表就是 0。
 */
export function buildLeaveForm(state: AppState, ym: YM, deadline: ISODate | null): LeaveForm {
  const config = state.config;
  const p = resolveParams(state.rules, config, 'alert');
  const dates = monthDates(ym);
  const closed: number[] = [];
  const holidays: { d: number; name: string }[] = [];
  let hourSum = 0;
  let openDays = 0;
  const perDay = p.on['C-DAILY'] ? p.dailyMax : 3;
  dates.forEach((date, idx) => {
    const d = idx + 1;
    const holiday = holidayOn(date);
    if (holiday) holidays.push({ d, name: holiday.name });
    const open = openSessionsOn(config, date);
    if (open.length === 0) {
      closed.push(d);
      return;
    }
    const hours = open.map((id) => sessionHours(configOn(config, date), id)).sort((a, b) => b - a);
    hourSum += hours.slice(0, perDay).reduce((a, b) => a + b, 0);
    openDays++;
  });

  // 上個月月底的連續上班天數
  const monthStart = dayNumber(`${ym}-01`);
  const ctx = buildCtx(state, p, monthStart - 31, monthStart - 1);
  const tls = buildTimelines(ctx);
  const carryOf = (id: string): number => {
    const tl = tls.get(id);
    if (!tl) return 0;
    let n = 0;
    for (let i = ctx.n - 1; i >= 0 && tl.work[i]; i--) n++;
    return n;
  };

  const dim = dates.length;
  const staff: LeaveFormStaff[] = state.staff
    .filter((s) => s.active)
    .map((s) => ({
      id: s.id,
      name: s.name,
      role: s.role,
      offTotal: Math.min(dim, Math.max(0, Math.round(offTargetOf(s, ym)))),
      carryStreak: carryOf(s.id),
    }));

  return {
    v: 1,
    ym,
    deadline,
    staff,
    closed,
    holidays,
    dayHours: openDays ? round1(hourSum / openDays) : 0,
    maxStreak: Math.max(1, Math.min(p.on['C-STREAK'] ? p.streakMax : p.do03, p.do03)),
    weekStart: config.weekStart === 0 ? 0 : 1,
  };
}

const shortDate = (iso: ISODate): string => `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}`;

/**
 * 員工手機端的即時試算：選了這些日子之後，這個月會怎麼樣。
 * - 休診日自動算休，不用選；選在休診日的不計。
 * - 特休不算在排休天數裡。
 * - 預估以「沒休的開診日都上班」計算，實際班表由主管排。
 * - 沒選滿、選超過都只提醒，仍可送出；只有一天都沒選時不能送出。
 * - 連續上班會把上個月月底已經連續的天數（carryStreak）接上去。
 */
export function analyzeLeave(form: LeaveForm, staffId: string, picks: Record<ISODate, LeaveKind>): LeaveAnalysis {
  const me = form.staff.find((s) => s.id === staffId);
  const ym = form.ym;
  const dim = daysInMonth(ym);
  const isClosed = new Uint8Array(dim + 2);
  for (const d of form.closed) if (d >= 1 && d <= dim) isClosed[d] = 1;
  let closedOff = 0;
  for (let d = 1; d <= dim; d++) closedOff += isClosed[d];

  // 0 = 上班、1 = 休診、2 = 排休、3 = 特休
  const kind = new Uint8Array(dim + 2);
  let picked = 0;
  let annual = 0;
  for (let d = 1; d <= dim; d++) {
    if (isClosed[d]) {
      kind[d] = 1;
      continue;
    }
    const pick = picks[`${ym}-${pad2(d)}`];
    if (pick === 'off') {
      kind[d] = 2;
      picked++;
    } else if (pick === 'annual') {
      kind[d] = 3;
      annual++;
    }
  }

  const offTotal = me?.offTotal ?? 0;
  const toPick = Math.max(0, offTotal - closedOff);
  const remaining = toPick - picked;
  const workDays = dim - closedOff - picked - annual;
  const carry = me?.carryStreak ?? 0;
  const maxStreak = Math.max(1, form.maxStreak);
  const iso = (d: number): ISODate => `${ym}-${pad2(d)}`;

  // 連續上班區段
  const longStreaks: LeaveAnalysis['longStreaks'] = [];
  let longestStreak = 0;
  for (let d = 1; d <= dim; ) {
    if (kind[d] !== 0) {
      d++;
      continue;
    }
    let e = d;
    while (e + 1 <= dim && kind[e + 1] === 0) e++;
    const extra = d === 1 ? carry : 0;
    const days = e - d + 1 + extra;
    if (days > longestStreak) longestStreak = days;
    if (days > maxStreak) longStreaks.push({ start: addDays(iso(d), -extra), end: iso(e), days });
    d = e + 1;
  }

  // 完整落在本月、卻一天都沒休的週（特休不算休息日）
  const weeksWithoutOff: LeaveAnalysis['weeksWithoutOff'] = [];
  const firstWeekday = weekdayOf(iso(1));
  const lead = (firstWeekday - (form.weekStart === 0 ? 0 : 1) + 7) % 7;
  for (let start = lead === 0 ? 1 : 8 - lead; start + 6 <= dim; start += 7) {
    let rest = false;
    for (let d = start; d <= start + 6; d++) {
      if (kind[d] === 1 || kind[d] === 2) {
        rest = true;
        break;
      }
    }
    if (!rest) weeksWithoutOff.push({ start: iso(start), end: iso(start + 6) });
  }

  const messages: LeaveAnalysis['messages'] = [];
  if (!me) messages.push({ tone: 'error', text: '找不到你的資料，請向主管確認連結。' });
  for (const w of weeksWithoutOff) {
    messages.push({ tone: 'error', text: `${shortDate(w.start)}–${shortDate(w.end)} 這一週沒有休息日，至少選 1 天休。` });
  }
  if (picked === 0 && annual === 0) {
    messages.push(
      toPick > 0
        ? { tone: 'warn', text: `還沒選。這個月要選 ${toPick} 天排休。` }
        : { tone: 'ok', text: `休診日已有 ${closedOff} 天，這個月不用另外選排休。` },
    );
  } else if (remaining > 0) {
    messages.push({ tone: 'warn', text: `還差 ${remaining} 天沒選。` });
  } else if (remaining < 0) {
    messages.push({ tone: 'warn', text: `多選了 ${-remaining} 天。可以送出，由主管決定。` });
  }
  for (const s of longStreaks) {
    messages.push({
      tone: 'warn',
      text: `${shortDate(s.start)}–${shortDate(s.end)} 連續上班 ${s.days} 天，超過 ${maxStreak} 天，建議中間選 1 天休。`,
    });
  }
  if (remaining === 0 && picked > 0) messages.push({ tone: 'ok', text: `排休選好了，共 ${picked} 天。` });
  if (annual > 0) messages.push({ tone: 'ok', text: `特休 ${annual} 天，不算在排休天數裡。` });

  return {
    offTotal,
    closedOff,
    toPick,
    picked,
    remaining,
    annual,
    workDays,
    estimatedHours: round1(workDays * form.dayHours),
    longestStreak,
    longStreaks,
    weeksWithoutOff,
    messages,
    canSubmit: !!me && picked + annual > 0,
  };
}

const ROLE_ORDER: Role[] = ['doctor', 'assistant', 'reception', 'floater'];

/**
 * 同一天、同一職務排休（含特休）的人數超過「同一天最多幾人排休」的日子。
 * 只看開診日與在職的助理、櫃檯、流動人員；醫師請假會直接少開診，不在這裡提醒。
 * 這條規則關閉時回傳空陣列。
 */
export function offConflicts(state: AppState, ym: YM): { date: ISODate; role: Role; staffIds: string[] }[] {
  const p = resolveParams(state.rules, state.config, 'alert');
  if (!p.on['C-OFFCAP']) return [];
  const buckets = new Map<string, { date: ISODate; role: Role; staffIds: string[] }>();
  const openCache = new Map<ISODate, boolean>();
  const isOpen = (date: ISODate): boolean => {
    let v = openCache.get(date);
    if (v === undefined) {
      v = openSessionsOn(state.config, date).length > 0;
      openCache.set(date, v);
    }
    return v;
  };
  for (const s of state.staff) {
    if (!s.active || s.role === 'doctor') continue;
    const req = state.leaves[leaveKey(ym, s.id)];
    if (!req?.days) continue;
    for (const date of Object.keys(req.days)) {
      if (ymOf(date) !== ym || !isOpen(date)) continue;
      const key = `${date}|${s.role}`;
      const bucket = buckets.get(key);
      if (bucket) bucket.staffIds.push(s.id);
      else buckets.set(key, { date, role: s.role, staffIds: [s.id] });
    }
  }
  return [...buckets.values()]
    .filter((b) => b.staffIds.length > p.offCap)
    .sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : ROLE_ORDER.indexOf(x.role) - ROLE_ORDER.indexOf(y.role)));
}
