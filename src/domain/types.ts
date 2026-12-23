/**
 * 排班系統的共用型別。
 * domain/ 底下全部是純函式：不碰 DOM、不碰 localStorage、不發任何網路請求。
 */

/** 'YYYY-MM-DD'，一律用當地日期，不經過時區換算 */
export type ISODate = string;
/** 'YYYY-MM' */
export type YM = string;
/** 0 = 週日 … 6 = 週六 */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type SessionId = 'm' | 'a' | 'e';
export const SESSION_IDS: readonly SessionId[] = ['m', 'a', 'e'];

export type Role = 'doctor' | 'assistant' | 'reception' | 'floater';

/** 一般工時、2 週變形、4 週變形、8 週變形 */
export type HourSystem = 'normal' | 'w2' | 'w4' | 'w8';

export interface Staff {
  /** 短代碼，會寫進排休連結，不放任何個資 */
  id: string;
  name: string;
  role: Role;
  active: boolean;
  /** 是否適用勞基法。診所受僱醫師預設 false（住院醫師例外） */
  underLaborLaw: boolean;
  /** 部分工時：不得適用變形工時，一律用一般工時檢查 */
  partTime: boolean;
  /** 妊娠或哺乳期間：22:00 至 06:00 不得排班 */
  nightRestricted: boolean;
  /** 每月應休天數；null = 依行事曆自動計算 */
  monthlyOffDays: number | null;
  /**
   * 只有醫師會有：和跟診助理的搭配。key = 助理代碼；fixed = 固定搭配、no = 不搭配，沒列出來的 = 可以。
   * 只在 config.pairing 打開時有作用。這是內部設定，不寫進排休連結，也不印在班表上。
   */
  pairing?: Record<string, PairPref>;
}

export type PairPref = 'fixed' | 'no';

export interface SessionDef {
  id: SessionId;
  /** 早診 */
  name: string;
  /** 早 */
  short: string;
  /** 'HH:MM' */
  start: string;
  /** 'HH:MM' */
  end: string;
}

export interface DoctorSlot {
  staffId: string;
  /** 每週；當月第 1、3、5 個（odd）或第 2、4 個（even）星期幾；真正隔週，分兩組（altA / altB），跨月也不會連兩週 */
  weeks: 'every' | 'odd' | 'even' | 'altA' | 'altB';
}

/** 改過的門診設定。到 until（含）為止的日子，照這一份算 */
export interface ConfigEra {
  until: ISODate;
  sessions: Record<SessionId, SessionDef>;
  openSessions: Record<Weekday, SessionId[]>;
  closedOnHolidays: boolean;
}

export interface ClinicConfig {
  sessions: Record<SessionId, SessionDef>;
  /** 每個星期幾開哪些診 */
  openSessions: Record<Weekday, SessionId[]>;
  /** 國定假日（observed=false 者）預設休診 */
  closedOnHolidays: boolean;
  /** 單日覆寫：該日實際開哪些診，[] = 全天休診。優先於 openSessions 與 closedOnHolidays */
  dayOverrides: Record<ISODate, SessionId[]>;
  /** 固定醫師門診 */
  doctorPattern: Record<Weekday, Record<SessionId, DoctorSlot[]>>;
  hourSystem: HourSystem;
  /** 變形工時週期起算日 */
  cycleStart: ISODate;
  /** 每週起算日 */
  weekStart: 0 | 1;
  /** 已經工會或勞資會議同意，單月加班上限放寬到 54、每三個月 138 */
  overtimeConsent: boolean;
  /** 以前的門診設定，依 until 由早到晚。沒改過就沒有 */
  history?: ConfigEra[];
  /** 醫師固定搭配跟診助理：班表一組一組顯示，自動排班照每位醫師的搭配設定排。沒寫 = 關 */
  pairing?: boolean;
}

export interface Assignment {
  doctors: string[];
  assistants: string[];
  receptionists: string[];
  floaters: string[];
  /** 鎖定後，重新自動排班不會動這一診 */
  locked?: boolean;
  /**
   * 醫師代碼 → 跟診的人（助理或流動）。只有搭配模式會寫：自動排班排出來的，和主管自己指定的。
   * 「誰上班」仍以上面四份名單為準；這裡對不上名單的會被忽略，沒寫到的由 pairing.ts 推算。
   */
  pairs?: Record<string, string[]>;
}

export type DayPlan = Record<SessionId, Assignment>;

/** off = 排休（計入應休天數）；annual = 特休（不計入應休天數） */
export type LeaveKind = 'off' | 'annual';

export interface LeaveRequest {
  staffId: string;
  ym: YM;
  days: Record<ISODate, LeaveKind>;
  note: string;
  /** ISO 時間字串；同一人同月多次回傳時，取最新一筆 */
  submittedAt: string;
}

/** critical = 違法或人力不足；cost = 可以排，但要付加班費／加倍工資；notice = 提醒 */
export type Severity = 'critical' | 'cost' | 'notice';
export type RuleSource = 'law' | 'clinic';

export type RuleId =
  // 診所自訂
  | 'C-ASSIST' // 每位醫師配幾位跟診助理
  | 'C-RECEPTION' // 看診醫師超過幾位，要兩位櫃檯
  | 'C-PAIR' // 醫師和跟診助理的搭配（只在搭配模式檢查）
  | 'C-DAILY' // 每人每天最多幾診
  | 'C-STREAK' // 最多連續上班幾天
  | 'C-LEAVE' // 排到已經排休的人
  | 'C-OFFCAP' // 同一天同職務最多幾人排休
  | 'C-OFFMIN' // 整個月休不到應休天數
  | 'C-OTWARN' // 單月加班達幾小時就預警
  // 勞基法
  | 'WH-01' // 單日正常工時
  | 'WH-02' // 單週或週期正常工時
  | 'OT-01' // 單日含加班上限
  | 'OT-02' // 單月加班上限
  | 'OT-03' // 每三個月加班上限（需同意）
  | 'RS-01' // 更換班次間隔
  | 'RS-04' // 連續工作 4 小時休息 30 分鐘
  | 'DO-01' // 例假／例假加休息日的數量
  | 'DO-01B' // 休息日出勤
  | 'DO-03' // 不得連續工作逾 6 日
  | 'HD-01' // 國定假日出勤
  | 'NF-02' // 妊娠或哺乳期間夜間工作
  | 'PT-01'; // 部分工時不得適用變形工時

export interface RuleSetting {
  enabled: boolean;
  /** 沒有門檻的規則為 null */
  value: number | null;
}

export type RuleSettings = Record<RuleId, RuleSetting>;

/** 規則的靜態說明，設定頁與警示面板共用 */
export interface RuleDef {
  id: RuleId;
  source: RuleSource;
  severity: Severity;
  title: string;
  /** 白話說明，一句話 */
  description: string;
  /** 法條，例如「勞基法第 32 條第 2 項」；診所規則為 null */
  article: string | null;
  url: string | null;
  defaultValue: number | null;
  unit: string | null;
  /** 可調範圍；null = 不可調 */
  range: { min: number; max: number; step: number } | null;
  /** 違法等級的法定規則不能關閉，只能調得更嚴 */
  canDisable: boolean;
}

export interface Alert {
  /** 穩定 id，同一狀況重算後不變 */
  id: string;
  ruleId: RuleId;
  source: RuleSource;
  severity: Severity;
  staffId: string | null;
  /** 主要發生日，點警示時跳去這一天 */
  date: ISODate;
  sessionId: SessionId | null;
  /** 一句話：誰、哪裡、超過多少 */
  message: string;
  /** 下一步怎麼做；沒有就 null */
  suggestion: string | null;
}

export interface StaffStats {
  staffId: string;
  sessions: number;
  /** 依各診實際起訖時間加總 */
  hours: number;
  workDays: number;
  overtimeHours: number;
  /** 休診日 + 沒排班的日子（不含特休） */
  offDays: number;
  /** 應休天數 */
  offTarget: number;
  annualDays: number;
  holidayWorkDays: number;
  longestStreak: number;
  eveningSessions: number;
  /** 與這個月有交集的每一週 */
  weeks: { start: ISODate; end: ISODate; hours: number }[];
}

export interface AppState {
  /** 2 = 加了醫師和跟診助理的搭配。1 的資料照樣讀得進來 */
  schemaVersion: 2;
  staff: Staff[];
  config: ClinicConfig;
  rules: RuleSettings;
  /** 只有真的排過的日子才會有 key；沒有 key = 還沒排 */
  schedule: Record<ISODate, DayPlan>;
  /** key = `${ym}:${staffId}` */
  leaves: Record<string, LeaveRequest>;
}

export interface Holiday {
  date: ISODate;
  name: string;
  /** true = 政府機關補假日，只當參考，不自動視為國定假日 */
  observed: boolean;
}

/** 寫進員工排休連結的內容，刻意精簡：不含班表、不含別人的排休 */
export interface LeaveForm {
  v: 1;
  ym: YM;
  /** 最晚回傳日；沒設就 null */
  deadline: ISODate | null;
  staff: LeaveFormStaff[];
  /** 休診的日期（幾號） */
  closed: number[];
  holidays: { d: number; name: string }[];
  /** 平均每個上班日的預估工時 */
  dayHours: number;
  maxStreak: number;
  weekStart: 0 | 1;
}

export interface LeaveFormStaff {
  id: string;
  name: string;
  role: Role;
  /** 本月應休總天數 */
  offTotal: number;
  /** 月初以前已經連續上班幾天（上個月班表已知時） */
  carryStreak: number;
}

export interface LeaveAnalysis {
  offTotal: number;
  /** 休診日自動算休 */
  closedOff: number;
  /** 員工要自己選的天數 = max(0, offTotal - closedOff) */
  toPick: number;
  /** 已選排休 */
  picked: number;
  /** toPick - picked；負數 = 選超過 */
  remaining: number;
  annual: number;
  workDays: number;
  estimatedHours: number;
  longestStreak: number;
  /** 連續上班超過上限的區段 */
  longStreaks: { start: ISODate; end: ISODate; days: number }[];
  /** 完整落在本月、卻一天都沒休的週 */
  weeksWithoutOff: { start: ISODate; end: ISODate }[];
  /** 給員工看的白話提醒，依重要性排序 */
  messages: { tone: 'ok' | 'warn' | 'error'; text: string }[];
  canSubmit: boolean;
}

export interface AutoScheduleResult {
  days: Record<ISODate, DayPlan>;
  /** 排不滿的位置 */
  shortages: { date: ISODate; sessionId: SessionId; role: 'assistant' | 'reception'; missing: number }[];
  /** 因為人力不足而沒辦法讓所有人都休到的人與原因，白話 */
  notes: string[];
}

export interface CandidateStatus {
  staffId: string;
  /** ok = 可直接排；warn = 可以排但會觸發提醒；blocked = 會違法或撞到排休 */
  level: 'ok' | 'warn' | 'blocked';
  /** 短理由，例如「今天已 2 診」「排休」「連續第 6 天」 */
  reasons: string[];
  /** 這個月目前的工時，用來排序 */
  monthHours: number;
}
