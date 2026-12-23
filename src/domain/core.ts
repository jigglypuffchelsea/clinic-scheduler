/**
 * 內部引擎：把班表攤成「每人每天上了哪幾診」的時間軸，再逐人檢查規則。
 *
 * evaluateMonth（警示）、candidateStatus（候選人狀態）、autoSchedule（自動排班的硬限制）
 * 三者都呼叫這裡同一組函式，所以自動排班不會排出自己會被警示抓到的班。
 *
 * 用語：
 * - 索引 i：時間軸上的第幾天（0 = ctx.start 那一天）。
 * - mask：一個人當天上的診，bit 1 = 早診、2 = 午診、4 = 晚診。
 * - 分鐘：工時在內部一律用整數分鐘計算，避免小數誤差。
 */
import { configOn, dayNumber, holidayOn, isoFromDayNumber, minutesOf, openSessionsOn, weekdayOfDayNumber } from './calendar';
import { HOUR_SYSTEMS, LAW_CONSTANTS, OVERTIME_LIMITS, RULE_DEF_BY_ID, type HourSystemDef } from './defaults';
import type {
  AppState,
  Assignment,
  ClinicConfig,
  ISODate,
  RuleId,
  RuleSettings,
  SessionId,
  Severity,
  Staff,
  YM,
} from './types';
import { SESSION_IDS } from './types';

export const BIT: Record<SessionId, number> = { m: 1, a: 2, e: 4 };

// ───────────────────────── 規則門檻 ─────────────────────────

export interface Params {
  /** 規則是否開啟。違法等級的法定規則一律視為開啟 */
  on: Record<RuleId, boolean>;
  /** 每位醫師配幾位助理。搭配模式下一定是整數、至少 1 */
  assist: number;
  /** 醫師固定搭配跟診助理（config.pairing） */
  pairing: boolean;
  /** 醫師超過幾位要 2 位櫃檯 */
  reception: number;
  /** 每天最多幾診 */
  dailyMax: number;
  /** 診所規則：最多連續上班幾天 */
  streakMax: number;
  /** 同日同職務最多幾人排休 */
  offCap: number;
  /** 加班預警（分鐘） */
  otWarn: number;
  /** 單日上限（分鐘） */
  ot01: number;
  /** 換班間隔下限（分鐘） */
  rs01: number;
  /** 連續工作日上限（天） */
  do03: number;
  /** 每月加班上限（分鐘） */
  otMonth: number;
  /** 每三個月加班上限（分鐘） */
  otQuarter: number;
  /** 是否已同意放寬加班上限 */
  consent: boolean;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * 讀取規則設定的唯一入口。
 * - 沒設定或 value 為 null → 用預設值。
 * - 法定值只能調嚴：單日上限不得高於 12、換班間隔不得低於 11、連續工作日不得高於 6。
 * - mode = 'auto'（自動排班）：加班相關的法定規則一律當成開啟，避免使用者只是關掉提醒，
 *   自動排班就開始排加班；國定假日出勤則不擋（診所既然決定那天開診，就需要有人上班）。
 */
export function resolveParams(rules: RuleSettings, config: ClinicConfig, mode: 'alert' | 'auto'): Params {
  const value = (id: RuleId): number => {
    const v = rules[id]?.value;
    const fallback = RULE_DEF_BY_ID[id].defaultValue ?? 0;
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  };
  const on = {} as Record<RuleId, boolean>;
  for (const id of Object.keys(RULE_DEF_BY_ID) as RuleId[]) {
    on[id] = RULE_DEF_BY_ID[id].canDisable ? (rules[id]?.enabled ?? true) : true;
  }
  const pairing = config.pairing === true;
  // 搭配規則只在搭配模式有意義；自動排班一律遵守，不管提醒有沒有開
  on['C-PAIR'] = pairing && (mode === 'auto' || on['C-PAIR']);
  if (mode === 'auto') {
    on['WH-01'] = true;
    on['WH-02'] = true;
    on['DO-01B'] = true;
    on['C-LEAVE'] = true;
    on['HD-01'] = false;
  }
  const consent = !!config.overtimeConsent;
  return {
    on,
    // 搭配模式是一位醫師配固定幾位，所以取整數、至少 1（設 0.5 的診所打開搭配後以 1 位計算）
    assist: pairing ? Math.max(1, Math.ceil(value('C-ASSIST') - 1e-9)) : Math.max(0, value('C-ASSIST')),
    pairing,
    reception: Math.max(0, value('C-RECEPTION')),
    dailyMax: Math.max(1, Math.round(value('C-DAILY'))),
    streakMax: Math.max(1, Math.round(value('C-STREAK'))),
    offCap: Math.max(0, Math.round(value('C-OFFCAP'))),
    otWarn: Math.max(0, value('C-OTWARN')) * 60,
    ot01: clamp(value('OT-01'), 1, LAW_CONSTANTS.dailyTotalMax) * 60,
    rs01: Math.max(LAW_CONSTANTS.shiftGapMin, value('RS-01')) * 60,
    do03: clamp(Math.round(value('DO-03')), 1, LAW_CONSTANTS.streakMax),
    otMonth: (consent ? OVERTIME_LIMITS.monthlyWithConsent : OVERTIME_LIMITS.monthly) * 60,
    otQuarter: OVERTIME_LIMITS.quarterWithConsent * 60,
    consent,
  };
}

// ───────────────────────── 人力需求 ─────────────────────────

/** 一診有幾位醫師 → 需要幾位助理、幾位櫃檯 */
export function sessionNeed(p: Params, doctors: number): { assistants: number; receptionists: number } {
  if (doctors <= 0) return { assistants: 0, receptionists: 0 };
  return {
    assistants: Math.ceil(doctors * p.assist - 1e-9),
    receptionists: doctors > p.reception ? 2 : 1,
  };
}

export interface Shortage {
  doctors: number;
  needAssistants: number;
  needReceptionists: number;
  /** 扣掉流動支援後還缺幾位 */
  shortAssistants: number;
  shortReceptionists: number;
}

/**
 * 一診的缺額。流動人員不分職務，先補助理的缺、有剩再補櫃檯的缺。
 * known：只計入人員名單裡還存在的代碼（已刪除的人不算數）。
 */
export function sessionShortage(p: Params, asg: Assignment | undefined, known: Set<string> | null): Shortage {
  const count = (ids: string[] | undefined): number => {
    if (!ids) return 0;
    if (!known) return new Set(ids).size;
    let n = 0;
    const seen = new Set<string>();
    for (const id of ids) {
      if (known.has(id) && !seen.has(id)) {
        seen.add(id);
        n++;
      }
    }
    return n;
  };
  const doctors = count(asg?.doctors);
  const need = sessionNeed(p, doctors);
  const rawA = Math.max(0, need.assistants - count(asg?.assistants));
  const rawR = Math.max(0, need.receptionists - count(asg?.receptionists));
  const floaters = count(asg?.floaters);
  const coverA = Math.min(rawA, floaters);
  const coverR = Math.min(rawR, floaters - coverA);
  return {
    doctors,
    needAssistants: need.assistants,
    needReceptionists: need.receptionists,
    shortAssistants: rawA - coverA,
    shortReceptionists: rawR - coverR,
  };
}

// ───────────────────────── 時間軸 ─────────────────────────

export interface MaskInfo {
  /** 幾診 */
  count: number;
  /** 實際工時（分鐘），依各診起訖時間；時段重疊只算一次 */
  minutes: number;
  /** 第一診開始（從 00:00 起算的分鐘） */
  first: number;
  /** 最後一診結束（跨到隔天會大於 1440） */
  last: number;
  /** 由兩診以上相連（間隔不到 30 分鐘）而超過 4 小時的最長連續工作分鐘數；沒有則 0 */
  longBlock: number;
  /** 單獨一診就超過 4 小時的診（bit mask） */
  longSingle: number;
  /** 是否碰到 22:00–06:00 */
  night: boolean;
  /** 依開始時間排序的診別 */
  ids: SessionId[];
}

function buildMaskInfo(config: Pick<ClinicConfig, 'sessions'>): MaskInfo[] {
  const spans = SESSION_IDS.map((id) => {
    const def = config.sessions[id];
    const start = minutesOf(def?.start ?? '00:00');
    let end = minutesOf(def?.end ?? '00:00');
    if (end <= start) end += 1440;
    return { id, bit: BIT[id], start, end };
  });
  const out: MaskInfo[] = [];
  for (let mask = 0; mask < 8; mask++) {
    const list = spans.filter((s) => mask & s.bit).sort((x, y) => x.start - y.start || x.end - y.end);
    const info: MaskInfo = {
      count: list.length,
      minutes: 0,
      first: list.length ? list[0].start : 0,
      last: 0,
      longBlock: 0,
      longSingle: 0,
      night: false,
      ids: list.map((s) => s.id),
    };
    let blockStart = 0;
    let blockEnd = -1;
    let blockCount = 0;
    let covered = -1;
    const closeBlock = (): void => {
      if (blockCount >= 2 && blockEnd - blockStart > LAW_CONSTANTS.continuousWorkMinutes) {
        info.longBlock = Math.max(info.longBlock, blockEnd - blockStart);
      }
    };
    for (const s of list) {
      info.last = Math.max(info.last, s.end);
      if (s.start < LAW_CONSTANTS.nightEndMinutes || s.end > LAW_CONSTANTS.nightStartMinutes) info.night = true;
      if (s.end - s.start > LAW_CONSTANTS.continuousWorkMinutes) info.longSingle |= s.bit;
      // 工時：聯集
      const from = Math.max(s.start, covered);
      if (s.end > from) info.minutes += s.end - from;
      covered = Math.max(covered, s.end);
      // 連續工作區段
      if (blockCount > 0 && s.start - blockEnd < LAW_CONSTANTS.breakMinutes) {
        blockEnd = Math.max(blockEnd, s.end);
        blockCount++;
      } else {
        closeBlock();
        blockStart = s.start;
        blockEnd = s.end;
        blockCount = 1;
      }
    }
    closeBlock();
    out.push(info);
  }
  return out;
}

export interface Ctx {
  state: AppState;
  config: ClinicConfig;
  p: Params;
  /** 索引 0 是哪一天（dayNumber） */
  start: number;
  n: number;
  iso: ISODate[];
  weekday: Uint8Array;
  /** 當天實際開的診 */
  openMask: Uint8Array;
  /** 1 = 國定假日（不含政府補假日、投票日） */
  holiday: Uint8Array;
  /** 1 = 國定假日，且落在診所平常有開診的星期幾。這種日子沒上班不算例假或休息日 */
  holidayNotRest: Uint8Array;
  /** 1 = 班表裡有這一天（已經排過） */
  hasKey: Uint8Array;
  /** 每天的診別時間表：mi[哪一天][上哪幾診]。門診時間改過的話，以前的日子用當時的 */
  mi: MaskInfo[][];
  /** 週期對齊的起點（dayNumber），已對齊到每週起算日 */
  anchor: number;
  known: Set<string>;
  /** 暫存區，避免重複配置記憶體 */
  restW: Int16Array;
  offW: Int16Array;
  rdw: Uint8Array;
}

const FALLBACK_CYCLE_START = '2027-01-04';
const validISO = (iso: unknown): iso is ISODate => typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(iso);

/** 變形工時週期的對齊點：cycleStart 所在那一週的起算日。cycleStart 無效時退回 2027-01-04 */
export function cycleAnchor(config: ClinicConfig): number {
  const n = dayNumber(validISO(config.cycleStart) ? config.cycleStart : FALLBACK_CYCLE_START);
  const offset = (weekdayOfDayNumber(n) - (config.weekStart === 0 ? 0 : 1) + 7) % 7;
  return n - offset;
}

/** dayNo 所在週期（長度 len 天）的第一天 */
export function cycleStartOf(anchor: number, len: number, dayNo: number): number {
  return anchor + Math.floor((dayNo - anchor) / len) * len;
}

export function buildCtx(state: AppState, p: Params, fromDay: number, toDay: number): Ctx {
  const config = state.config;
  const n = toDay - fromDay + 1;
  const ctx: Ctx = {
    state,
    config,
    p,
    start: fromDay,
    n,
    iso: new Array<ISODate>(n),
    weekday: new Uint8Array(n),
    openMask: new Uint8Array(n),
    holiday: new Uint8Array(n),
    holidayNotRest: new Uint8Array(n),
    hasKey: new Uint8Array(n),
    mi: new Array<MaskInfo[]>(n),
    anchor: cycleAnchor(config),
    known: new Set(state.staff.map((s) => s.id)),
    restW: new Int16Array(8),
    offW: new Int16Array(8),
    rdw: new Uint8Array(56),
  };
  const tables = new Map<unknown, MaskInfo[]>();
  for (let i = 0; i < n; i++) {
    const dayNo = fromDay + i;
    const iso = isoFromDayNumber(dayNo);
    const wd = weekdayOfDayNumber(dayNo);
    ctx.iso[i] = iso;
    ctx.weekday[i] = wd;
    const then = configOn(config, iso);
    let table = tables.get(then);
    if (!table) tables.set(then, (table = buildMaskInfo(then)));
    ctx.mi[i] = table;
    let mask = 0;
    for (const id of openSessionsOn(config, iso)) mask |= BIT[id];
    ctx.openMask[i] = mask;
    if (holidayOn(iso)) {
      ctx.holiday[i] = 1;
      if ((then.openSessions[wd] ?? []).length > 0) ctx.holidayNotRest[i] = 1;
    }
    if (state.schedule[iso]) ctx.hasKey[i] = 1;
  }
  return ctx;
}

export interface Timeline {
  /** 每天上的診（mask）。只計入當天有開的診 */
  work: Uint8Array;
  /** 0 = 沒請假、1 = 排休、2 = 特休 */
  leave: Uint8Array;
}

const ROLE_ARRAYS = ['doctors', 'assistants', 'receptionists', 'floaters'] as const;

/** 把班表與排休攤成每個人的時間軸。人員名單裡的每個人都有一條（沒排班就是全 0） */
export function buildTimelines(ctx: Ctx): Map<string, Timeline> {
  const map = new Map<string, Timeline>();
  for (const s of ctx.state.staff) map.set(s.id, { work: new Uint8Array(ctx.n), leave: new Uint8Array(ctx.n) });
  const schedule = ctx.state.schedule;
  for (let i = 0; i < ctx.n; i++) {
    if (!ctx.hasKey[i] || !ctx.openMask[i]) continue;
    const plan = schedule[ctx.iso[i]];
    for (const sid of SESSION_IDS) {
      const bit = BIT[sid];
      if (!(ctx.openMask[i] & bit)) continue;
      const asg = plan[sid];
      if (!asg) continue;
      for (const key of ROLE_ARRAYS) {
        const ids = asg[key];
        if (!ids) continue;
        for (const id of ids) {
          const tl = map.get(id);
          if (tl) tl.work[i] |= bit;
        }
      }
    }
  }
  const end = ctx.start + ctx.n - 1;
  for (const req of Object.values(ctx.state.leaves)) {
    const tl = req && map.get(req.staffId);
    if (!tl || !req.days) continue;
    for (const date of Object.keys(req.days)) {
      const dayNo = dayNumber(date);
      if (!(dayNo >= ctx.start && dayNo <= end)) continue;
      tl.leave[dayNo - ctx.start] = req.days[date] === 'annual' ? 2 : 1;
    }
  }
  return map;
}

export interface Profile {
  staff: Staff;
  /** 適用勞基法 */
  law: boolean;
  /** 套用診所的每日診數、連續天數規則（助理、櫃檯、流動） */
  clinic: boolean;
  /** 這個人實際適用的工時制度：部分工時一律一般工時 */
  sys: HourSystemDef;
  night: boolean;
}

export function profileOf(staff: Staff, config: ClinicConfig, forceSystem?: HourSystemDef): Profile {
  return {
    staff,
    law: !!staff.underLaborLaw,
    clinic: staff.role !== 'doctor',
    sys: forceSystem ?? HOUR_SYSTEMS[staff.partTime ? 'normal' : config.hourSystem] ?? HOUR_SYSTEMS.normal,
    night: !!staff.nightRestricted,
  };
}

// ───────────────────────── 檢查結果 ─────────────────────────

export interface Finding {
  rule: RuleId;
  severity: Severity;
  /** 主要發生日（索引） */
  day: number;
  /** 影響到哪一天為止（索引）；單日的狀況等於 day */
  end: number;
  /** 用來辨識「同一件事」的索引：該週第一天、連續區段第一天，或當天 */
  scope: number;
  /** 嚴重程度的量（分鐘或天數），越大越嚴重 */
  a: number;
  b: number;
  /** 同一條規則的不同情形，見各規則註解 */
  variant: number;
}

/** 收集檢查結果。collect=false 時只計數，給自動排班的大量試算用 */
export class Sink {
  crit = 0;
  cost = 0;
  note = 0;
  /** 各項嚴重程度的加總，用來判斷「原本就有的狀況有沒有變更糟」 */
  mag = 0;
  /** 加班分鐘數 */
  ot = 0;
  list: Finding[] | null;

  constructor(collect: boolean) {
    this.list = collect ? [] : null;
  }

  reset(): void {
    this.crit = 0;
    this.cost = 0;
    this.note = 0;
    this.mag = 0;
    this.ot = 0;
    if (this.list) this.list.length = 0;
  }

  add(
    rule: RuleId,
    severity: Severity,
    day: number,
    end: number,
    scope: number,
    a: number,
    b: number,
    variant: number,
  ): void {
    if (severity === 'critical') this.crit++;
    else if (severity === 'cost') this.cost++;
    else this.note++;
    this.mag += a;
    if (this.list) this.list.push({ rule, severity, day, end, scope, a, b, variant });
  }
}

// ───────────────────────── 逐週期檢查：例假、休息日、工時、加班 ─────────────────────────

/**
 * 檢查一個週期（一般工時 = 1 週；變形工時 = 2、4、8 週），c0 是週期第一天的索引。
 *
 * 每一天先分類：
 * - 有上班：一般上班日，或國定假日出勤。
 * - 沒上班但不算休息：國定假日（落在平常有開診的星期幾）、特休。
 *   國定假日若落在診所固定休診的星期幾（例如週日），那天本來就是例假，仍算休息，國定假日另外補假。
 * - 其餘沒上班的日子都算休息，包含休診日、排休、以及「還沒排」的日子。
 *   還沒排的日子當成休息，是為了只在「已經確定違反」時才警示。
 *
 * 加班逐日入帳，順序如下，同一小時只會進一個項目：
 * 1. 休息日出勤：當天全部時數。
 * 2. 國定假日出勤：超過 8 小時的部分。
 * 3. 其餘上班日：超過每日正常工時的部分；剩下的正常工時再累計，超過週上限或週期總量的部分。
 *
 * 哪一天算「休息日出勤」：依時間順序，一般上班日的天數超過
 *（週期天數 − 應有的例假與休息日 − 國定假日與特休天數）之後的那幾天。
 */
export function analyzeCycle(
  ctx: Ctx,
  pr: Profile,
  work: Uint8Array,
  leave: Uint8Array,
  c0: number,
  sink: Sink,
  ot: Float64Array | null,
): void {
  if (!pr.law) return;
  const P = ctx.p;
  const sys = pr.sys;
  const weeks = sys.cycleWeeks;
  const len = weeks * 7;
  const n = ctx.n;
  const hol = ctx.holiday;
  const hnr = ctx.holidayNotRest;
  const open = ctx.openMask;
  const mi = ctx.mi;
  const restW = ctx.restW;
  const offW = ctx.offW;

  let regular = 0;
  let totalRest = 0;
  for (let w = 0; w < weeks; w++) {
    let r = 0;
    let holidayOff = 0;
    const base = c0 + w * 7;
    for (let k = 0; k < 7; k++) {
      const i = base + k;
      if (i < 0 || i >= n) {
        r++;
        continue;
      }
      if (work[i]) {
        if (!hol[i]) regular++;
      } else if (hnr[i]) {
        holidayOff++;
      } else if (!(leave[i] === 2 && open[i] !== 0)) {
        r++;
      }
    }
    restW[w] = r;
    offW[w] = r + holidayOff;
    totalRest += r;
  }

  // 例假：一般、2 週、8 週每 7 日至少 1 天；4 週變形每 2 週至少 2 天。
  // 「違法」必須是確定的：國定假日剛好是這個人唯一沒上班的日子時，雇主可以主張那天就是例假
  //（國定假日另外補假），所以例假的檢查把沒上班的國定假日也算進去；特休則不行。
  // 休息日夠不夠（下面的 deficit）才用嚴格算法：國定假日、特休都不算。
  let critWeeks = 0;
  if (P.on['DO-01']) {
    const span = sys.mandatoryRest.everyWeeks;
    const need = sys.mandatoryRest.days;
    for (let w = 0; w < weeks; w += span) {
      let r = 0;
      for (let x = 0; x < span; x++) r += offW[w + x];
      if (r >= need) continue;
      let day = -1;
      const lo = Math.max(0, c0 + w * 7);
      for (let i = Math.min(n - 1, c0 + (w + span) * 7 - 1); i >= lo; i--) {
        if (work[i]) {
          day = i;
          break;
        }
      }
      if (day < 0) continue;
      sink.add('DO-01', 'critical', day, day, c0 + w * 7, need - r, span, 0);
      for (let x = 0; x < span; x++) critWeeks |= 1 << (w + x);
    }
  }

  // 休息日出勤是哪幾天
  const deficit = sys.restDaysPerCycle - totalRest;
  const rdw = ctx.rdw;
  let hasRdw = false;
  if (deficit > 0) {
    const allowed = regular - deficit;
    let c = 0;
    for (let k = 0; k < len; k++) {
      const i = c0 + k;
      rdw[k] = 0;
      if (i < 0 || i >= n) continue;
      if (work[i] && !hol[i]) {
        c++;
        if (c > allowed) {
          rdw[k] = 1;
          hasRdw = true;
        }
      }
    }
  }

  // 工時帳
  const dailyNormal = sys.dailyNormal * 60;
  const weeklyCap = sys.weeklyCap === null ? Infinity : sys.weeklyCap * 60;
  const cycleNormal = sys.cycleNormal * 60;
  const holidayExempt = OVERTIME_LIMITS.holidayExemptHours * 60;
  let cyc = 0;
  for (let w = 0; w < weeks; w++) {
    const base = c0 + w * 7;
    let wk = 0;
    let weekEx = 0;
    let cycleEx = 0;
    let exDay = -1;
    let restMin = 0;
    let restDays = 0;
    let restFirst = -1;
    let restLast = -1;
    for (let k = 0; k < 7; k++) {
      const i = base + k;
      if (i < 0 || i >= n) continue;
      const m = work[i];
      if (!m) {
        if (ot) ot[i] = 0;
        continue;
      }
      const h = mi[i][m].minutes;
      let o = 0;
      if (hol[i]) {
        if (h > holidayExempt) {
          o = h - holidayExempt;
          if (P.on['WH-01']) sink.add('WH-01', 'cost', i, i, i, o, h, 1);
        }
      } else if (hasRdw && rdw[w * 7 + k]) {
        o = h;
        restMin += h;
        restDays++;
        if (restFirst < 0) restFirst = i;
        restLast = i;
      } else {
        let normal = h;
        if (h > dailyNormal) {
          const ex = h - dailyNormal;
          normal = dailyNormal;
          o += ex;
          if (P.on['WH-01']) sink.add('WH-01', 'cost', i, i, i, ex, h, 0);
        }
        wk += normal;
        if (wk > weeklyCap) {
          const ex = Math.min(normal, wk - weeklyCap);
          normal -= ex;
          o += ex;
          weekEx += ex;
          if (exDay < 0) exDay = i;
        }
        cyc += normal;
        if (cyc > cycleNormal) {
          const ex = cyc - cycleNormal;
          cyc = cycleNormal;
          o += ex;
          cycleEx += ex;
          if (exDay < 0) exDay = i;
        }
      }
      if (ot) ot[i] = o;
      sink.ot += o;
    }
    if (weekEx + cycleEx > 0 && P.on['WH-02']) {
      // variant 0 = 超過單週上限；1 = 超過週期總量
      sink.add('WH-02', 'cost', exDay, exDay, base, weekEx + cycleEx, weekEx, weekEx > 0 ? 0 : 1);
    }
    if (restDays > 0 && P.on['DO-01B'] && !(critWeeks & (1 << w))) {
      sink.add('DO-01B', 'cost', restFirst, restLast, base, restMin, restDays, 0);
    }
  }
}

// ───────────────────────── 逐日檢查 ─────────────────────────

/** 單日上限、連續 4 小時、夜間工作、國定假日出勤、每日診數、排到已排休的人 */
export function analyzeDay(ctx: Ctx, pr: Profile, work: Uint8Array, leave: Uint8Array, i: number, sink: Sink): void {
  if (i < 0 || i >= ctx.n) return;
  const m = work[i];
  if (!m) return;
  const P = ctx.p;
  const info = ctx.mi[i][m];
  if (leave[i] && P.on['C-LEAVE']) sink.add('C-LEAVE', 'critical', i, i, i, 1, leave[i], 0);
  if (pr.clinic && P.on['C-DAILY'] && info.count > P.dailyMax) {
    sink.add('C-DAILY', 'notice', i, i, i, info.count - P.dailyMax, info.count, 0);
  }
  if (!pr.law) return;
  if (info.minutes > P.ot01) sink.add('OT-01', 'critical', i, i, i, info.minutes - P.ot01, info.minutes, 0);
  if (info.longBlock > 0) sink.add('RS-04', 'critical', i, i, i, info.longBlock, 0, 0);
  if (pr.night && info.night) sink.add('NF-02', 'critical', i, i, i, 1, 0, 0);
  if (ctx.holiday[i] && P.on['HD-01']) sink.add('HD-01', 'cost', i, i, i, 1, info.minutes, 0);
}

/**
 * 換班間隔：第 i−1 天最後一診結束，到第 i 天第一診開始。
 * 兩天上的診完全相同（班次沒有更換）時，勞基法第 34 條不適用，只列提醒（variant 1）。
 */
export function analyzeGap(ctx: Ctx, pr: Profile, work: Uint8Array, i: number, sink: Sink): void {
  if (!pr.law || i < 1 || i >= ctx.n) return;
  const m0 = work[i - 1];
  const m1 = work[i];
  if (!m0 || !m1) return;
  const gap = ctx.mi[i][m1].first + 1440 - ctx.mi[i - 1][m0].last;
  if (gap >= ctx.p.rs01) return;
  const same = m0 === m1;
  sink.add('RS-01', same ? 'notice' : 'critical', i, i, i, ctx.p.rs01 - gap, gap, same ? 1 : 0);
}

// ───────────────────────── 連續上班 ─────────────────────────

/**
 * 連續上班天數，檢查所有與 [from, to] 有交集的區段。
 *
 * DO-03（法定，預設 6 天）：
 * - variant 0：實際連續出勤超過上限 → 違法。
 * - variant 1：實際出勤沒超過，但把夾在中間的特休、國定假日算成工作日就超過 → 提醒。
 *   這種算法只見於地方主管機關彙編，中央沒有函釋。
 * - variant 2：4 週變形工時，條文沒有列入連續 6 日的限制 → 提醒。
 * C-STREAK（診所自訂，預設 5 天）：只看實際連續出勤；同一段已經出 DO-03 就不再重複。
 */
export function analyzeStreaks(
  ctx: Ctx,
  pr: Profile,
  work: Uint8Array,
  leave: Uint8Array,
  from: number,
  to: number,
  sink: Sink,
): void {
  const P = ctx.p;
  const lawOn = pr.law;
  const clinicOn = pr.clinic && P.on['C-STREAK'];
  if (!lawOn && !clinicOn) return;
  const n = ctx.n;
  const hnr = ctx.holidayNotRest;
  const open = ctx.openMask;
  const bridgeOk = lawOn && pr.sys.streakLimitApplies;
  // 2 = 有上班；1 = 沒上班但不中斷（特休、國定假日）；0 = 中斷
  const st = (i: number): number => {
    if (i < 0 || i >= n) return 0;
    if (work[i]) return 2;
    return bridgeOk && (hnr[i] || (leave[i] === 2 && open[i] !== 0)) ? 1 : 0;
  };
  const hi = Math.min(n - 1, to);
  let i = Math.max(0, from);
  if (i > hi) return;
  while (i > 0 && st(i) !== 0 && st(i - 1) !== 0) i--;
  while (i <= hi) {
    if (st(i) === 0) {
      i++;
      continue;
    }
    let e = i;
    while (st(e + 1) !== 0) e++;
    // 頭尾的特休、國定假日不算，只算夾在上班日中間的
    let ts = i;
    while (ts <= e && st(ts) === 1) ts++;
    let te = e;
    while (te > ts && st(te) === 1) te--;
    if (ts <= e && st(ts) === 2) {
      let maxPure = 0;
      for (let k = ts; k <= te; ) {
        if (st(k) !== 2) {
          k++;
          continue;
        }
        let pe = k;
        while (pe < te && st(pe + 1) === 2) pe++;
        maxPure = Math.max(maxPure, pe - k + 1);
        k = pe + 1;
      }
      const bridged = bridgeOk && te - ts + 1 > P.do03 && maxPure <= P.do03;
      if (bridged) {
        // 特休一定是約定要上班的日子，夾著特休照樣算連續（勞動部細則 §22-3 立法說明）→ 違法。
        // 國定假日那天可能本來就是本人的例假或休息日，班表看不出來 → 提醒。
        let sure = false;
        // 警示標在有上班的那一天，點過去才看得到人
        const workedFrom = (x: number): number => { while (st(x) !== 2) x++; return x; };
        for (let k = ts; k <= te; k++) {
          if (st(k) !== 2) continue;
          let last = k;
          for (let x = k + 1; x <= te && !(st(x) === 1 && hnr[x]); x++) if (st(x) === 2) last = x;
          if (last - k + 1 > P.do03) {
            sink.add('DO-03', 'critical', workedFrom(k + P.do03), last, k, last - k + 1, P.do03, 1);
            sure = true;
          }
          k = last;
        }
        if (!sure) sink.add('DO-03', 'notice', workedFrom(ts + P.do03), te, ts, te - ts + 1, P.do03, 3);
      }
      for (let k = ts; k <= te; ) {
        if (st(k) !== 2) {
          k++;
          continue;
        }
        let pe = k;
        while (pe < te && st(pe + 1) === 2) pe++;
        const length = pe - k + 1;
        if (lawOn && length > P.do03) {
          if (pr.sys.streakLimitApplies) sink.add('DO-03', 'critical', k + P.do03, pe, k, length, P.do03, 0);
          else sink.add('DO-03', 'notice', k + P.do03, pe, k, length, P.do03, 2);
        } else if (clinicOn && length > P.streakMax && !bridged) {
          sink.add('C-STREAK', 'notice', k + P.streakMax, pe, k, length, P.streakMax, 0);
        }
        k = pe + 1;
      }
    }
    i = e + 1;
  }
}

// ───────────────────────── 組合 ─────────────────────────

/** 完整檢查 [from, to]。ot 有給的話，會寫入每天的加班分鐘數（涵蓋到的週期整段都會寫） */
export function analyzeRange(
  ctx: Ctx,
  pr: Profile,
  work: Uint8Array,
  leave: Uint8Array,
  from: number,
  to: number,
  sink: Sink,
  ot: Float64Array | null,
): void {
  if (pr.law) {
    const len = pr.sys.cycleWeeks * 7;
    for (let c = cycleStartOf(ctx.anchor, len, ctx.start + from) - ctx.start; c <= to; c += len) {
      analyzeCycle(ctx, pr, work, leave, c, sink, ot);
    }
  }
  for (let i = from; i <= to; i++) {
    analyzeDay(ctx, pr, work, leave, i, sink);
    analyzeGap(ctx, pr, work, i, sink);
  }
  analyzeStreaks(ctx, pr, work, leave, from, to, sink);
}

/** 只檢查「第 i 天多排或少排一診」會影響到的範圍：所在週期、當天、前後換班間隔、相鄰的連續區段 */
export function analyzeLocal(ctx: Ctx, pr: Profile, work: Uint8Array, leave: Uint8Array, i: number, sink: Sink): void {
  if (pr.law) {
    const len = pr.sys.cycleWeeks * 7;
    analyzeCycle(ctx, pr, work, leave, cycleStartOf(ctx.anchor, len, ctx.start + i) - ctx.start, sink, null);
  }
  analyzeDay(ctx, pr, work, leave, i, sink);
  analyzeGap(ctx, pr, work, i, sink);
  analyzeGap(ctx, pr, work, i + 1, sink);
  analyzeStreaks(ctx, pr, work, leave, i - 1, i + 1, sink);
}

// ───────────────────────── 月份範圍 ─────────────────────────

export interface MonthWindow {
  /** 時間軸涵蓋的第一天、最後一天（dayNumber） */
  from: number;
  to: number;
  /** 月初、月底（dayNumber） */
  ms: number;
  me: number;
}

const MARGIN_DAYS = 35;

/**
 * 檢查一個月需要讀多大範圍的班表：與這個月有交集的每個週期整段，前後再各多 5 週
 *（用來接上跨月的連續上班天數）。quarterStart 有給時，往前延伸到那一天（每三個月加班上限用）。
 */
export function monthWindow(config: ClinicConfig, ym: YM, quarterStart?: number): MonthWindow {
  const ms = dayNumber(`${ym}-01`);
  const y = +ym.slice(0, 4);
  const m = +ym.slice(5, 7);
  const me = dayNumber(m === 12 ? `${y + 1}-01-01` : `${y}-${m < 9 ? '0' : ''}${m + 1}-01`) - 1;
  const len = (HOUR_SYSTEMS[config.hourSystem] ?? HOUR_SYSTEMS.normal).cycleWeeks * 7;
  const anchor = cycleAnchor(config);
  let from = cycleStartOf(anchor, len, ms) - MARGIN_DAYS;
  if (quarterStart !== undefined) from = Math.min(from, cycleStartOf(anchor, len, quarterStart));
  const to = cycleStartOf(anchor, len, me) + len - 1 + MARGIN_DAYS;
  return { from, to, ms, me };
}

/**
 * 這個月屬於哪個「三個月」的加班結算期，回傳該期第一個月。
 * 法規是「以勞雇雙方約定之起迄日期認定」，系統沒有另外的欄位，
 * 所以用變形工時週期起算日（cycleStart）所在的月份當第一期的起點，每三個月一期。
 */
export function quarterStartMonth(config: ClinicConfig, ym: YM): YM {
  const idx = +ym.slice(0, 4) * 12 + (+ym.slice(5, 7) - 1);
  const cs = validISO(config.cycleStart) ? config.cycleStart : FALLBACK_CYCLE_START;
  const anchorIdx = +cs.slice(0, 4) * 12 + (+cs.slice(5, 7) - 1);
  const first = anchorIdx + Math.floor((idx - anchorIdx) / 3) * 3;
  const year = Math.floor(first / 12);
  const month = first - year * 12 + 1;
  return `${year}-${month < 10 ? '0' : ''}${month}`;
}

// ───────────────────────── 應休天數 ─────────────────────────

/**
 * 這個月的應休天數。monthlyOffDays 有填就用它；
 * 沒填 = 該月週六、週日的天數 ＋ 該月國定假日天數（不含政府補假日、投票日）。
 * 國定假日剛好落在週六、週日時兩邊都會算到，等於把應補的假一起算進來。
 */
export function offTargetOf(staff: Staff | undefined, ym: YM): number {
  if (!staff) return 0;
  if (typeof staff.monthlyOffDays === 'number' && Number.isFinite(staff.monthlyOffDays)) {
    return Math.max(0, staff.monthlyOffDays);
  }
  return autoOffTarget(ym);
}

const AUTO_OFF_CACHE = new Map<YM, number>();

export function autoOffTarget(ym: YM): number {
  const cached = AUTO_OFF_CACHE.get(ym);
  if (cached !== undefined) return cached;
  const first = dayNumber(`${ym}-01`);
  let count = 0;
  for (let d = first; isoFromDayNumber(d).slice(0, 7) === ym; d++) {
    const wd = weekdayOfDayNumber(d);
    if (wd === 0 || wd === 6) count++;
    if (holidayOn(isoFromDayNumber(d))) count++;
  }
  AUTO_OFF_CACHE.set(ym, count);
  return count;
}
