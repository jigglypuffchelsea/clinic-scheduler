/**
 * 日期、國定假日、開診時段的工具函式。
 * 全部是純函式：日期一律用整數（自 1970-01-01 起算的天數）運算，不經過時區，也不讀取「現在時間」。
 */
import holidaysJson from '../../data/holidays.json';
import type { ClinicConfig, Holiday, ISODate, SessionId, Weekday, YM } from './types';
import { SESSION_IDS } from './types';

// ───────────────────────── 日期運算 ─────────────────────────

/** 西元年月日 → 自 1970-01-01 起算的天數（可為負數） */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(dayNo: number): [number, number, number] {
  const z = dayNo + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  const year = yoe + era * 400 + (month <= 2 ? 1 : 0);
  return [year, month, day];
}

const pad2 = (n: number): string => (n < 10 ? `0${n}` : `${n}`);

/** 'YYYY-MM-DD' → 自 1970-01-01 起算的天數。引擎內部都用這個數字做運算 */
export function dayNumber(iso: ISODate): number {
  return daysFromCivil(+iso.slice(0, 4), +iso.slice(5, 7), +iso.slice(8, 10));
}

/** dayNumber 的反函式 */
export function isoFromDayNumber(dayNo: number): ISODate {
  const [y, m, d] = civilFromDays(dayNo);
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

/** 轉成 Date 物件，固定在當地正午，避免時區或日光節約造成前後差一天 */
export function parseDate(iso: ISODate): Date {
  return new Date(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10), 12, 0, 0, 0);
}

/** Date 物件 → 'YYYY-MM-DD'（用當地日期） */
export function toISO(date: Date): ISODate {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function addDays(iso: ISODate, n: number): ISODate {
  return isoFromDayNumber(dayNumber(iso) + n);
}

/** a 到 b 相差幾天；b 在後為正數，同一天為 0 */
export function diffDays(a: ISODate, b: ISODate): number {
  return dayNumber(b) - dayNumber(a);
}

/** 天數 → 星期幾。1970-01-01 是星期四 */
export function weekdayOfDayNumber(dayNo: number): Weekday {
  return ((((dayNo + 4) % 7) + 7) % 7) as Weekday;
}

export function weekdayOf(iso: ISODate): Weekday {
  return weekdayOfDayNumber(dayNumber(iso));
}

export function ymOf(iso: ISODate): YM {
  return iso.slice(0, 7);
}

export function daysInMonth(ym: YM): number {
  const y = +ym.slice(0, 4);
  const m = +ym.slice(5, 7);
  const next = m === 12 ? daysFromCivil(y + 1, 1, 1) : daysFromCivil(y, m + 1, 1);
  return next - daysFromCivil(y, m, 1);
}

/** 該月每一天的日期，由 1 號排到月底 */
export function monthDates(ym: YM): ISODate[] {
  const n = daysInMonth(ym);
  const out: ISODate[] = [];
  for (let d = 1; d <= n; d++) out.push(`${ym}-${pad2(d)}`);
  return out;
}

export function addMonths(ym: YM, n: number): YM {
  const total = +ym.slice(0, 4) * 12 + (+ym.slice(5, 7) - 1) + n;
  const y = Math.floor(total / 12);
  return `${y}-${pad2(total - y * 12 + 1)}`;
}

/** 包含這一天的那一週（7 天）。weekStart：0 = 週日起算，1 = 週一起算 */
export function weekRange(iso: ISODate, weekStart: 0 | 1): { start: ISODate; end: ISODate } {
  const n = dayNumber(iso);
  const offset = (weekdayOfDayNumber(n) - weekStart + 7) % 7;
  return { start: isoFromDayNumber(n - offset), end: isoFromDayNumber(n - offset + 6) };
}

/** 這一天是當月第幾個「星期幾」（1 至 5）。例：2026-08-11 是 8 月第 2 個週二 → 2 */
export function nthWeekdayOfMonth(iso: ISODate): number {
  return Math.ceil(+iso.slice(8, 10) / 7);
}

// ───────────────────────── 國定假日 ─────────────────────────

interface RawHoliday {
  date: string;
  name: string;
  observed: boolean;
}

/** 投票日是「有投票權且當天原本要上班的人才放假」，不能當一般國定假日處理 */
const isElectionDay = (h: RawHoliday): boolean => h.name.includes('投票日');

const RAW_HOLIDAYS: RawHoliday[] = holidaysJson as RawHoliday[];

/** 國定假日與政府機關補假日（observed=true 只當參考）。不含投票日 */
export const HOLIDAYS: Holiday[] = RAW_HOLIDAYS.filter((h) => !isElectionDay(h)).map((h) => ({
  date: h.date,
  name: h.name,
  observed: h.observed,
}));

/** 國定假日資料收錄的年份 */
export const HOLIDAY_YEARS = {
  from: Math.min(...HOLIDAYS.map((h) => Number(h.date.slice(0, 4)))),
  to: Math.max(...HOLIDAYS.map((h) => Number(h.date.slice(0, 4)))),
};
export const holidaysKnown = (ym: YM): boolean => {
  const y = Number(ym.slice(0, 4));
  return y >= HOLIDAY_YEARS.from && y <= HOLIDAY_YEARS.to;
};

/** 投票日：有條件放假，另外列出，不自動休診、不計入應休天數 */
export const ELECTION_DAYS: Holiday[] = RAW_HOLIDAYS.filter(isElectionDay).map((h) => ({
  date: h.date,
  name: h.name,
  observed: h.observed,
}));

const HOLIDAY_BY_DATE = new Map<ISODate, Holiday>();
const OBSERVED_BY_DATE = new Map<ISODate, Holiday>();
const ELECTION_BY_DATE = new Map<ISODate, Holiday>();
for (const h of HOLIDAYS) (h.observed ? OBSERVED_BY_DATE : HOLIDAY_BY_DATE).set(h.date, h);
for (const h of ELECTION_DAYS) ELECTION_BY_DATE.set(h.date, h);

/** 這一天是不是國定假日（勞基法第 37 條）。政府補假日、投票日都回傳 null */
export function holidayOn(iso: ISODate): Holiday | null {
  return HOLIDAY_BY_DATE.get(iso) ?? null;
}

/** 這一天是不是政府機關行事曆的補假日。只供參考：診所員工的補假日要勞雇雙方另外約定 */
export function observedHolidayOn(iso: ISODate): Holiday | null {
  return OBSERVED_BY_DATE.get(iso) ?? null;
}

/** 這一天是不是投票日（有條件放假） */
export function electionDayOn(iso: ISODate): Holiday | null {
  return ELECTION_BY_DATE.get(iso) ?? null;
}

// ───────────────────────── 開診時段 ─────────────────────────

function inSessionOrder(ids: readonly SessionId[]): SessionId[] {
  return SESSION_IDS.filter((id) => ids.includes(id));
}

/** 這一天適用的門診設定。改過設定的話，以前的日子照當時的算，班表和工時才不會被改寫 */
export function configOn(config: ClinicConfig, iso: ISODate): Pick<ClinicConfig, 'sessions' | 'openSessions' | 'closedOnHolidays'> {
  return config.history?.find((era) => iso <= era.until) ?? config;
}

/** 隔週看診分成兩組：從 2024/1/1（週一）起算，第 0、2、4… 週是 altA，其他是 altB */
export function altWeekOf(iso: ISODate): 'altA' | 'altB' {
  return Math.floor((dayNumber(iso) - dayNumber('2024-01-01')) / 7) % 2 === 0 ? 'altA' : 'altB';
}

/**
 * 這一天實際開哪些診。
 * 判斷順序：單日覆寫（dayOverrides）→ 國定假日休診（closedOnHolidays）→ 每週固定開診（openSessions）。
 */
export function openSessionsOn(config: ClinicConfig, iso: ISODate): SessionId[] {
  const override = config.dayOverrides[iso];
  if (override) return inSessionOrder(override);
  const then = configOn(config, iso);
  if (then.closedOnHolidays && holidayOn(iso)) return [];
  return inSessionOrder(then.openSessions[weekdayOf(iso)] ?? []);
}

/** 'HH:MM' → 從 00:00 起算的分鐘數 */
export function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(':');
  return (+h || 0) * 60 + (+m || 0);
}

/** 一診的起訖分鐘。結束時間不晚於開始時間時，視為跨到隔天 */
export function sessionSpan(config: Pick<ClinicConfig, 'sessions'>, id: SessionId): { start: number; end: number } {
  const def = config.sessions[id];
  const start = minutesOf(def.start);
  let end = minutesOf(def.end);
  if (end <= start) end += 1440;
  return { start, end };
}

/** 一診的實際時數（依起訖時間） */
export function sessionHours(config: Pick<ClinicConfig, 'sessions'>, id: SessionId): number {
  const { start, end } = sessionSpan(config, id);
  return (end - start) / 60;
}
