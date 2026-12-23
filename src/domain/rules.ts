/**
 * 規則檢查的對外入口：警示、工時統計、應休天數、候選人狀態。
 * 實際的檢查邏輯在 core.ts，這裡負責挑出落在當月的結果、合併成一則一則的警示，並寫成白話。
 */
import { configOn, dayNumber, holidayOn, sessionSpan, weekdayOf, ymOf } from './calendar';
import {
  analyzeLocal,
  analyzeRange,
  BIT,
  buildCtx,
  buildTimelines,
  cycleStartOf,
  monthWindow,
  offTargetOf,
  profileOf,
  quarterStartMonth,
  resolveParams,
  sessionShortage,
  Sink,
  type Ctx,
  type Finding,
  type Profile,
  type Timeline,
} from './core';
import { HOUR_SYSTEMS, LAW_CONSTANTS, OVERTIME_LIMITS, ROLE_LABEL, RULE_DEF_BY_ID } from './defaults';
import { offConflicts } from './leave';
import { pairSession } from './pairing';
import type {
  Alert,
  AppState,
  CandidateStatus,
  ISODate,
  Role,
  RuleId,
  SessionId,
  Severity,
  Staff,
  StaffStats,
  YM,
} from './types';
import { SESSION_IDS } from './types';

// ───────────────────────── 文字格式 ─────────────────────────

const WEEKDAY_CHAR = '日一二三四五六';

/** '2027-01-12' → '1/12（二）' */
function md(ctx: Ctx, i: number): string {
  const iso = ctx.iso[i];
  return `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}（${WEEKDAY_CHAR[ctx.weekday[i]]}）`;
}

/** 不帶星期的短日期，用在區間 '1/12–1/18' */
function shortDate(ctx: Ctx, i: number): string {
  const iso = ctx.iso[Math.min(ctx.n - 1, Math.max(0, i))];
  return `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}`;
}

const range = (ctx: Ctx, from: number, to: number): string => `${shortDate(ctx, from)}–${shortDate(ctx, to)}`;

/** 分鐘 → 小時字串，最多一位小數（6.5、7、10.3） */
function hrs(minutes: number): string {
  const h = Math.round((minutes / 60) * 10) / 10;
  return Number.isInteger(h) ? `${h}` : h.toFixed(1);
}

function clock(minutes: number): string {
  const m = ((minutes % 1440) + 1440) % 1440;
  const hh = Math.floor(m / 60);
  const mm = m % 60;
  return `${hh < 10 ? '0' : ''}${hh}:${mm < 10 ? '0' : ''}${mm}`;
}

const sessionName = (ctx: Ctx, id: SessionId): string => ctx.config.sessions[id]?.name ?? id;

const sessionNames = (ctx: Ctx, i: number, mask: number): string => ctx.mi[i][mask].ids.map((id) => sessionName(ctx, id)).join('、');

/** 相連成一段、總長剛好是 minutes 的那幾診（同一天可能還有別的診沒有連在一起） */
function linkedSessions(ctx: Ctx, i: number, mask: number, minutes: number): SessionId[] {
  let block: SessionId[] = [], from = 0, to = -Infinity;
  for (const id of ctx.mi[i][mask].ids) {
    const s = sessionSpan(configOn(ctx.config, ctx.iso[i]), id);
    if (s.start - to >= LAW_CONSTANTS.breakMinutes) { block = []; from = s.start; to = s.end; }
    block.push(id);
    to = Math.max(to, s.end);
    if (block.length > 1 && to - from === minutes) return block;
  }
  return ctx.mi[i][mask].ids;
}

const SEVERITY_RANK: Record<Severity, number> = { critical: 0, cost: 1, notice: 2 };

// ───────────────────────── 警示 ─────────────────────────

/** 同一人同一週只出一則的規則（以日為單位發生，依週合併） */
const WEEKLY_GROUPED = new Set<RuleId>(['C-LEAVE', 'C-DAILY', 'WH-01', 'OT-01', 'RS-01', 'RS-04', 'NF-02', 'HD-01']);

interface MonthScope {
  ctx: Ctx;
  tls: Map<string, Timeline>;
  ym: YM;
  /** 月初、月底的索引 */
  ms: number;
  me: number;
  /** 每三個月加班結算期第一天的索引；不檢查時為 -1 */
  qs: number;
  quarterLabel: string;
}

function openScope(state: AppState, ym: YM): MonthScope {
  const p = resolveParams(state.rules, state.config, 'alert');
  let qStartDay: number | undefined;
  let quarterLabel = '';
  if (p.consent) {
    const qym = quarterStartMonth(state.config, ym);
    qStartDay = dayNumber(`${qym}-01`);
    const firstMonth = +qym.slice(5, 7);
    const lastMonth = ((firstMonth + 1) % 12) + 1;
    quarterLabel = `${firstMonth} 月至 ${lastMonth} 月`;
  }
  const win = monthWindow(state.config, ym, qStartDay);
  const ctx = buildCtx(state, p, win.from, win.to);
  return {
    ctx,
    tls: buildTimelines(ctx),
    ym,
    ms: win.ms - win.from,
    me: win.me - win.from,
    qs: qStartDay === undefined ? -1 : qStartDay - win.from,
    quarterLabel,
  };
}

const weekStartIdx = (ctx: Ctx, i: number): number => cycleStartOf(ctx.anchor, 7, ctx.start + i) - ctx.start;

function makeAlert(
  ctx: Ctx,
  ruleId: RuleId,
  severity: Severity,
  staffId: string | null,
  dateIdx: number,
  sessionId: SessionId | null,
  scopeKey: string,
  message: string,
  suggestion: string | null,
): Alert {
  return {
    id: `${ruleId}:${staffId ?? '-'}:${scopeKey}`,
    ruleId,
    source: RULE_DEF_BY_ID[ruleId].source,
    severity,
    staffId,
    date: ctx.iso[dateIdx],
    sessionId,
    message,
    suggestion,
  };
}

const firstSession = (ctx: Ctx, i: number, mask: number): SessionId | null => ctx.mi[i]?.[mask]?.ids[0] ?? null;
const lastSession = (ctx: Ctx, i: number, mask: number): SessionId | null => {
  const ids = ctx.mi[i]?.[mask]?.ids ?? [];
  return ids.length ? ids[ids.length - 1] : null;
};

/** 這一段日子裡，有沒有「沒上班、但不算休息」的國定假日或特休 */
function hasNonRestDay(ctx: Ctx, tl: Timeline, from: number, to: number): boolean {
  for (let i = Math.max(0, from); i <= Math.min(ctx.n - 1, to); i++) {
    if (!tl.work[i] && (ctx.holidayNotRest[i] || (tl.leave[i] === 2 && ctx.openMask[i] !== 0))) return true;
  }
  return false;
}

/** 這段期間有沒有「平常會開診、但這個人沒上班」的國定假日 */
function hasFreeHoliday(ctx: Ctx, tl: Timeline, from: number, to: number): boolean {
  for (let i = Math.max(0, from); i <= Math.min(ctx.n - 1, to); i++) if (!tl.work[i] && ctx.holidayNotRest[i]) return true;
  return false;
}

/** 加班要兩層同意：診所層級（工會或勞資會議）和本人（勞基法第 32 條） */
const OT_CONSENT = '要先經工會或勞資會議同意加班，再經本人同意，並給加班費';

/** 把一個人的檢查結果寫成警示 */
function personAlerts(scope: MonthScope, pr: Profile, tl: Timeline, findings: Finding[], out: Alert[]): void {
  const { ctx, ms, me } = scope;
  const P = ctx.p;
  const name = pr.staff.name;
  const sid = pr.staff.id;
  const sys = pr.sys;
  const cycleLen = sys.cycleWeeks * 7;

  // 只留與本月有交集的；依規則與週合併
  const groups = new Map<string, Finding[]>();
  for (const f of findings) {
    if (f.end < ms || f.day > me) continue;
    const anchorDay = Math.max(f.day, ms);
    const key = WEEKLY_GROUPED.has(f.rule)
      ? `${f.rule}|${f.variant}|w${weekStartIdx(ctx, anchorDay)}`
      : `${f.rule}|${f.variant}|s${f.scope}`;
    const g = groups.get(key);
    if (g) g.push(f);
    else groups.set(key, [f]);
  }

  for (const g of groups.values()) {
    g.sort((x, y) => x.day - y.day);
    const f = g[0];
    const day = Math.max(f.day, ms);
    const more = g.length > 1 ? `（這週共 ${g.length} 天）` : '';
    const scopeKey = WEEKLY_GROUPED.has(f.rule)
      ? ctx.iso[Math.max(0, weekStartIdx(ctx, day))] + (f.variant ? `:${f.variant}` : '')
      : ctx.iso[Math.min(ctx.n - 1, Math.max(0, f.scope))] + (f.variant ? `:${f.variant}` : '');
    const severity = g.reduce<Severity>(
      (s, x) => (SEVERITY_RANK[x.severity] < SEVERITY_RANK[s] ? x.severity : s),
      f.severity,
    );
    const mask = tl.work[day];
    let message = '';
    let suggestion: string | null = null;
    let session: SessionId | null = null;

    switch (f.rule) {
      case 'C-LEAVE': {
        const kind = f.b === 2 ? '請特休' : '排休';
        message =
          g.length > 1
            ? `${name} ${md(ctx, day)}等 ${g.length} 天已${kind}，卻被排了班`
            : `${name} ${md(ctx, day)}已${kind}，卻排了${sessionNames(ctx, day, mask)}`;
        suggestion = '改排別人，或先和本人確認當天能不能上班。';
        session = firstSession(ctx, day, mask);
        break;
      }
      case 'C-DAILY':
        message = `${name} ${md(ctx, day)}排了 ${f.b} 診，超過每天 ${P.dailyMax} 診${more}`;
        suggestion = '把其中一診換給當天還有空的人。';
        session = lastSession(ctx, day, mask);
        break;
      case 'WH-01':
        message = `${name} ${md(ctx, day)}排了 ${hrs(f.b)} 小時，${f.variant === 1 ? `國定假日超過 ${OVERTIME_LIMITS.holidayExemptHours}` : `超過 ${sys.dailyNormal}`} 小時的 ${hrs(f.a)} 小時算加班${more}`;
        suggestion = '減少一診；要加班的話，' + OT_CONSENT + '。';
        session = lastSession(ctx, day, mask);
        break;
      case 'OT-01':
        message = `${name} ${md(ctx, day)}排了 ${hrs(f.b)} 小時，超過單日上限 ${hrs(P.ot01)} 小時${more}`;
        suggestion = `一定要減診：正常工時加上加班，一天不得超過 ${hrs(P.ot01)} 小時。`;
        session = lastSession(ctx, day, mask);
        break;
      case 'RS-01': {
        const prev = tl.work[day - 1];
        const prevLast = lastSession(ctx, day - 1, prev);
        const first = firstSession(ctx, day, mask);
        const detail =
          `${md(ctx, day - 1)}${prevLast ? sessionName(ctx, prevLast) : ''} ${clock(ctx.mi[day - 1][prev].last)} 下班，` +
          `${md(ctx, day)}${first ? sessionName(ctx, first) : ''} ${clock(ctx.mi[day][mask].first)} 上班，中間只休 ${hrs(f.b)} 小時`;
        if (f.variant === 1) {
          message = `${name} ${detail}。班次沒有更換，勞基法第 34 條不適用，但休息時間偏短${more}`;
          suggestion = `建議留足 ${hrs(P.rs01)} 小時，把其中一診換給別人。`;
        } else {
          message = `${name} ${detail}，換班至少要休 ${hrs(P.rs01)} 小時${more}`;
          suggestion = '這是輪班人員換班的規定。把前一天最後一診或當天第一診換給別人。';
        }
        session = first;
        break;
      }
      case 'RS-04': {
        const linked = linkedSessions(ctx, day, mask, f.a);
        message = `${name} ${md(ctx, day)}${linked.map((id) => sessionName(ctx, id)).join('、')}相連，連續工作 ${hrs(f.a)} 小時，中間沒有 30 分鐘休息${more}`;
        suggestion = '中間要另外排 30 分鐘休息，沒有排就違反勞基法第 35 條；或把其中一診換給別人。';
        session = linked.at(-1) ?? lastSession(ctx, day, mask);
        break;
      }
      case 'NF-02':
        message = `${name} 在妊娠或哺乳期間，${md(ctx, day)}${sessionNames(ctx, day, mask)}會碰到晚上 10 點到早上 6 點，不得排班${more}`;
        suggestion = '改排別人，或換到不碰到這個時段的診。';
        session = lastSession(ctx, day, mask);
        break;
      case 'HD-01': {
        const holiday = holidayOn(ctx.iso[day])?.name ?? '國定假日';
        message =
          g.length > 1
            ? `${name} ${md(ctx, day)}${holiday}等 ${g.length} 天國定假日上班`
            : `${name} ${md(ctx, day)}${holiday}上班`;
        suggestion = '國定假日上班要先徵得本人同意，當天工資加倍；或事先和本人約定，把這天和另一個工作日對調。';
        session = firstSession(ctx, day, mask);
        break;
      }
      case 'WH-02': {
        const week = range(ctx, f.scope, f.scope + 6);
        if (f.variant === 0) {
          message = `${name} ${week} 這週工時超過 ${sys.weeklyCap} 小時，${md(ctx, day)}起多出的 ${hrs(f.a)} 小時算加班`;
        } else {
          const c0 = cycleStartOf(ctx.anchor, cycleLen, ctx.start + f.scope) - ctx.start;
          message = `${name} 在 ${range(ctx, c0, c0 + cycleLen - 1)} 這個 ${sys.cycleWeeks} 週週期的正常工時超過 ${sys.cycleNormal} 小時，${md(ctx, day)}起多出的 ${hrs(f.a)} 小時算加班`;
        }
        suggestion = '減少排班；要加班的話，' + OT_CONSENT + '。';
        session = firstSession(ctx, day, mask);
        break;
      }
      case 'DO-01': {
        const span = f.b * 7;
        const period = range(ctx, f.scope, f.scope + span - 1);
        const note = hasNonRestDay(ctx, tl, f.scope, f.scope + span - 1) ? '（特休不能抵例假）' : '';
        message =
          f.b === 1
            ? `${name} ${period} 這一週沒有任何一天休息，少了例假${note}`
            : `${name} ${period} 這兩週休不到 2 天，少了例假${note}`;
        suggestion = '例假不能上班（天災、事變除外）。請在這段期間排出休息日，把班換給別人。';
        session = firstSession(ctx, day, mask);
        break;
      }
      case 'DO-01B': {
        const c0 = cycleStartOf(ctx.anchor, cycleLen, ctx.start + f.scope) - ctx.start;
        const holiday = hasFreeHoliday(ctx, tl, sys.cycleWeeks === 1 ? f.scope : c0, sys.cycleWeeks === 1 ? f.scope + 6 : c0 + cycleLen - 1);
        const onlyHoliday = holiday && sys.cycleWeeks === 1 && f.b >= sys.restDaysPerCycle;
        const count = holiday ? '可能算' : '算';
        const which = f.b > 1 ? `${md(ctx, day)}等 ${f.b} 天` : md(ctx, day);
        message =
          sys.cycleWeeks === 1
            ? `${name} ${range(ctx, f.scope, f.scope + 6)} 這週${onlyHoliday ? '只有國定假日沒上班' : holiday ? '除了國定假日，只另外休 1 天' : '只休 1 天'}，${which}${count}休息日出勤（${hrs(f.a)} 小時）`
            : `${name} 在 ${range(ctx, c0, c0 + cycleLen - 1)} 這個 ${sys.cycleWeeks} 週週期${holiday ? '扣掉國定假日' : ''}休不到 ${sys.restDaysPerCycle} 天，${which}${count}休息日出勤（${hrs(f.a)} 小時）`;
        suggestion = onlyHoliday
          ? '這週要再排 1 天休。不排的話，要和本人約定國定假日那天就是例假，並且另外補假，否則是沒有給例假，違法。'
          : holiday
            ? `國定假日那天如果本來就是本人的例假或休息日，另外排 1 天補假就好，不算休息日出勤。不是的話，${OT_CONSENT}，這 ${hrs(f.a)} 小時全部計入每月加班上限。`
            : `可以排，但${OT_CONSENT}，這 ${hrs(f.a)} 小時全部計入每月加班上限；不想加班就改排別人。`;
        session = firstSession(ctx, day, mask);
        break;
      }
      case 'DO-03': {
        const total = f.a;
        const period = range(ctx, f.scope, f.end);
        if (f.variant === 0) {
          message =
            f.day >= ms
              ? `${name} ${md(ctx, day)}連續上班第 ${P.do03 + 1} 天（${shortDate(ctx, f.scope)} 起，共連 ${total} 天），超過連續 ${P.do03} 天的上限`
              : `${name} ${shortDate(ctx, f.scope)} 起已連續上班 ${total} 天（到 ${shortDate(ctx, f.end)}），超過連續 ${P.do03} 天的上限`;
          suggestion = `在 ${period} 之間排 1 天休。`;
        } else if (f.variant === 1) {
          message = `${name} ${period} 連續 ${total} 個工作日沒有休息，中間的特休也算工作日，超過連續 ${P.do03} 天的上限`;
          suggestion = `在 ${period} 之間，特休以外再排 1 天休。`;
        } else if (f.variant === 3) {
          message = `${name} ${period} 連續 ${total} 個工作日沒有休息，中間的國定假日也算工作日`;
          suggestion = `國定假日那天如果本來就是本人的例假或休息日，就不算連續，另外補假即可。不是的話已超過連續 ${P.do03} 天的上限，要在這段期間再排 1 天休。`;
        } else {
          message = `${name} ${period} 連續上班 ${total} 天。4 週變形工時沒有連續 ${P.do03} 天的明文上限，但請留意過勞`;
          suggestion = '建議中間排 1 天休。';
        }
        session = firstSession(ctx, day, mask);
        break;
      }
      case 'C-STREAK': {
        const total = f.a;
        message =
          f.day >= ms
            ? `${name} ${md(ctx, day)}連續上班第 ${P.streakMax + 1} 天（${shortDate(ctx, f.scope)} 起${total > P.streakMax + 1 ? `，共連 ${total} 天` : ''}）`
            : `${name} ${shortDate(ctx, f.scope)} 起已連續上班 ${total} 天（到 ${shortDate(ctx, f.end)}）`;
        suggestion = `診所設定最多連續 ${P.streakMax} 天。在 ${range(ctx, f.scope, f.end)} 之間排 1 天休。`;
        session = firstSession(ctx, day, mask);
        break;
      }
      default:
        continue;
    }
    out.push(makeAlert(ctx, f.rule, severity, sid, day, session, scopeKey, message, suggestion));
  }
}

/** 每月、每三個月加班上限與預警 */
function overtimeAlerts(scope: MonthScope, pr: Profile, ot: Float64Array, out: Alert[]): void {
  const { ctx, ms, me, ym, qs } = scope;
  const P = ctx.p;
  const name = pr.staff.name;
  let total = 0;
  let overDay = -1;
  let warnDay = -1;
  for (let i = ms; i <= me; i++) {
    if (!ot[i]) continue;
    total += ot[i];
    if (overDay < 0 && total > P.otMonth) overDay = i;
    if (warnDay < 0 && total >= P.otWarn) warnDay = i;
  }
  if (total <= 0) return;
  if (overDay >= 0) {
    out.push(
      makeAlert(
        ctx,
        'OT-02',
        'critical',
        pr.staff.id,
        overDay,
        null,
        ym,
        `${name} 本月加班累計 ${hrs(total)} 小時，${md(ctx, overDay)}起超過每月上限 ${hrs(P.otMonth)} 小時`,
        `${shortDate(ctx, overDay)} 之後不能再排加班或休息日出勤，請減診或改排別人。`,
      ),
    );
  } else if (warnDay >= 0 && P.on['C-OTWARN']) {
    out.push(
      makeAlert(
        ctx,
        'C-OTWARN',
        'notice',
        pr.staff.id,
        warnDay,
        null,
        ym,
        `${name} 本月加班累計 ${hrs(total)} 小時，已到預警線 ${hrs(P.otWarn)} 小時（法定上限 ${hrs(P.otMonth)} 小時）`,
        '這個月接下來盡量不要再排加班。',
      ),
    );
  }
  if (P.consent && qs >= 0) {
    let sum = 0;
    for (let i = Math.max(0, qs); i < ms; i++) sum += ot[i];
    let day = -1;
    for (let i = ms; i <= me; i++) {
      if (!ot[i]) continue;
      sum += ot[i];
      if (day < 0 && sum > P.otQuarter) day = i;
    }
    if (day >= 0) {
      out.push(
        makeAlert(
          ctx,
          'OT-03',
          'critical',
          pr.staff.id,
          day,
          null,
          ym,
          `${name} ${scope.quarterLabel}加班累計 ${hrs(sum)} 小時，${md(ctx, day)}起超過每三個月上限 ${hrs(P.otQuarter)} 小時`,
          '這一期剩下的日子不能再排加班或休息日出勤。',
        ),
      );
    }
  }
}

const HOURS_FAMILY = new Set<RuleId>(['WH-01', 'WH-02', 'DO-01', 'DO-01B', 'DO-03']);
const findingKey = (f: Finding): string => `${f.rule}|${f.scope}|${f.variant}`;

/**
 * PT-01：部分工時人員不適用變形工時。
 * 系統直接改用一般工時檢查這個人；只有當「改用一般工時」讓本月多出提醒（或變得更嚴重）時，
 * 才補一則說明，讓主管知道為什麼同樣的班別人沒事、這位卻被提醒。
 */
function partTimeAlert(scope: MonthScope, pr: Profile, tl: Timeline, normalFindings: Finding[], out: Alert[]): void {
  const { ctx, ms, me, ym } = scope;
  if (!ctx.p.on['PT-01'] || !pr.staff.partTime || !pr.law) return;
  const clinicSys = HOUR_SYSTEMS[ctx.config.hourSystem];
  if (!clinicSys || clinicSys.id === 'normal') return;
  const sink = new Sink(true);
  analyzeRange(ctx, profileOf(pr.staff, ctx.config, clinicSys), tl.work, tl.leave, ms, me, sink, null);
  const under = new Map<string, Finding>();
  for (const f of sink.list ?? []) under.set(findingKey(f), f);
  let count = 0;
  let first = -1;
  for (const f of normalFindings) {
    if (!HOURS_FAMILY.has(f.rule) || f.end < ms || f.day > me) continue;
    const other = under.get(findingKey(f));
    if (other && SEVERITY_RANK[other.severity] <= SEVERITY_RANK[f.severity] && other.a >= f.a) continue;
    count++;
    const day = Math.max(f.day, ms);
    if (first < 0 || day < first) first = day;
  }
  if (count === 0) return;
  out.push(
    makeAlert(
      ctx,
      'PT-01',
      'notice',
      pr.staff.id,
      first,
      null,
      ym,
      `${pr.staff.name} 是部分工時人員，不能適用${clinicSys.label}，已改用一般工時（每日 8 小時、每週 40 小時、每 7 天休 2 天）檢查，所以會比其他人多出提醒`,
      '部分工時人員的班請照一般工時安排。',
    ),
  );
}

/** 整個月休不到應休天數。國定假日落在週六日時，差的通常就是還沒排的補假 */
function offTargetAlert(scope: MonthScope, pr: Profile, tl: Timeline, out: Alert[]): void {
  const { ctx, ms, me, ym } = scope;
  if (!ctx.p.on['C-OFFMIN'] || !pr.law) return;
  let off = 0;
  let last = -1;
  const weekendHolidays: string[] = [];
  for (let i = ms; i <= me; i++) {
    if (tl.work[i]) last = i;
    else if (tl.leave[i] !== 2) off++;
    const wd = weekdayOf(ctx.iso[i]);
    if ((wd === 0 || wd === 6) && holidayOn(ctx.iso[i])) weekendHolidays.push(md(ctx, i));
  }
  const target = offTargetOf(pr.staff, ym);
  if (last < 0 || off >= target) return;
  const why = pr.staff.monthlyOffDays === null && weekendHolidays.length
    ? `${weekendHolidays.join('、')}國定假日在週六日，要另外補假，應休天數已經算進去。`
    : '';
  out.push(makeAlert(ctx, 'C-OFFMIN', 'notice', pr.staff.id, last, null, ym,
    `${pr.staff.name} 這個月休 ${off} 天，少於應休 ${target} 天`,
    `${why}這個月再排 ${target - off} 天休，或和本人約好補在別的月份。`));
}

/** 人力缺額：每一診的助理、櫃檯夠不夠 */
function staffingAlerts(scope: MonthScope, out: Alert[]): void {
  const { ctx, ms, me, tls } = scope;
  const P = ctx.p;
  if (!P.on['C-ASSIST'] && !P.on['C-RECEPTION']) return;
  const staff = ctx.state.staff;
  const monthMinutes = new Map<string, number>();
  const minutesOfStaff = (id: string): number => {
    let v = monthMinutes.get(id);
    if (v === undefined) {
      v = 0;
      const tl = tls.get(id);
      if (tl) for (let i = ms; i <= me; i++) v += ctx.mi[i][tl.work[i]].minutes;
      monthMinutes.set(id, v);
    }
    return v;
  };
  const sinkA = new Sink(false);
  const sinkB = new Sink(false);
  /** 可以直接加排、不會多出任何提醒的人 */
  const freeStaff = (role: Role, i: number, bit: number): Staff[] => {
    const list: Staff[] = [];
    for (const s of staff) {
      if (!s.active || s.role !== role) continue;
      const tl = tls.get(s.id);
      if (!tl || tl.leave[i] || tl.work[i] & bit) continue;
      const pr = profileOf(s, ctx.config);
      sinkA.reset();
      analyzeLocal(ctx, pr, tl.work, tl.leave, i, sinkA);
      const old = tl.work[i];
      tl.work[i] = old | bit;
      sinkB.reset();
      analyzeLocal(ctx, pr, tl.work, tl.leave, i, sinkB);
      tl.work[i] = old;
      const clean =
        sinkB.crit <= sinkA.crit && sinkB.cost <= sinkA.cost && sinkB.note <= sinkA.note && sinkB.ot <= sinkA.ot;
      if (clean) list.push(s);
    }
    return list.sort((x, y) => minutesOfStaff(x.id) - minutesOfStaff(y.id));
  };
  const suggest = (role: 'assistant' | 'reception', i: number, bit: number): string => {
    const free = freeStaff(role, i, bit).slice(0, 3);
    if (free.length) return `可以加排：${free.map((s) => s.name).join('、')}。`;
    const floaters = freeStaff('floater', i, bit).slice(0, 2);
    if (floaters.length) return `${ROLE_LABEL[role]}都排滿或排休了，可以請${floaters.map((s) => s.name).join('、')}支援。`;
    return `當天沒有能直接加排的${ROLE_LABEL[role]}（排休、已排滿或會違反工時規定）。可以和排休的同仁協調，或減少這一診的看診醫師。`;
  };
  const schedule = ctx.state.schedule;
  for (let i = ms; i <= me; i++) {
    if (!ctx.hasKey[i] || !ctx.openMask[i]) continue;
    const plan = schedule[ctx.iso[i]];
    for (const sidKey of SESSION_IDS) {
      const bit = BIT[sidKey];
      if (!(ctx.openMask[i] & bit)) continue;
      const sh = sessionShortage(P, plan[sidKey], ctx.known);
      const label = `${md(ctx, i)}${sessionName(ctx, sidKey)}`;
      if (sh.shortAssistants > 0 && P.on['C-ASSIST']) {
        out.push(
          makeAlert(
            ctx,
            'C-ASSIST',
            'critical',
            null,
            i,
            sidKey,
            `${ctx.iso[i]}:${sidKey}`,
            `${label}缺 ${sh.shortAssistants} 位跟診助理（${sh.doctors} 位醫師需要 ${sh.needAssistants} 位，已排 ${sh.needAssistants - sh.shortAssistants} 位）`,
            suggest('assistant', i, bit),
          ),
        );
      }
      if (sh.shortReceptionists > 0 && P.on['C-RECEPTION']) {
        out.push(
          makeAlert(
            ctx,
            'C-RECEPTION',
            'critical',
            null,
            i,
            sidKey,
            `${ctx.iso[i]}:${sidKey}`,
            `${label}缺 ${sh.shortReceptionists} 位櫃檯（${sh.doctors} 位醫師看診需要 ${sh.needReceptionists} 位，已排 ${sh.needReceptionists - sh.shortReceptionists} 位）`,
            suggest('reception', i, bit),
          ),
        );
      }
    }
  }
}

/**
 * 搭配模式：跟診的人和醫師設定為不搭配。
 * 只說「和搭配設定不符」，不寫原因；這份設定是主管自己的，班表和警示上不解釋。
 */
function pairAlerts(scope: MonthScope, out: Alert[]): void {
  const { ctx, ms, me } = scope;
  const P = ctx.p;
  if (!P.pairing || !P.on['C-PAIR']) return;
  const staff = new Map(ctx.state.staff.map((s) => [s.id, s]));
  const schedule = ctx.state.schedule;
  for (let i = ms; i <= me; i++) {
    if (!ctx.hasKey[i] || !ctx.openMask[i]) continue;
    const plan = schedule[ctx.iso[i]];
    for (const sid of SESSION_IDS) {
      if (!(ctx.openMask[i] & BIT[sid])) continue;
      for (const row of pairSession(plan[sid], staff, P.assist).rows) {
        for (const h of row.helpers) {
          if (h.pref !== 'no') continue;
          out.push(
            makeAlert(
              ctx,
              'C-PAIR',
              'critical',
              h.id,
              i,
              sid,
              `${ctx.iso[i]}:${sid}:${row.doctorId}`,
              `${md(ctx, i)}${sessionName(ctx, sid)}：${staff.get(row.doctorId)?.name ?? row.doctorId} 的跟診排了 ${staff.get(h.id)?.name ?? h.id}，和搭配設定不符`,
              '點這一診換一位跟診的人。要改搭配設定，到「設定」點這位醫師。',
            ),
          );
        }
      }
    }
  }
}

/** 單獨一診就超過 4 小時：這是看診時間的設定問題，換人也解決不了，所以整間診所只出一則提醒 */
function longSessionAlerts(scope: MonthScope, out: Alert[]): void {
  const { ctx, ms, me, tls, ym } = scope;
  for (const sid of SESSION_IDS) {
    const bit = BIT[sid];
    let first = -1;
    for (const s of ctx.state.staff) {
      if (!s.underLaborLaw) continue;
      const tl = tls.get(s.id);
      if (!tl) continue;
      for (let i = ms; i <= (first < 0 ? me : first - 1); i++) {
        if (tl.work[i] & bit && ctx.mi[i][bit].longSingle & bit) {
          first = i;
          break;
        }
      }
    }
    if (first < 0) continue;
    const def = configOn(ctx.config, ctx.iso[first]).sessions[sid];
    out.push(
      makeAlert(
        ctx,
        'RS-04',
        'notice',
        null,
        first,
        sid,
        `${ym}:${sid}`,
        `${def.name}（${def.start}–${def.end}）一診就 ${hrs(ctx.mi[first][bit].minutes)} 小時。連續工作 4 小時，至少要休息 30 分鐘`,
        '這一診中間要輪流排 30 分鐘休息，沒有排就違反勞基法第 35 條；或調整看診時間。',
      ),
    );
  }
}

function offCapAlerts(scope: MonthScope, out: Alert[]): void {
  const { ctx, ym } = scope;
  if (!ctx.p.on['C-OFFCAP']) return;
  const nameOf = new Map(ctx.state.staff.map((s) => [s.id, s.name]));
  for (const c of offConflicts(ctx.state, ym)) {
    const i = dayNumber(c.date) - ctx.start;
    const over = c.staffIds.length - ctx.p.offCap;
    out.push(
      makeAlert(
        ctx,
        'C-OFFCAP',
        'notice',
        null,
        i,
        null,
        `${c.date}:${c.role}`,
        `${md(ctx, i)}有 ${c.staffIds.length} 位${ROLE_LABEL[c.role]}排休（${c.staffIds.map((id) => nameOf.get(id) ?? id).join('、')}），超過同一天最多 ${ctx.p.offCap} 位`,
        `請其中 ${over} 位改期，或先確認當天人力夠不夠。`,
      ),
    );
  }
}

/**
 * 檢查一個月的班表，回傳警示。
 * - 排序：嚴重度（違法或缺人 → 要付加班費 → 提醒），再依日期。
 * - id 穩定：同一個狀況重算後 id 不變。
 * - 跨月的週會把相鄰月份的班表一起算，但警示只出在「發生日」所在的月份。
 * - 還沒排的日子（班表沒有那一天）不算缺額，也不算違規。
 */
export function evaluateMonth(state: AppState, ym: YM): Alert[] {
  const scope = openScope(state, ym);
  const { ctx, tls, ms, me, qs } = scope;
  const out: Alert[] = [];

  staffingAlerts(scope, out);
  pairAlerts(scope, out);
  offCapAlerts(scope, out);
  longSessionAlerts(scope, out);

  const order = new Map<string, number>();
  ctx.state.staff.forEach((s, idx) => order.set(s.id, idx));
  const from = qs >= 0 ? Math.min(Math.max(0, qs), ms) : ms;
  for (const s of ctx.state.staff) {
    const tl = tls.get(s.id);
    if (!tl) continue;
    const pr = profileOf(s, ctx.config);
    const sink = new Sink(true);
    const ot = pr.law ? new Float64Array(ctx.n) : null;
    analyzeRange(ctx, pr, tl.work, tl.leave, from, me, sink, ot);
    const findings = sink.list ?? [];
    personAlerts(scope, pr, tl, findings, out);
    if (ot) overtimeAlerts(scope, pr, ot, out);
    partTimeAlert(scope, pr, tl, findings, out);
    offTargetAlert(scope, pr, tl, out);
  }

  const sessionRank = (id: SessionId | null): number => (id === null ? 9 : SESSION_IDS.indexOf(id));
  return out.sort(
    (x, y) =>
      SEVERITY_RANK[x.severity] - SEVERITY_RANK[y.severity] ||
      (x.date < y.date ? -1 : x.date > y.date ? 1 : 0) ||
      sessionRank(x.sessionId) - sessionRank(y.sessionId) ||
      (order.get(x.staffId ?? '') ?? -1) - (order.get(y.staffId ?? '') ?? -1) ||
      (x.id < y.id ? -1 : x.id > y.id ? 1 : 0),
  );
}

// ───────────────────────── 統計 ─────────────────────────

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** 這個月的應休天數（見 core.ts 的 offTargetOf） */
export function offTarget(state: AppState, staffId: string, ym: YM): number {
  return offTargetOf(
    state.staff.find((s) => s.id === staffId),
    ym,
  );
}

/**
 * 全體在職人員，加上這個月有上班的已停用人員的診數、工時、休假統計。
 * - 工時依各診實際起訖時間。醫師與不適用勞基法的人照樣統計，但加班時數為 0。
 * - offDays：這個月沒上班的天數，扣掉特休。還沒排的日子也算在裡面。
 * - weeks：與這個月有交集的每一週（依每週起算日），時數含落在相鄰月份的那幾天。
 */
export function staffStats(state: AppState, ym: YM): StaffStats[] {
  const scope = openScope(state, ym);
  const { ctx, tls, ms, me } = scope;
  const out: StaffStats[] = [];
  const sink = new Sink(false);
  for (const s of state.staff) {
    const tl = tls.get(s.id);
    if (!tl) continue;
    const pr = profileOf(s, ctx.config);
    let sessions = 0;
    let minutes = 0;
    let workDays = 0;
    let annualDays = 0;
    let holidayWorkDays = 0;
    let eveningSessions = 0;
    for (let i = ms; i <= me; i++) {
      const m = tl.work[i];
      if (m) {
        sessions += ctx.mi[i][m].count;
        minutes += ctx.mi[i][m].minutes;
        workDays++;
        if (ctx.holiday[i]) holidayWorkDays++;
        if (m & BIT.e) eveningSessions++;
      } else if (tl.leave[i] === 2 && ctx.openMask[i]) {
        annualDays++;
      }
    }
    if (!s.active && !sessions) continue;
    let overtime = 0;
    if (pr.law) {
      const ot = new Float64Array(ctx.n);
      sink.reset();
      analyzeRange(ctx, pr, tl.work, tl.leave, ms, me, sink, ot);
      for (let i = ms; i <= me; i++) overtime += ot[i];
    }
    // 最長連續上班：與本月有交集的區段，天數含相鄰月份
    let longest = 0;
    for (let i = ms; i <= me; i++) {
      if (!tl.work[i]) continue;
      let a = i;
      while (a > 0 && tl.work[a - 1]) a--;
      let b = i;
      while (b + 1 < ctx.n && tl.work[b + 1]) b++;
      longest = Math.max(longest, b - a + 1);
      i = b;
    }
    const weeks: StaffStats['weeks'] = [];
    for (let w = weekStartIdx(ctx, ms); w <= me; w += 7) {
      let wm = 0;
      for (let i = Math.max(0, w); i <= Math.min(ctx.n - 1, w + 6); i++) wm += ctx.mi[i][tl.work[i]].minutes;
      weeks.push({ start: ctx.iso[Math.max(0, w)], end: ctx.iso[Math.min(ctx.n - 1, w + 6)], hours: round2(wm / 60) });
    }
    out.push({
      staffId: s.id,
      sessions,
      hours: round2(minutes / 60),
      workDays,
      overtimeHours: round2(overtime / 60),
      offDays: me - ms + 1 - workDays - annualDays,
      offTarget: offTargetOf(s, ym),
      annualDays,
      holidayWorkDays,
      longestStreak: longest,
      eveningSessions,
      weeks,
    });
  }
  return out;
}

// ───────────────────────── 候選人狀態 ─────────────────────────

const LEVEL_RANK: Record<CandidateStatus['level'], number> = { ok: 0, warn: 1, blocked: 2 };

function reasonText(ctx: Ctx, pr: Profile, f: Finding, i: number, had: boolean): string {
  const P = ctx.p;
  switch (f.rule) {
    case 'C-DAILY':
      return had ? `當天排了 ${f.b} 診` : `今天已 ${f.b - 1} 診`;
    case 'C-STREAK':
      return f.end === i ? `連續第 ${f.a} 天` : `會連續上班 ${f.a} 天`;
    case 'DO-03':
      if (f.variant === 1) return `含特休連續 ${f.a} 個工作日，超過 ${P.do03} 天上限`;
      if (f.variant === 3) return `含國定假日連續 ${f.a} 個工作日`;
      if (f.variant === 2) return `連續上班 ${f.a} 天`;
      return `${f.end === i ? `連續第 ${f.a} 天` : `連續上班 ${f.a} 天`}，超過 ${P.do03} 天上限`;
    case 'DO-01':
      return f.b === 1 ? '這週會沒有例假' : '這兩週例假不足';
    case 'DO-01B':
      return '休息日出勤，要給加班費';
    case 'WH-01':
      return `當天超過 ${f.variant === 1 ? OVERTIME_LIMITS.holidayExemptHours : pr.sys.dailyNormal} 小時，算加班`;
    case 'WH-02':
      return '超過正常工時，算加班';
    case 'OT-01':
      return `單日超過 ${hrs(P.ot01)} 小時`;
    case 'RS-01':
      return f.day === i ? `距離前一天下班不到 ${hrs(P.rs01)} 小時` : `距離隔天上班不到 ${hrs(P.rs01)} 小時`;
    case 'RS-04':
      return '連續工作超過 4 小時沒休息';
    case 'NF-02':
      return '晚上 10 點後不得排班';
    case 'HD-01':
      return '國定假日，工資加倍';
    default:
      return RULE_DEF_BY_ID[f.rule].title;
  }
}

/**
 * 把某個職務的每位在職人員放進這一診，會怎麼樣。
 * - 作法：比較「沒有這一診」與「有這一診」兩種情況，多出來或變嚴重的狀況就是理由。
 *   所以已經在這一診的人，看到的是這一診目前造成的狀況。
 * - blocked：排休、特休、休診，或會違法；warn：可以排但會多出提醒或加班費；ok：可直接排。
 * - 排序：ok 在前，同一級工時少的在前。
 */
export function candidateStatus(state: AppState, date: ISODate, sessionId: SessionId, role: Role): CandidateStatus[] {
  const ym = ymOf(date);
  const scope = openScope(state, ym);
  const { ctx, tls, ms, me } = scope;
  const P = ctx.p;
  const i = dayNumber(date) - ctx.start;
  const bit = BIT[sessionId];
  const isOpen = (ctx.openMask[i] & bit) !== 0;
  const before = new Sink(true);
  const after = new Sink(true);
  const month = new Sink(false);
  const rows: { status: CandidateStatus; order: number }[] = [];

  state.staff.forEach((s, order) => {
    if (!s.active || s.role !== role) return;
    const tl = tls.get(s.id);
    if (!tl) return;
    const pr = profileOf(s, ctx.config);
    let minutes = 0;
    for (let k = ms; k <= me; k++) minutes += ctx.mi[k][tl.work[k]].minutes;
    const status: CandidateStatus = { staffId: s.id, level: 'ok', reasons: [], monthHours: round2(minutes / 60) };
    const raise = (level: CandidateStatus['level'], reason: string): void => {
      if (LEVEL_RANK[level] > LEVEL_RANK[status.level]) status.level = level;
      if (!status.reasons.includes(reason)) status.reasons.push(reason);
    };
    rows.push({ status, order });
    if (!isOpen) {
      raise('blocked', '這一診休診');
      return;
    }
    if (tl.leave[i]) raise('blocked', tl.leave[i] === 2 ? '特休' : '排休');

    const old = tl.work[i];
    const had = (old & bit) !== 0;
    tl.work[i] = old & ~bit;
    before.reset();
    analyzeLocal(ctx, pr, tl.work, tl.leave, i, before);
    let baseOt = 0;
    if (pr.law) {
      const ot = new Float64Array(ctx.n);
      month.reset();
      analyzeRange(ctx, pr, tl.work, tl.leave, ms, me, month, ot);
      for (let k = ms; k <= me; k++) baseOt += ot[k];
    }
    tl.work[i] = old | bit;
    after.reset();
    analyzeLocal(ctx, pr, tl.work, tl.leave, i, after);
    tl.work[i] = old;

    const prior = new Map<string, Finding>();
    for (const f of before.list ?? []) prior.set(findingKey(f), f);
    const fresh = (after.list ?? [])
      .filter((f) => {
        if (f.rule === 'C-LEAVE') return false;
        const p0 = prior.get(findingKey(f));
        return !p0 || SEVERITY_RANK[f.severity] < SEVERITY_RANK[p0.severity] || f.a > p0.a;
      })
      .sort((x, y) => SEVERITY_RANK[x.severity] - SEVERITY_RANK[y.severity]);
    for (const f of fresh) raise(f.severity === 'critical' ? 'blocked' : 'warn', reasonText(ctx, pr, f, i, had));

    const added = after.ot - before.ot;
    if (pr.law && added > 0) {
      const total = baseOt + added;
      if (total > P.otMonth) raise('blocked', `本月加班會超過 ${hrs(P.otMonth)} 小時上限`);
      else if (P.on['C-OTWARN'] && total >= P.otWarn) raise('warn', `本月加班累計 ${hrs(total)} 小時`);
    }
  });

  rows.sort(
    (x, y) =>
      LEVEL_RANK[x.status.level] - LEVEL_RANK[y.status.level] ||
      x.status.monthHours - y.status.monthHours ||
      x.order - y.order,
  );
  return rows.map((r) => r.status);
}
