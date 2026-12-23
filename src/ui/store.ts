import { computed, effect, signal } from '@preact/signals';
import { addMonths, monthDates, openSessionsOn, toISO } from '../domain/calendar';
import { resolveParams, sessionShortage } from '../domain/core';
import { autoSchedule } from '../domain/autoSchedule';
import { defaultState } from '../domain/defaults';
import { leaveKey } from '../domain/leave';
import { normalizeState } from '../domain/normalize';
import { pairSession, pairsToStore, type SessionPairs } from '../domain/pairing';
import { evaluateMonth, staffStats } from '../domain/rules';
import type { AppState, Assignment, DayPlan, ISODate, Role, SessionId, Staff, YM } from '../domain/types';
import { SESSION_IDS } from '../domain/types';

const KEY = 'clinic-scheduler.v1';
const META_KEY = 'clinic-scheduler.meta';
/** 還原或清除前的那一份，可以救回一次 */
const PREV_KEY = 'clinic-scheduler.prev';
/** 讀不出來的舊資料，原樣留著，不直接蓋掉 */
const BROKEN_KEY = 'clinic-scheduler.unreadable';

export interface Meta {
  /** 還在用範例資料 */
  sample: boolean;
  /** 員工頁網址；空字串 = 用目前網址或預設公開網址 */
  employeeUrl: string;
  lastBackup: string | null;
  deadline: Record<YM, ISODate>;
  /** 每個月最近一次自動排班的說明：誰沒休滿、哪一診因為醫師請假沒開 */
  notes: Record<YM, string[]>;
  /** 收起右側「要處理的事」，把班表放大（只影響桌機） */
  wide: boolean;
}

export const today = (): ISODate => toISO(new Date());

/** 月中以後預設看下個月：主管通常在這時候排下個月 */
const initialYm = (): YM => {
  const t = today();
  return Number(t.slice(8)) >= 15 ? addMonths(t.slice(0, 7), 1) : t.slice(0, 7);
};

function read<T>(key: string): T | null {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null; } catch { return null; }
}
const raw = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };

function sampleState(): AppState {
  const s = defaultState(), ym = initialYm();
  return { ...s, schedule: autoSchedule(s, ym, 1).days };
}

const stored = normalizeState(read(KEY));
export const state = signal<AppState>(stored ?? sampleState());
const readMeta = (sample: boolean): Meta => {
  const m = read<Partial<Meta>>(META_KEY), map = <T>(v: Record<YM, T> | undefined) => (v && typeof v === 'object' ? v : {});
  return {
    sample: typeof m?.sample === 'boolean' && !sample ? m.sample : sample, employeeUrl: typeof m?.employeeUrl === 'string' ? m.employeeUrl : '',
    lastBackup: typeof m?.lastBackup === 'string' ? m.lastBackup : null, deadline: map(m?.deadline), notes: map(m?.notes), wide: m?.wide === true,
  };
};
export const meta = signal<Meta>(stored ? readMeta(false) : { sample: true, employeeUrl: '', lastBackup: null, deadline: {}, notes: {}, wide: innerWidth >= 900 && innerWidth < 1200 });
export const ym = signal<YM>(initialYm());
export const saveFailed = signal(false);

/** 有一份讀不出來的舊資料還留著，等使用者下載。重新整理後仍會提示，直到使用者說處理好了 */
export const unreadable = signal(false);
/** 停止存檔：unread = 讀不出來的資料沒辦法另外保留，不能蓋掉它；newer = 別的分頁存了這一頁看不懂的資料 */
export const paused = signal<null | 'unread' | 'newer'>(null);

let persisting = false, seen: string | null = null, seenMeta: string | null = null;
/** 讀進瀏覽器裡最新的一份。別的分頁改過就跟上，這個分頁的復原紀錄同時作廢，免得按復原蓋掉對方的修改 */
function pull(): void {
  if (saveFailed.peek() || paused.peek()) return;
  const now = raw(KEY), nowMeta = raw(META_KEY);
  if (now && now !== seen) {
    const next = normalizeState(read(KEY));
    if (next) { seen = now; history.value = []; state.value = next; }
    // 多半是別的分頁開了新版。這一頁再存檔會把新資料蓋回舊的
    else { paused.value = 'newer'; return; }
  }
  if (nowMeta && nowMeta !== seenMeta) { seenMeta = nowMeta; meta.value = readMeta(false); }
}
export function startPersistence(): void {
  if (persisting) return;
  persisting = true;
  const first = raw(KEY);
  // 較新版本存的資料：這一頁看不懂，但資料沒有壞，完全不碰它
  if (first && Number(read<{ schemaVersion?: unknown }>(KEY)?.schemaVersion) > 2) paused.value = 'newer';
  else if (first && !normalizeState(read(KEY))) {
    // 已經有另一份還沒處理，或空間不足存不下，就先不存檔，兩份都不蓋掉
    try { if ((raw(BROKEN_KEY) ?? first) !== first) throw new Error('occupied'); localStorage.setItem(BROKEN_KEY, first); localStorage.removeItem(KEY); } catch { paused.value = 'unread'; }
    meta.value = { ...meta.value, sample: true };
  }
  unreadable.value = !!paused.value || raw(BROKEN_KEY) !== null;
  pull();
  window.addEventListener('storage', (e) => { if (e.key === KEY || e.key === META_KEY) pull(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pull(); });
  // 請瀏覽器別在空間不足時自動清掉。Firefox 會跳詢問視窗，所以略過
  if (!/Firefox/.test(navigator.userAgent)) void navigator.storage?.persist?.().catch(() => false);
  // 兩份分開存：只改其中一份時，不會把另一個分頁剛改的另一份蓋回去
  const save = (key: string, json: string, last: string | null): void => {
    if (json === last || paused.value) return;
    try { localStorage.setItem(key, json); saveFailed.value = false; } catch { saveFailed.value = true; }
  };
  effect(() => { const json = JSON.stringify(state.value); save(KEY, json, seen); if (!paused.value) seen = json; });
  effect(() => { const json = JSON.stringify(meta.value); save(META_KEY, json, seenMeta); if (!paused.value) seenMeta = json; });
}

export const rawData = (): string => raw(KEY) ?? JSON.stringify(state.peek());
export const unreadableData = (): string | null => (paused.peek() === 'unread' ? raw(KEY) : raw(BROKEN_KEY));
/** 使用者說已經下載好了：放掉那一份，恢復正常存檔 */
export function dismissUnreadable(): void {
  if (paused.peek() === 'unread') { paused.value = null; unreadable.value = raw(BROKEN_KEY) !== null; return; }
  try { localStorage.removeItem(BROKEN_KEY); } catch { /* 不能存取就算了 */ }
  unreadable.value = false;
}
export function keepPrevious(): void { try { localStorage.setItem(PREV_KEY, JSON.stringify(state.value)); } catch { /* 空間不足就只剩復原可用 */ } }
export const previousState = (): AppState | null => normalizeState(read(PREV_KEY));

export const alerts = computed(() => evaluateMonth(state.value, ym.value));
export const stats = computed(() => staffStats(state.value, ym.value));
export const staffById = computed(() => new Map(state.value.staff.map((s) => [s.id, s])));
export const nameOf = (id: string): string => staffById.value.get(id)?.name ?? '已移除的人員';
export const activeStaff = computed(() => state.value.staff.filter((s) => s.active));
/** 在職的人，加上這個月有上班的已停用人員 */
export const rosterStaff = computed(() => { const on = new Set(stats.value.map((s) => s.staffId)); return state.value.staff.filter((s) => on.has(s.id)); });
export const monthPlanned = computed(() => Object.keys(state.value.schedule).some((d) => d.startsWith(ym.value)));

// ── 復原 ────────────────────────────────────────────
type Kept = Partial<Pick<Meta, 'deadline' | 'lastBackup' | 'employeeUrl'>>;
const history = signal<{ s: AppState; sample: boolean; notes: Meta['notes']; kept: Kept }[]>([]);
export const canUndo = computed(() => history.value.length > 0);

/** whole = 整份換掉（還原、清除），復原時截止日等設定也要一起回來 */
export function commit(next: AppState, whole = false): void {
  const { sample, notes, deadline, lastBackup, employeeUrl } = meta.value;
  history.value = [...history.value.slice(-29), { s: state.value, sample, notes, kept: whole ? { deadline, lastBackup, employeeUrl } : {} }];
  state.value = next;
}
export function undo(): void {
  const prev = history.value.at(-1);
  if (!prev) return;
  history.value = history.value.slice(0, -1);
  state.value = prev.s;
  meta.value = { ...meta.value, sample: prev.sample, notes: prev.notes, ...prev.kept };
  toast('已復原上一步');
}

// ── 提示訊息 ─────────────────────────────────────────
export const toastMsg = signal<{ text: string; undo: boolean } | null>(null);
let toastTimer = 0;
export function toast(text: string, withUndo = false): void {
  toastMsg.value = { text, undo: withUndo };
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toastMsg.value = null), withUndo ? 6000 : 3000);
}

// ── 選取的診次 ───────────────────────────────────────
export const selected = signal<{ date: ISODate; session: SessionId; staffId?: string } | null>(null);
export const select = (date: ISODate, session: SessionId, staffId?: string): void => {
  if (!date.startsWith(ym.value)) ym.value = date.slice(0, 7);
  selected.value = { date, session, ...(staffId ? { staffId } : {}) };
};
export function goMonth(next: YM): void { ym.value = next; selected.value = null; }

// ── 班表編輯 ─────────────────────────────────────────
export const emptyAssignment = (): Assignment => ({ doctors: [], assistants: [], receptionists: [], floaters: [] });
export const emptyDay = (): DayPlan => ({ m: emptyAssignment(), a: emptyAssignment(), e: emptyAssignment() });
export const ROLE_FIELD: Record<Role, 'doctors' | 'assistants' | 'receptionists' | 'floaters'> = {
  doctor: 'doctors', assistant: 'assistants', reception: 'receptionists', floater: 'floaters',
};
export const peopleIn = (a: Assignment | undefined): string[] =>
  a ? [...a.doctors, ...a.assistants, ...a.receptionists, ...a.floaters] : [];

const params = computed(() => resolveParams(state.value.rules, state.value.config, 'alert'));
/** 一診還缺幾位助理、幾位櫃檯；和警示用同一套算法（流動先補助理，有剩再補櫃檯） */
export function gaps(a: Assignment | undefined): { assistants: number; receptionists: number } {
  const p = params.value, s = sessionShortage(p, a, null);
  return { assistants: p.on['C-ASSIST'] ? s.shortAssistants : 0, receptionists: p.on['C-RECEPTION'] ? s.shortReceptionists : 0 };
}
/** 設定裡的開關：醫師固定搭配跟診助理 */
export const pairingOn = computed(() => state.value.config.pairing === true);
/** 這一診誰跟誰（只在搭配模式用） */
export const pairsOf = (a: Assignment | undefined): SessionPairs => pairSession(a, staffById.value, params.value.assist);
/** 「跟診助理人數」的提醒有開，才標示缺人 */
export const showAssistGap = computed(() => params.value.on['C-ASSIST']);
export function editSession(date: ISODate, session: SessionId, fn: (a: Assignment) => Assignment): void {
  const day = state.value.schedule[date] ?? emptyDay(), { locked, ...rest } = fn(day[session]);
  commit({ ...state.value, schedule: { ...state.value.schedule, [date]: { ...day, [session]: { ...rest, ...(locked ? { locked } : {}) } } } });
}
export function togglePerson(date: ISODate, session: SessionId, person: Staff): void {
  const f = ROLE_FIELD[person.role], keep = monthFull();
  // 排好班之後才動手改的，自動鎖定，重新排班時才不會被蓋掉
  editSession(date, session, (a) => ({
    ...a, locked: a.locked || keep, [f]: a[f].includes(person.id) ? a[f].filter((x) => x !== person.id) : [...a[f], person.id],
  }));
}
/**
 * 搭配模式：指定這位醫師這一診由誰跟診。
 * - 那個人已經在這一診跟別的醫師：兩位醫師互換。
 * - 那個人不在這一診：加進來；這位醫師原本的位置滿了，就換掉最後一位。
 * 指定之後，這一診每位醫師的搭配都照畫面上的樣子記下來，之後不會被重新推算。
 */
export function pickHelper(date: ISODate, session: SessionId, doctorId: string, helper: Staff): void {
  if (helper.role !== 'assistant' && helper.role !== 'floater') return;
  const keep = monthFull(), k = params.value.assist;
  editSession(date, session, (a) => {
    const rows = new Map(pairsOf(a).rows.map((r) => [r.doctorId, r.helpers.map((h) => h.id)]));
    const mine = rows.get(doctorId);
    if (!mine || mine.includes(helper.id)) return a;
    const out = mine.length >= k ? mine[mine.length - 1] : undefined, next = [...(out ? mine.slice(0, -1) : mine), helper.id];
    let { assistants, floaters } = a;
    if ([...assistants, ...floaters].includes(helper.id)) {
      for (const [d, list] of rows) if (d !== doctorId && list.includes(helper.id)) rows.set(d, list.flatMap((x) => (x !== helper.id ? [x] : out ? [out] : [])));
    } else {
      assistants = assistants.filter((x) => x !== out); floaters = floaters.filter((x) => x !== out);
      if (helper.role === 'assistant') assistants = [...assistants, helper.id]; else floaters = [...floaters, helper.id];
    }
    rows.set(doctorId, next);
    const pairs = pairsToStore([...rows].map(([d, list]) => ({ doctorId: d, helpers: list.map((id) => ({ id, pref: 'ok' as const, sub: false })), missing: 0 })));
    const { pairs: _, ...rest } = a;
    return { ...rest, assistants, floaters, ...(pairs ? { pairs } : {}), locked: a.locked || keep };
  });
}
/** 這個月排過了：明天以後每一天都有資料（前面幾天可能是月中才開始用，沒有紀錄） */
const monthFull = (): boolean => {
  const dates = monthDates(ym.value), s = state.value.schedule;
  return dates.some((d) => s[d]) && dates.every((d) => s[d] || d <= today());
};
/** 今天和之前的班是紀錄，重排時不動。整個月都還沒有紀錄時，才會連前面一起排 */
const pastDates = (): ISODate[] => {
  const past = monthDates(ym.value).filter((d) => d <= today()), s = state.value.schedule;
  return monthFull() || past.some((d) => SESSION_IDS.some((x) => peopleIn(s[d]?.[x]).length)) ? past : [];
};
/** 還沒自動排班之前，先手動放了人、也沒鎖定的診數 */
export const manualSlots = (): number => (monthFull() ? 0 : monthDates(ym.value).reduce((n, d) => {
  const day = state.value.schedule[d];
  return n + (day && d > today() ? openSessionsOn(state.value.config, d).filter((s) => peopleIn(day[s]).length && !day[s].locked).length : 0);
}, 0));
/** 等使用者確認的動作 */
export const asking = signal<null | 'auto' | 'redo' | 'clear'>(null);
/** 手動先排過人的月份，先問要不要保留 */
export function requestAuto(): void {
  if (manualSlots()) asking.value = 'auto';
  // 已經排好的月份重排，可能整個月都換人，先問
  else if (monthFull() && monthDates(ym.value).some((d) => d > today())) asking.value = 'redo';
  else runAuto();
}
/** 明天以後、沒鎖定、而且缺人或排到要休的人的診 */
export function troubled(): Set<string> {
  const s = state.value, out = new Set<string>();
  for (const d of monthDates(ym.value)) {
    const day = s.schedule[d];
    if (!day || d <= today()) continue;
    for (const x of openSessionsOn(s.config, d)) {
      const a = day[x], g = gaps(a);
      if (!a.locked && (g.assistants || g.receptionists || peopleIn(a).some((id) => s.leaves[leaveKey(ym.value, id)]?.days[d]))) out.add(d + x);
    }
  }
  return out;
}

/** keepManual = 保留手動先排的；only = 只重排這幾診，其他一律不動 */
export function runAuto(keepManual = false, only?: Set<string>): void {
  const s = state.value, dates = monthDates(ym.value);
  const past = pastDates();
  if (past.length === dates.length) { toast('這個月已經過了，班表沒有動'); return; }
  const input = { ...s.schedule };
  for (const d of dates) {
    const isPast = past.includes(d), day = input[d] ?? (isPast ? emptyDay() : undefined);
    if (!day) continue;
    input[d] = Object.fromEntries(SESSION_IDS.map((x) => [x, isPast || (only && !only.has(d + x)) || (keepManual && peopleIn(day[x]).length) ? { ...day[x], locked: true } : day[x]])) as DayPlan;
  }
  const r = autoSchedule({ ...s, schedule: input }, ym.value), days = { ...r.days };
  for (const d of past) if (s.schedule[d]) days[d] = s.schedule[d]!; else delete days[d];
  if (only) for (const d of dates) if (days[d] && s.schedule[d]) days[d] = Object.fromEntries(SESSION_IDS.map((x) => [x, only.has(d + x) ? days[d]![x] : s.schedule[d]![x]])) as DayPlan;
  commit({ ...s, schedule: { ...s.schedule, ...days } });
  meta.value = { ...meta.value, notes: { ...meta.value.notes, [ym.value]: r.notes } };
  const on = params.value.on, short = r.shortages.filter((x) => !past.includes(x.date) && on[x.role === 'assistant' ? 'C-ASSIST' : 'C-RECEPTION']);
  const missing = short.reduce((n, x) => n + x.missing, 0), stuck = short.filter((x) => state.value.schedule[x.date]?.[x.sessionId].locked).reduce((n, x) => n + x.missing, 0);
  const left = alerts.value.filter((a) => a.severity === 'critical').length;
  toast((missing ? `排好了，還有 ${missing} 個位置缺人${stuck ? `，其中 ${stuck} 個在鎖定的診，要自己補` : ''}` : left ? `排好了，還有 ${left} 件要處理` : r.notes.length ? `排好了，沒有違規，有 ${r.notes.length} 則說明` : '排好了，沒有違規')
    + (only ? '。其他診沒有動' : past.length ? '。今天和之前的班沒有動' : ''), true);
}
export function clearMonth(): void {
  const schedule = Object.fromEntries(Object.entries(state.value.schedule).filter(([d]) => !d.startsWith(ym.value)));
  commit({ ...state.value, schedule });
  const { [ym.value]: _, ...notes } = meta.value.notes;
  meta.value = { ...meta.value, notes };
  selected.value = null;
  toast('已清空這個月的班表', true);
}
/** 單日開診設定。關掉的診不算班，但人先留著，重新打開就回來 */
export function setDaySessions(date: ISODate, open: SessionId[]): void {
  const s = state.value;
  commit({ ...s, config: { ...s.config, dayOverrides: { ...s.config.dayOverrides, [date]: open } } });
}

// ── 檔案 ────────────────────────────────────────────
export function download(filename: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* LINE 內建瀏覽器可能擋掉，改用舊方法 */ }
  const el = Object.assign(document.createElement('textarea'), { value: text, readOnly: true });
  el.style.cssText = 'position:fixed;opacity:0';
  document.body.append(el);
  el.select();
  const ok = document.execCommand('copy');
  el.remove();
  return ok;
}
