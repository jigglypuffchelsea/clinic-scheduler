/**
 * 預設資料與規則的靜態說明。
 * 法定數值的依據見 docs/勞基法規則依據.md；這裡的數字改動前請先對照該文件。
 */
import type {
  AppState,
  ClinicConfig,
  DoctorSlot,
  HourSystem,
  Role,
  RuleDef,
  RuleId,
  RuleSettings,
  SessionId,
  Staff,
  Weekday,
} from './types';

// ───────────────────────── 工時制度常數表 ─────────────────────────

export interface HourSystemDef {
  id: HourSystem;
  label: string;
  /** 一個週期有幾週；一般工時 = 1 */
  cycleWeeks: 1 | 2 | 4 | 8;
  /** 每日正常工時上限（小時），超過就是加班（WH-01） */
  dailyNormal: number;
  /** 單週工時上限（小時），超過就是加班（WH-02）；4 週變形沒有單週上限 */
  weeklyCap: number | null;
  /** 一個週期的正常工時總量（小時），超過就是加班（WH-02） */
  cycleNormal: number;
  /** 例假：每 everyWeeks 週至少 days 天（DO-01，違反即違法） */
  mandatoryRest: { everyWeeks: 1 | 2; days: number };
  /** 一個週期內「例假＋休息日」至少幾天；不足的部分視為休息日出勤（DO-01B） */
  restDaysPerCycle: number;
  /** 施行細則第 22 條之 3「不得連續工作逾 6 日」是否適用（4 週變形不在列舉範圍） */
  streakLimitApplies: boolean;
  /** 法條 */
  article: string;
}

export const HOUR_SYSTEMS: Record<HourSystem, HourSystemDef> = {
  normal: {
    id: 'normal',
    label: '一般工時',
    cycleWeeks: 1,
    dailyNormal: 8,
    weeklyCap: 40,
    cycleNormal: 40,
    mandatoryRest: { everyWeeks: 1, days: 1 },
    restDaysPerCycle: 2,
    streakLimitApplies: true,
    article: '勞基法第 30 條第 1 項、第 36 條第 1 項',
  },
  w2: {
    id: 'w2',
    label: '2 週變形工時',
    cycleWeeks: 2,
    dailyNormal: 10,
    weeklyCap: 48,
    cycleNormal: 80,
    mandatoryRest: { everyWeeks: 1, days: 1 },
    restDaysPerCycle: 4,
    streakLimitApplies: true,
    article: '勞基法第 30 條第 2 項、第 36 條第 2 項第 1 款',
  },
  w4: {
    id: 'w4',
    label: '4 週變形工時',
    cycleWeeks: 4,
    dailyNormal: 10,
    weeklyCap: null,
    cycleNormal: 160,
    mandatoryRest: { everyWeeks: 2, days: 2 },
    restDaysPerCycle: 8,
    streakLimitApplies: false,
    article: '勞基法第 30 條之 1、第 36 條第 2 項第 3 款',
  },
  w8: {
    id: 'w8',
    label: '8 週變形工時',
    cycleWeeks: 8,
    dailyNormal: 8,
    weeklyCap: 48,
    cycleNormal: 320,
    mandatoryRest: { everyWeeks: 1, days: 1 },
    restDaysPerCycle: 16,
    streakLimitApplies: true,
    article: '勞基法第 30 條第 3 項、第 36 條第 2 項第 2 款',
  },
};

/** 加班上限（勞基法第 32 條第 2 項）。與工時制度無關，只看是否已經工會或勞資會議同意 */
export const OVERTIME_LIMITS = {
  /** 每月加班上限（小時） */
  monthly: 46,
  /** 經同意後的每月上限 */
  monthlyWithConsent: 54,
  /** 經同意後，每三個月的上限 */
  quarterWithConsent: 138,
  /** 國定假日出勤，這個時數以內不計入加班上限 */
  holidayExemptHours: 8,
} as const;

/** 其他寫死的法定數值 */
export const LAW_CONSTANTS = {
  /** 連續工作滿幾分鐘要休息（勞基法第 35 條） */
  continuousWorkMinutes: 240,
  /** 至少休息幾分鐘；兩診間隔不到這個數字，視為連續工作 */
  breakMinutes: 30,
  /** 妊娠或哺乳期間不得工作的時段：22:00 至翌日 06:00（勞基法第 49 條） */
  nightStartMinutes: 22 * 60,
  nightEndMinutes: 6 * 60,
  /** 單日上限、換班間隔、連續工作日的法定值；使用者只能調得更嚴 */
  dailyTotalMax: 12,
  shiftGapMin: 11,
  streakMax: 6,
} as const;

// ───────────────────────── 規則說明 ─────────────────────────

const LAW = 'https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030001&flno=';
const LAW_RULES = 'https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=N0030002&flno=';
const HANDBOOK =
  'https://www.mol.gov.tw/media/dhrbetlk/114%E5%B9%B4%E5%B7%A5%E6%99%82%E5%88%B6%E5%BA%A6%E5%8F%8A%E5%BD%88%E6%80%A7%E6%8E%AA%E6%96%BD%E6%89%8B%E5%86%8A-2025.pdf?mediaDL=true';

export const RULE_DEFS: RuleDef[] = [
  // ── 診所自訂 ──
  {
    id: 'C-ASSIST',
    source: 'clinic',
    severity: 'critical',
    title: '跟診助理人數',
    description: '每位看診醫師要配幾位跟診助理；排不夠就列為缺額。',
    article: null,
    url: null,
    defaultValue: 1,
    unit: '位／每位醫師',
    range: { min: 0, max: 3, step: 0.5 },
    canDisable: true,
  },
  {
    id: 'C-RECEPTION',
    source: 'clinic',
    severity: 'critical',
    title: '櫃檯人數',
    description: '同一診看診醫師超過這個數字，就要 2 位櫃檯；只要有醫師看診，至少 1 位櫃檯。',
    article: null,
    url: null,
    defaultValue: 2,
    unit: '位醫師',
    range: { min: 0, max: 10, step: 1 },
    canDisable: true,
  },
  {
    id: 'C-PAIR',
    source: 'clinic',
    severity: 'critical',
    title: '醫師和跟診助理的搭配',
    description: '跟診的人和這位醫師設定為不搭配時提醒。自動排班不會這樣排，手動調整時才會出現。',
    article: null,
    url: null,
    defaultValue: null,
    unit: null,
    range: null,
    canDisable: true,
  },
  {
    id: 'C-DAILY',
    source: 'clinic',
    severity: 'notice',
    title: '每天最多幾診',
    description: '助理、櫃檯、流動人員一天最多排幾診，超過就提醒。',
    article: null,
    url: null,
    defaultValue: 2,
    unit: '診',
    range: { min: 1, max: 3, step: 1 },
    canDisable: true,
  },
  {
    id: 'C-STREAK',
    source: 'clinic',
    severity: 'notice',
    title: '最多連續上班幾天',
    description: '助理、櫃檯、流動人員實際連續上班超過這個天數就提醒。法定上限是 6 天，這裡只能設得更嚴。',
    article: null,
    url: null,
    defaultValue: 5,
    unit: '天',
    range: { min: 1, max: 6, step: 1 },
    canDisable: true,
  },
  {
    id: 'C-LEAVE',
    source: 'clinic',
    severity: 'critical',
    title: '排到已排休的人',
    description: '把已經排休或請特休的人排進班表時提醒。所有人員（含醫師）都會檢查。',
    article: null,
    url: null,
    defaultValue: null,
    unit: null,
    range: null,
    canDisable: true,
  },
  {
    id: 'C-OFFCAP',
    source: 'clinic',
    severity: 'notice',
    title: '同一天最多幾人排休',
    description: '同一天、同一職務排休（含特休）的人數超過這個數字就提醒，避免當天人力不夠。',
    article: null,
    url: null,
    defaultValue: 2,
    unit: '人',
    range: { min: 1, max: 10, step: 1 },
    canDisable: true,
  },
  {
    id: 'C-OFFMIN',
    source: 'clinic',
    severity: 'notice',
    title: '少於應休天數',
    description: '整個月的休假少於應休天數就提醒。自動算的應休天數是週六日加國定假日；國定假日落在週六日時，補假也一起算進去。',
    article: null,
    url: null,
    defaultValue: null,
    unit: null,
    range: null,
    canDisable: true,
  },
  {
    id: 'C-OTWARN',
    source: 'clinic',
    severity: 'notice',
    title: '加班時數預警',
    description: '單月加班累計到這個時數就先提醒，還沒到法定上限。',
    article: null,
    url: null,
    defaultValue: 36,
    unit: '小時',
    range: { min: 1, max: 54, step: 1 },
    canDisable: true,
  },
  // ── 勞基法 ──
  {
    id: 'WH-01',
    source: 'law',
    severity: 'cost',
    title: '單日正常工時',
    description:
      '一天的正常工時上限：一般工時與 8 週變形是 8 小時，2 週與 4 週變形是 10 小時。超過的部分算加班，要給加班費。數值跟著工時制度走，不能直接改。',
    article: '勞基法第 30 條、第 30 條之 1、第 24 條',
    url: `${LAW}30`,
    defaultValue: null,
    unit: '小時',
    range: null,
    canDisable: true,
  },
  {
    id: 'WH-02',
    source: 'law',
    severity: 'cost',
    title: '單週或週期正常工時',
    description:
      '一般工時每週 40 小時；2 週變形每週不超過 48、2 週合計 80；4 週變形 4 週合計 160；8 週變形每週不超過 48、8 週合計 320。超過的部分算加班。數值跟著工時制度走。',
    article: '勞基法第 30 條、第 30 條之 1',
    url: `${LAW}30`,
    defaultValue: null,
    unit: '小時',
    range: null,
    canDisable: true,
  },
  {
    id: 'OT-01',
    source: 'law',
    severity: 'critical',
    title: '單日工時上限',
    description: '正常工時加上加班，一天不得超過 12 小時。可以設得更嚴，不能放寬。',
    article: '勞基法第 32 條第 2 項',
    url: `${LAW}32`,
    defaultValue: 12,
    unit: '小時',
    range: { min: 8, max: 12, step: 0.5 },
    canDisable: false,
  },
  {
    id: 'OT-02',
    source: 'law',
    severity: 'critical',
    title: '每月加班上限',
    description:
      '加班一個月不得超過 46 小時；經工會或勞資會議同意後是 54 小時。休息日上班的時數全部算進去；國定假日上班 8 小時以內不算。',
    article: '勞基法第 32 條第 2 項、第 36 條第 3 項',
    url: `${LAW}32`,
    defaultValue: null,
    unit: '小時',
    range: null,
    canDisable: false,
  },
  {
    id: 'OT-03',
    source: 'law',
    severity: 'critical',
    title: '每三個月加班上限',
    description: '已同意把每月加班上限放寬到 54 小時的診所，每三個月合計不得超過 138 小時。沒有放寬就不會檢查這一條。',
    article: '勞基法第 32 條第 2 項但書、施行細則第 22 條',
    url: `${LAW}32`,
    defaultValue: null,
    unit: '小時',
    range: null,
    canDisable: false,
  },
  {
    id: 'RS-01',
    source: 'law',
    severity: 'critical',
    title: '換班休息間隔',
    description: '輪班換班時，前一天下班到隔天上班至少要連續休息 11 小時。可以設得更長，不能縮短。',
    article: '勞基法第 34 條第 2 項',
    url: `${LAW}34`,
    defaultValue: 11,
    unit: '小時',
    range: { min: 11, max: 16, step: 0.5 },
    canDisable: false,
  },
  {
    id: 'RS-04',
    source: 'law',
    severity: 'critical',
    title: '連續工作 4 小時要休息',
    description: '連續工作 4 小時，至少要休息 30 分鐘。兩診之間隔不到 30 分鐘，視為連續工作。',
    article: '勞基法第 35 條',
    url: `${LAW}35`,
    defaultValue: null,
    unit: null,
    range: null,
    canDisable: false,
  },
  {
    id: 'DO-01',
    source: 'law',
    severity: 'critical',
    title: '例假',
    description:
      '每 7 天至少要有 1 天例假，例假不能上班（4 週變形是每 2 週至少 2 天）。特休不能抵例假；國定假日剛好是例假時，要另外補假。數值跟著工時制度走。',
    article: '勞基法第 36 條、第 40 條',
    url: `${LAW}36`,
    defaultValue: null,
    unit: '天',
    range: null,
    canDisable: false,
  },
  {
    id: 'DO-01B',
    source: 'law',
    severity: 'cost',
    title: '休息日出勤',
    description: '每 7 天除了例假，還要有 1 天休息日。休息日可以上班，但要先經工會或勞資會議、還有本人同意、給休息日加班費，時數全部計入每月加班上限。',
    article: '勞基法第 24 條第 2 項、第 36 條第 3 項',
    url: `${LAW}24`,
    defaultValue: null,
    unit: null,
    range: null,
    canDisable: true,
  },
  {
    id: 'DO-03',
    source: 'law',
    severity: 'critical',
    title: '連續工作日上限',
    description:
      '不得連續工作超過 6 天，中間的特休也算工作日。可以設得更嚴。中間夾國定假日時，要看那天是不是本人的例假或休息日，列為提醒；4 週變形沒有這個上限，也列為提醒。',
    article: '勞基法施行細則第 22 條之 3',
    url: `${LAW_RULES}22-3`,
    defaultValue: 6,
    unit: '天',
    range: { min: 1, max: 6, step: 1 },
    canDisable: false,
  },
  {
    id: 'HD-01',
    source: 'law',
    severity: 'cost',
    title: '國定假日出勤',
    description: '國定假日上班要先徵得本人同意，當天工資加倍；也可以事先約定和另一個工作日對調。',
    article: '勞基法第 37 條、第 39 條',
    url: `${LAW}39`,
    defaultValue: null,
    unit: null,
    range: null,
    canDisable: true,
  },
  {
    id: 'NF-02',
    source: 'law',
    severity: 'critical',
    title: '妊娠或哺乳期間夜間工作',
    description: '妊娠或哺乳期間的同仁，晚上 10 點到隔天早上 6 點不得排班。',
    article: '勞基法第 49 條第 5 項',
    url: `${LAW}49`,
    defaultValue: null,
    unit: null,
    range: null,
    canDisable: false,
  },
  {
    id: 'PT-01',
    source: 'law',
    severity: 'notice',
    title: '部分工時不適用變形工時',
    description:
      '部分工時人員不能適用 2、4、8 週變形工時。系統會自動改用一般工時（每日 8、每週 40 小時、每 7 天 2 天休）檢查這位同仁；只有當這樣檢查的結果比診所的變形工時更嚴、多出提醒時，才會出現這一則說明。關掉這條只是不顯示說明，檢查方式不變。',
    article: '勞動部《工時制度及彈性措施手冊》（114 年版）',
    url: HANDBOOK,
    defaultValue: null,
    unit: null,
    range: null,
    canDisable: true,
  },
];

export const RULE_DEF_BY_ID: Record<RuleId, RuleDef> = Object.fromEntries(RULE_DEFS.map((d) => [d.id, d])) as Record<
  RuleId,
  RuleDef
>;

/** 全部規則開啟、門檻用預設值 */
export function defaultRules(): RuleSettings {
  const out = {} as RuleSettings;
  for (const def of RULE_DEFS) out[def.id] = { enabled: true, value: def.defaultValue };
  return out;
}

export const ROLE_LABEL: Record<Role, string> = {
  doctor: '醫師',
  assistant: '跟診助理',
  reception: '櫃檯',
  floater: '流動',
};

export const HOUR_SYSTEM_LABEL: Record<HourSystem, string> = {
  normal: HOUR_SYSTEMS.normal.label,
  w2: HOUR_SYSTEMS.w2.label,
  w4: HOUR_SYSTEMS.w4.label,
  w8: HOUR_SYSTEMS.w8.label,
};

// ───────────────────────── 預設資料（沿用舊版） ─────────────────────────

function makeStaff(prefix: string, label: string, role: Role, count: number, underLaborLaw: boolean): Staff[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}${i + 1}`,
    name: `${label} ${String.fromCharCode(65 + i)}`,
    role,
    active: true,
    underLaborLaw,
    partTime: false,
    nightRestricted: false,
    monthlyOffDays: null,
  }));
}

const every = (n: number): DoctorSlot => ({ staffId: `d${n}`, weeks: 'every' });
/** 醫師 G（d7）只在當月第 1、3、5 個該星期幾看診 */
const G_ODD: DoctorSlot = { staffId: 'd7', weeks: 'odd' };

function defaultDoctorPattern(): Record<Weekday, Record<SessionId, DoctorSlot[]>> {
  return {
    0: { m: [], a: [], e: [] },
    1: { m: [every(1), every(2)], a: [every(1), every(3), every(4)], e: [every(1), every(3), every(5), every(8)] },
    2: { m: [every(6), G_ODD], a: [every(6), every(5), G_ODD], e: [every(6), every(5), G_ODD, every(9)] },
    3: { m: [every(3)], a: [every(3), every(5)], e: [every(5), every(4)] },
    4: { m: [every(2), G_ODD], a: [every(2), G_ODD, every(5)], e: [every(2), G_ODD, every(5)] },
    5: { m: [every(4)], a: [every(1), every(2)], e: [every(1), every(2), every(9)] },
    6: { m: [every(8)], a: [every(8)], e: [] },
  };
}

function defaultConfig(): ClinicConfig {
  return {
    sessions: {
      m: { id: 'm', name: '早診', short: '早', start: '09:30', end: '12:30' },
      a: { id: 'a', name: '午診', short: '午', start: '14:00', end: '17:30' },
      e: { id: 'e', name: '晚診', short: '晚', start: '18:00', end: '21:30' },
    },
    openSessions: {
      0: [],
      1: ['m', 'a', 'e'],
      2: ['m', 'a', 'e'],
      3: ['m', 'a', 'e'],
      4: ['m', 'a', 'e'],
      5: ['m', 'a', 'e'],
      6: ['m', 'a'],
    },
    closedOnHolidays: true,
    dayOverrides: {},
    doctorPattern: defaultDoctorPattern(),
    hourSystem: 'normal',
    cycleStart: '2027-01-04',
    weekStart: 1,
    overtimeConsent: false,
  };
}

/** 第一次開啟時的資料：舊版的人員與固定門診，班表與排休是空的 */
export function defaultState(): AppState {
  return {
    schemaVersion: 2,
    staff: [
      ...makeStaff('d', '醫師', 'doctor', 9, false),
      ...makeStaff('a', '助理', 'assistant', 7, true),
      ...makeStaff('r', '櫃檯', 'reception', 4, true),
      { ...makeStaff('f', '流動', 'floater', 1, true)[0], name: '流動' },
    ],
    config: defaultConfig(),
    rules: defaultRules(),
    schedule: {},
    leaves: {},
  };
}
