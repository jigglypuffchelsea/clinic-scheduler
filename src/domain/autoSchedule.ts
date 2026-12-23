/**
 * 自動排班。
 *
 * 流程：
 * 1. 依固定門診帶入醫師（請假的醫師不排）；鎖定的診次原樣保留。
 * 2. 助理、櫃檯各自排：先依序填滿每個位置，再針對填不滿的位置試著挪動別人的班，
 *    最後用固定次數的隨機微調（模擬退火）把工時、晚診、週末排得更平均，並減少中間空一段與只上一診的日子。
 * 3. 還是缺人的位置才動用流動人員。
 * 4. 用 evaluateMonth 再驗一次，萬一有自己造成的違法警示就把那個班拿掉，寧可留缺額。
 *
 * 硬限制直接呼叫 core.ts 的檢查函式（與警示同一套）：多排這一診之後，只要多出任何警示
 *（排休、每日診數、連續天數、超過正常工時、每 7 日 2 天休、換班 11 小時、夜間限制…）就不排。
 * 國定假日出勤例外：診所既然決定那天開診，就需要有人上班。
 *
 * 不讀時間、不用 Math.random：同樣的資料加同樣的 seed，結果一定相同。
 */
import { altWeekOf, dayNumber, monthDates, nthWeekdayOfMonth, openSessionsOn, weekdayOf, ymOf } from './calendar';
import {
  analyzeLocal,
  BIT,
  buildCtx,
  buildTimelines,
  monthWindow,
  offTargetOf,
  profileOf,
  resolveParams,
  sessionNeed,
  sessionShortage,
  Sink,
  type Ctx,
  type Profile,
} from './core';
import { ROLE_LABEL } from './defaults';
import { leaveKey } from './leave';
import { pairSession, pairsToStore, prefOf } from './pairing';
import { evaluateMonth } from './rules';
import type { AppState, Assignment, AutoScheduleResult, DayPlan, ISODate, RuleId, SessionId, Staff, YM } from './types';
import { SESSION_IDS } from './types';

// ───────────────────────── 軟目標的權重 ─────────────────────────
// 數字越大越優先。順序：補滿缺額（不參與交換，永遠優先）→ 應休天數 → 工時平均 → 晚診與週末平均
// → 同一天兩診相連 → 不要只上一診。
// 「平均」類的項目算的是每個人與全組平均的差距（Σx²/w − (Σx)²/Σw），所以只看分配得均不均，
// 不會因為總量多寡而偏好少排人。

/** 每超過應休天數上限 1 天（平方） */
const W_OFF = 1000;
/** 工時（小時）平方 */
const W_HOURS = 1;
/** 填位置階段先把工時權重調低，讓「同一天兩診相連」優先成形，之後微調階段再用完整權重拉平 */
const W_HOURS_SEED = 0.05;
/** 晚診數平方 */
const W_EVENING = 6;
/** 週末上班天數平方 */
const W_WEEKEND = 8;
/** 上班天數平方：同樣的工時，不要有人要多跑好幾天 */
const W_DAYS = 0.5;
/** 同一天兩診中間空一診 */
const W_SPLIT = 10;
/** 當天只上一診（當天開兩診以上才算） */
const W_SINGLE = 3;

/** 隨機微調的次數上限與每個位置的次數 */
const ITER_PER_SEAT = 260;
const ITER_MAX = 90000;
const ITER_MIN = 6000;
/** 挪動別人的班來補缺額時，最多試算幾次 */
const CHAIN_BUDGET = 40000;
/** 請流動頂班的嘗試次數上限 */
const HANDOVER_BUDGET = 30000;
/** 位置狀態：-1 還沒人，-2 已由流動補上 */
const SEAT_EMPTY = -1;
const SEAT_FLOATER = -2;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const blank = (): Assignment => ({ doctors: [], assistants: [], receptionists: [], floaters: [] });

const cloneAssignment = (a: Assignment): Assignment => ({
  doctors: [...(a.doctors ?? [])],
  assistants: [...(a.assistants ?? [])],
  receptionists: [...(a.receptionists ?? [])],
  floaters: [...(a.floaters ?? [])],
  ...(a.locked ? { locked: true } : {}),
  ...(a.pairs ? { pairs: Object.fromEntries(Object.entries(a.pairs).map(([d, list]) => [d, [...list]])) } : {}),
});

const WEEKDAY_CHAR = '日一二三四五六';
const mdOf = (iso: ISODate): string => `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}（${WEEKDAY_CHAR[weekdayOf(iso)]}）`;

// ───────────────────────── 單一職務的排班 ─────────────────────────

interface Person {
  staff: Staff;
  pr: Profile;
  work: Uint8Array;
  leave: Uint8Array;
  /** 以下都是本月的累計 */
  minutes: number;
  evenings: number;
  weekendDays: number;
  days: number;
  /** 中間空一診、只上一診的扣分合計 */
  pen: number;
  /** 最多可以上幾天班，才休得到應休天數 */
  cap: number;
  /** 可上班天數的比例（平均為 1），用來讓請長假的人不必跟別人排一樣多 */
  weight: number;
}

interface Slot {
  /** 時間軸索引 */
  i: number;
  sid: SessionId;
  bit: number;
  /** 每個位置排的人（people 的索引），-1 = 還沒人 */
  seats: number[];
  /** 以下三項只有搭配模式的助理位置才有 */
  /** 每個位置是哪位醫師的（和 seats 一一對應） */
  docs?: string[];
  /** 每個位置不能排的人（people 的索引為 1 的不排）；沒有限制的位置是 null */
  bans?: (Uint8Array | null)[];
  /** 已經先排好的固定搭配（people 的索引）。不在 seats 裡，後面的步驟不會去動 */
  held?: number[];
}

class RoleSolver {
  readonly people: Person[];
  readonly slots: Slot[];
  private readonly ctx: Ctx;
  private readonly rng: () => number;
  private readonly ms: number;
  private readonly me: number;
  private readonly daySlots: number[][];
  private readonly seatRefs: [number, number][] = [];
  private readonly penTable: Float64Array[];
  private readonly sinkA = new Sink(false);
  private readonly sinkB = new Sink(false);
  private hoursWeight = W_HOURS;
  private budget = CHAIN_BUDGET;
  /** 全組合計，用來算「與平均的差距」 */
  private sumMinutes = 0;
  private sumEvenings = 0;
  private sumWeekend = 0;
  private sumDays = 0;
  private readonly totalWeight: number;

  constructor(ctx: Ctx, ms: number, me: number, people: Person[], slots: Slot[], rng: () => number) {
    this.ctx = ctx;
    this.ms = ms;
    this.me = me;
    this.people = people;
    this.slots = slots;
    this.rng = rng;
    this.daySlots = Array.from({ length: me - ms + 1 }, () => []);
    slots.forEach((slot, si) => {
      this.daySlots[slot.i - ms].push(si);
      slot.seats.forEach((_, k) => this.seatRefs.push([si, k]));
    });
    // 扣分表：[當天開的診][這個人上的診]
    this.penTable = [];
    const order = ctx.mi[ms]; // 只看診別先後，不看時間
    for (let open = 0; open < 8; open++) {
      const row = new Float64Array(8);
      const openIds = order[open].ids;
      for (let mask = 1; mask < 8; mask++) {
        const ids = order[mask].ids;
        if (ids.length === 1) {
          row[mask] = openIds.length >= 2 ? W_SINGLE : 0;
          continue;
        }
        let gaps = 0;
        for (let k = 0; k + 1 < ids.length; k++) {
          const a = openIds.indexOf(ids[k]);
          const b = openIds.indexOf(ids[k + 1]);
          if (a >= 0 && b >= 0 && b - a > 1) gaps++;
        }
        row[mask] = gaps * W_SPLIT;
      }
      this.penTable.push(row);
    }
    let weight = 0;
    for (const p of people) {
      this.recount(p);
      weight += p.weight;
      this.sumMinutes += p.minutes;
      this.sumEvenings += p.evenings;
      this.sumWeekend += p.weekendDays;
      this.sumDays += p.days;
    }
    this.totalWeight = weight || 1;
  }

  private recount(p: Person): void {
    const { ctx } = this;
    p.minutes = 0;
    p.evenings = 0;
    p.weekendDays = 0;
    p.days = 0;
    p.pen = 0;
    for (let i = this.ms; i <= this.me; i++) {
      const m = p.work[i];
      if (!m) continue;
      p.minutes += ctx.mi[i][m].minutes;
      if (m & BIT.e) p.evenings++;
      p.days++;
      if (ctx.weekday[i] === 0 || ctx.weekday[i] === 6) p.weekendDays++;
      p.pen += this.penTable[ctx.openMask[i]][m];
    }
  }

  private add(p: Person, i: number, bit: number): void {
    const { ctx } = this;
    const old = p.work[i];
    const next = old | bit;
    p.work[i] = next;
    const dm = ctx.mi[i][next].minutes - ctx.mi[i][old].minutes;
    p.minutes += dm;
    this.sumMinutes += dm;
    if (bit === BIT.e) {
      p.evenings++;
      this.sumEvenings++;
    }
    if (!old) {
      p.days++;
      this.sumDays++;
      if (ctx.weekday[i] === 0 || ctx.weekday[i] === 6) {
        p.weekendDays++;
        this.sumWeekend++;
      }
    }
    const row = this.penTable[ctx.openMask[i]];
    p.pen += row[next] - row[old];
  }

  private remove(p: Person, i: number, bit: number): void {
    const { ctx } = this;
    const old = p.work[i];
    const next = old & ~bit;
    p.work[i] = next;
    const dm = ctx.mi[i][next].minutes - ctx.mi[i][old].minutes;
    p.minutes += dm;
    this.sumMinutes += dm;
    if (bit === BIT.e) {
      p.evenings--;
      this.sumEvenings--;
    }
    if (!next) {
      p.days--;
      this.sumDays--;
      if (ctx.weekday[i] === 0 || ctx.weekday[i] === 6) {
        p.weekendDays--;
        this.sumWeekend--;
      }
    }
    const row = this.penTable[ctx.openMask[i]];
    p.pen += row[next] - row[old];
  }

  /** 搭配模式的固定搭配：直接排進去，並更新這個人的累計 */
  place(p: Person, i: number, bit: number): void {
    this.add(p, i, bit);
  }

  /** 搭配模式：這個人能不能坐這個位置（和那位醫師是不是設定為不搭配）。沒開搭配時一律可以 */
  private allowed(slot: Slot, k: number, pi: number): boolean {
    const ban = slot.bans?.[k];
    return !ban || !ban[pi];
  }

  /** 個人部分的扣分 */
  private cost(p: Person): number {
    const hours = p.minutes / 60;
    const over = p.days > p.cap ? p.days - p.cap : 0;
    return (
      over * over * W_OFF +
      (hours * hours * this.hoursWeight +
        p.evenings * p.evenings * W_EVENING +
        p.weekendDays * p.weekendDays * W_WEEKEND +
        p.days * p.days * W_DAYS) /
        p.weight +
      p.pen
    );
  }

  private pair(p: Person, q: Person): number {
    return this.cost(p) + this.cost(q) + this.group();
  }

  /** 全組部分：扣掉平均值，讓上面的平方項只反映「分配不均」 */
  private group(): number {
    const hours = this.sumMinutes / 60;
    return (
      -(
        hours * hours * this.hoursWeight +
        this.sumEvenings * this.sumEvenings * W_EVENING +
        this.sumWeekend * this.sumWeekend * W_WEEKEND +
        this.sumDays * this.sumDays * W_DAYS
      ) / this.totalWeight
    );
  }

  /** 硬限制：這個人多排這一診，會不會多出任何警示或加班 */
  canAdd(p: Person, i: number, bit: number): boolean {
    if (p.leave[i]) return false;
    const old = p.work[i];
    if (old & bit) return false;
    const { ctx, sinkA, sinkB } = this;
    if (p.pr.clinic && ctx.p.on['C-DAILY'] && ctx.mi[i][old].count >= ctx.p.dailyMax) return false;
    sinkA.reset();
    analyzeLocal(ctx, p.pr, p.work, p.leave, i, sinkA);
    p.work[i] = old | bit;
    sinkB.reset();
    analyzeLocal(ctx, p.pr, p.work, p.leave, i, sinkB);
    p.work[i] = old;
    return (
      sinkB.crit <= sinkA.crit &&
      sinkB.cost <= sinkA.cost &&
      sinkB.note <= sinkA.note &&
      sinkB.ot <= sinkA.ot &&
      sinkB.mag <= sinkA.mag
    );
  }

  /** 找出加這一診後扣分增加最少的人；沒有人能排就回傳 -1。k = 要坐的位置 */
  private bestFor(slot: Slot, order: number[], exclude: number, k: number): number {
    let best = -1;
    let bestDelta = Infinity;
    for (const pi of order) {
      if (pi === exclude || !this.allowed(slot, k, pi)) continue;
      const p = this.people[pi];
      if (!this.canAdd(p, slot.i, slot.bit)) continue;
      const before = this.cost(p) + this.group();
      this.add(p, slot.i, slot.bit);
      const delta = this.cost(p) + this.group() - before;
      this.remove(p, slot.i, slot.bit);
      if (delta < bestDelta - 1e-9) {
        bestDelta = delta;
        best = pi;
      }
    }
    return best;
  }

  private shuffled(): number[] {
    const order = this.people.map((_, idx) => idx);
    for (let k = order.length - 1; k > 0; k--) {
      const j = Math.floor(this.rng() * (k + 1));
      const t = order[k];
      order[k] = order[j];
      order[j] = t;
    }
    return order;
  }

  /** 第一步：依日期、診別順序把每個位置填上 */
  seed(): void {
    this.hoursWeight = W_HOURS_SEED;
    const order = this.shuffled();
    for (const slot of this.slots) {
      for (let k = 0; k < slot.seats.length; k++) {
        if (slot.seats[k] >= 0) continue;
        const pi = this.bestFor(slot, order, -1, k);
        if (pi < 0) continue;
        this.add(this.people[pi], slot.i, slot.bit);
        slot.seats[k] = pi;
      }
    }
    this.hoursWeight = W_HOURS;
  }

  /** 這個人當天佔了哪些位置（只看可以動的位置，不含鎖定的診） */
  private seatsOn(pi: number, i: number): [number, number][] {
    const out: [number, number][] = [];
    for (const si of this.daySlots[i - this.ms] ?? []) {
      const k = this.slots[si].seats.indexOf(pi);
      if (k >= 0) out.push([si, k]);
    }
    return out;
  }

  /**
   * 第二步：補缺額。直接找得到人就排；找不到時，試著把某個人別天（或當天另一診）的班
   * 換給其他人，讓他空出來補這個位置。
   */
  repair(): void {
    const order = this.shuffled();
    for (const slot of this.slots) {
      for (let k = 0; k < slot.seats.length; k++) {
        if (slot.seats[k] >= 0) continue;
        const direct = this.bestFor(slot, order, -1, k);
        if (direct >= 0) {
          this.add(this.people[direct], slot.i, slot.bit);
          slot.seats[k] = direct;
          continue;
        }
        if (this.budget > 0) this.chainFill(slot, k, order);
      }
    }
  }

  private chainFill(slot: Slot, k: number, order: number[]): boolean {
    const span = 14;
    for (const qi of order) {
      const q = this.people[qi];
      if (q.leave[slot.i] || q.work[slot.i] & slot.bit || !this.allowed(slot, k, qi)) continue;
      for (let j = Math.max(this.ms, slot.i - span); j <= Math.min(this.me, slot.i + span); j++) {
        const held = this.seatsOn(qi, j);
        if (!held.length) continue;
        // 同一天：一次挪一診；別天：整天挪走
        const options: [number, number][][] = j === slot.i ? held.map((h) => [h]) : [held];
        for (const group of options) {
          if (this.budget <= 0) return false;
          for (const [si] of group) this.remove(q, this.slots[si].i, this.slots[si].bit);
          this.budget--;
          let ok = this.canAdd(q, slot.i, slot.bit);
          const moved: [number, number, number][] = [];
          if (ok) {
            this.add(q, slot.i, slot.bit);
            for (const [si, sk] of group) {
              this.budget -= this.people.length;
              const r = this.bestFor(this.slots[si], order, qi, sk);
              if (r < 0) {
                ok = false;
                break;
              }
              this.add(this.people[r], this.slots[si].i, this.slots[si].bit);
              moved.push([si, sk, r]);
            }
            if (!ok) {
              for (const [si, , r] of moved) this.remove(this.people[r], this.slots[si].i, this.slots[si].bit);
              this.remove(q, slot.i, slot.bit);
            }
          }
          if (ok) {
            for (const [si, sk, r] of moved) this.slots[si].seats[sk] = r;
            slot.seats[k] = qi;
            return true;
          }
          for (const [si] of group) this.add(q, this.slots[si].i, this.slots[si].bit);
        }
      }
    }
    return false;
  }

  /**
   * 補缺額的最後一招：把 q 手上別的班交給流動（take），讓 q 空出來補這個位置。
   * 例如晚診缺人、流動晚診已經上了，就請流動改接某位助理的早診，那位助理改上晚診。
   * take 成功時回傳還原用的函式，失敗回傳 null。
   */
  handOver(slot: Slot, k: number, take: (vacated: Slot) => (() => void) | null, budget: { left: number }): boolean {
    const span = 14;
    // 工時少的人先試，避免都集中在同一個人身上
    const order = this.people.map((_, idx) => idx).sort((a, b) => this.people[a].minutes - this.people[b].minutes || a - b);
    for (const qi of order) {
      const q = this.people[qi];
      if (q.leave[slot.i] || q.work[slot.i] & slot.bit || !this.allowed(slot, k, qi)) continue;
      // 先試同一天，再由近到遠
      for (let dist = 0; dist <= span; dist++) {
        for (const j of dist === 0 ? [slot.i] : [slot.i - dist, slot.i + dist]) {
          if (j < this.ms || j > this.me) continue;
          const held = this.seatsOn(qi, j);
          if (!held.length) continue;
          const options: [number, number][][] = j === slot.i ? held.map((h) => [h]) : [held];
          for (const group of options) {
            if (budget.left <= 0) return false;
            budget.left--;
            for (const [si] of group) this.remove(q, this.slots[si].i, this.slots[si].bit);
            let ok = this.canAdd(q, slot.i, slot.bit);
            if (ok) {
              this.add(q, slot.i, slot.bit);
              const undo: (() => void)[] = [];
              for (const [si] of group) {
                const u = take(this.slots[si]);
                if (!u) {
                  ok = false;
                  break;
                }
                undo.push(u);
              }
              if (!ok) {
                for (const u of undo.reverse()) u();
                this.remove(q, slot.i, slot.bit);
              }
            }
            if (ok) {
              for (const [si, sk] of group) this.slots[si].seats[sk] = SEAT_FLOATER;
              slot.seats[k] = qi;
              return true;
            }
            for (const [si] of group) this.add(q, this.slots[si].i, this.slots[si].bit);
          }
        }
      }
    }
    return false;
  }

  /** 第三步：固定次數的隨機微調。不會讓缺額變多 */
  improve(): void {
    const refs = this.seatRefs;
    const n = this.people.length;
    if (refs.length < 2 || n < 2) return;
    const iterations = Math.max(ITER_MIN, Math.min(ITER_MAX, refs.length * ITER_PER_SEAT));
    const tStart = 6;
    const tEnd = 0.15;
    const rng = this.rng;
    for (let it = 0; it < iterations; it++) {
      const temp = tStart * Math.pow(tEnd / tStart, it / iterations);
      const accept = (delta: number): boolean => delta <= 1e-9 || rng() < Math.exp(-delta / temp);
      const r = rng();
      const [si, k] = refs[Math.floor(rng() * refs.length)];
      const slot = this.slots[si];
      const pi = slot.seats[k];

      if (r < 0.3) {
        // 換人：這個位置改由 q 上
        const qi = Math.floor(rng() * n);
        if (qi === pi) continue;
        const q = this.people[qi];
        if (q.work[slot.i] & slot.bit || !this.allowed(slot, k, qi)) continue;
        if (pi < 0) {
          if (this.canAdd(q, slot.i, slot.bit)) {
            this.add(q, slot.i, slot.bit);
            slot.seats[k] = qi;
          }
          continue;
        }
        const p = this.people[pi];
        const before = this.pair(p, q);
        this.remove(p, slot.i, slot.bit);
        if (!this.canAdd(q, slot.i, slot.bit)) {
          this.add(p, slot.i, slot.bit);
          continue;
        }
        this.add(q, slot.i, slot.bit);
        if (accept(this.pair(p, q) - before)) {
          slot.seats[k] = qi;
        } else {
          this.remove(q, slot.i, slot.bit);
          this.add(p, slot.i, slot.bit);
        }
      } else if (r < 0.8) {
        // 兩人互換一診：r < 0.55 同一天不同診，否則任意兩個位置
        if (pi < 0) continue;
        let si2: number;
        if (r < 0.55) {
          const sameDay = this.daySlots[slot.i - this.ms];
          if (sameDay.length < 2) continue;
          si2 = sameDay[Math.floor(rng() * sameDay.length)];
        } else {
          si2 = refs[Math.floor(rng() * refs.length)][0];
        }
        if (si2 === si) continue;
        const slot2 = this.slots[si2];
        // 搭配模式下，位置可能全部先排給固定搭配了，沒有可以換的
        if (!slot2.seats.length) continue;
        const k2 = Math.floor(rng() * slot2.seats.length);
        const qi = slot2.seats[k2];
        if (qi < 0 || qi === pi) continue;
        const p = this.people[pi];
        const q = this.people[qi];
        if (p.work[slot2.i] & slot2.bit || q.work[slot.i] & slot.bit) continue;
        if (!this.allowed(slot2, k2, pi) || !this.allowed(slot, k, qi)) continue;
        const before = this.pair(p, q);
        this.remove(p, slot.i, slot.bit);
        this.remove(q, slot2.i, slot2.bit);
        let ok = this.canAdd(p, slot2.i, slot2.bit);
        if (ok) {
          this.add(p, slot2.i, slot2.bit);
          ok = this.canAdd(q, slot.i, slot.bit);
          if (ok) {
            this.add(q, slot.i, slot.bit);
            if (accept(this.pair(p, q) - before)) {
              slot.seats[k] = qi;
              slot2.seats[k2] = pi;
              continue;
            }
            this.remove(q, slot.i, slot.bit);
          }
          this.remove(p, slot2.i, slot2.bit);
        }
        this.add(p, slot.i, slot.bit);
        this.add(q, slot2.i, slot2.bit);
      } else {
        // 整天換人：p 當天的班全部交給當天沒上班的 q
        if (pi < 0) continue;
        const qi = Math.floor(rng() * n);
        if (qi === pi) continue;
        const q = this.people[qi];
        if (q.work[slot.i] || q.leave[slot.i]) continue;
        const p = this.people[pi];
        const held = this.seatsOn(pi, slot.i);
        if (held.some(([hs, hk]) => !this.allowed(this.slots[hs], hk, qi))) continue;
        const before = this.pair(p, q);
        for (const [hs] of held) this.remove(p, slot.i, this.slots[hs].bit);
        let done = 0;
        for (const [hs] of held) {
          if (!this.canAdd(q, slot.i, this.slots[hs].bit)) break;
          this.add(q, slot.i, this.slots[hs].bit);
          done++;
        }
        if (done === held.length && accept(this.pair(p, q) - before)) {
          for (const [hs, hk] of held) this.slots[hs].seats[hk] = qi;
          continue;
        }
        for (let x = 0; x < done; x++) this.remove(q, slot.i, this.slots[held[x][0]].bit);
        for (const [hs] of held) this.add(p, slot.i, this.slots[hs].bit);
      }
    }
  }

  /** 最後收尾：只接受會變好的調整，把隨機微調留下的小瑕疵修掉 */
  polish(): void {
    const n = this.people.length;
    for (let pass = 0; pass < 3; pass++) {
      let changed = false;
      for (const slot of this.slots) {
        for (let k = 0; k < slot.seats.length; k++) {
          const pi = slot.seats[k];
          if (pi < 0) continue;
          const p = this.people[pi];
          for (let qi = 0; qi < n; qi++) {
            if (qi === pi) continue;
            const q = this.people[qi];
            if (q.work[slot.i] & slot.bit || !this.allowed(slot, k, qi)) continue;
            const before = this.pair(p, q);
            this.remove(p, slot.i, slot.bit);
            if (this.canAdd(q, slot.i, slot.bit)) {
              this.add(q, slot.i, slot.bit);
              if (this.pair(p, q) < before - 1e-6) {
                slot.seats[k] = qi;
                changed = true;
                break;
              }
              this.remove(q, slot.i, slot.bit);
            }
            this.add(p, slot.i, slot.bit);
          }
        }
      }
      if (!changed) break;
    }
  }

  /** 這個位置為什麼沒人能排：各種原因的人數 */
  explain(slot: Slot): { leave: number; daily: number; rest: number; streak: number; pair: number; other: number } {
    const out = { leave: 0, daily: 0, rest: 0, streak: 0, pair: 0, other: 0 };
    // 搭配模式：空著的位置如果每一個都不能排這個人，原因就是搭配設定
    const empty = slot.seats.flatMap((v, k) => (v === SEAT_EMPTY ? [k] : []));
    const paired = (pi: number): boolean => empty.length > 0 && empty.every((k) => !this.allowed(slot, k, pi));
    const before = new Sink(true);
    const after = new Sink(true);
    const { ctx } = this;
    for (let pi = 0; pi < this.people.length; pi++) {
      const p = this.people[pi];
      const old = p.work[slot.i];
      if (old & slot.bit) continue;
      if (p.leave[slot.i]) {
        out.leave++;
        continue;
      }
      if (p.pr.clinic && ctx.p.on['C-DAILY'] && ctx.mi[slot.i][old].count >= ctx.p.dailyMax) {
        out.daily++;
        continue;
      }
      if (paired(pi)) {
        out.pair++;
        continue;
      }
      before.reset();
      analyzeLocal(ctx, p.pr, p.work, p.leave, slot.i, before);
      p.work[slot.i] = old | slot.bit;
      after.reset();
      analyzeLocal(ctx, p.pr, p.work, p.leave, slot.i, after);
      p.work[slot.i] = old;
      const had = new Set((before.list ?? []).map((f) => `${f.rule}|${f.scope}`));
      const fresh = new Set<RuleId>();
      for (const f of after.list ?? []) if (!had.has(`${f.rule}|${f.scope}`)) fresh.add(f.rule);
      if (fresh.has('DO-01') || fresh.has('DO-01B')) out.rest++;
      else if (fresh.has('C-STREAK') || fresh.has('DO-03')) out.streak++;
      else out.other++;
    }
    return out;
  }
}

// ───────────────────────── 主流程 ─────────────────────────

/**
 * 自動排一個月的班。
 * - 回傳的 days 涵蓋這個月每一天（休診日也有，內容是空的），直接併進 state.schedule 即可。
 * - shortages：排不滿的位置（含鎖定診次原本就缺的）。
 * - notes：給主管看的白話說明（誰沒休到應休天數、缺額原因、哪些醫師請假沒帶入、有沒有動用流動）。
 * - seed 沒給時用年月（例如 202608）。
 */
export function autoSchedule(state: AppState, ym: YM, seed?: number): AutoScheduleResult {
  const config = state.config;
  const dates = monthDates(ym);
  const defaultSeed = +ym.slice(0, 4) * 100 + +ym.slice(5, 7);
  const rng = mulberry32(Number.isFinite(seed) ? Math.floor(seed as number) : defaultSeed);
  const params = resolveParams(state.rules, config, 'auto');
  const staffById = new Map(state.staff.map((s) => [s.id, s]));
  const leaveOn = (id: string, date: ISODate): boolean => !!state.leaves[leaveKey(ymOf(date), id)]?.days?.[date];

  // 1. 醫師與鎖定的診次
  const days: Record<ISODate, DayPlan> = {};
  const skippedDoctors = new Map<string, ISODate[]>();
  for (const date of dates) {
    const open = openSessionsOn(config, date);
    const existing = state.schedule[date];
    const wd = weekdayOf(date);
    const nth = nthWeekdayOfMonth(date);
    const plan = {} as DayPlan;
    for (const sid of SESSION_IDS) {
      const prev = existing?.[sid];
      if (prev?.locked) {
        plan[sid] = cloneAssignment(prev);
        continue;
      }
      const asg = blank();
      if (open.includes(sid)) {
        for (const slot of config.doctorPattern[wd]?.[sid] ?? []) {
          if (slot.weeks === 'odd' && nth % 2 === 0) continue;
          if (slot.weeks === 'even' && nth % 2 === 1) continue;
          if ((slot.weeks === 'altA' || slot.weeks === 'altB') && slot.weeks !== altWeekOf(date)) continue;
          const doctor = staffById.get(slot.staffId);
          if (!doctor || !doctor.active || asg.doctors.includes(doctor.id)) continue;
          if (leaveOn(doctor.id, date)) {
            const list = skippedDoctors.get(doctor.id) ?? [];
            if (!list.includes(date)) list.push(date);
            skippedDoctors.set(doctor.id, list);
            continue;
          }
          asg.doctors.push(doctor.id);
        }
      }
      plan[sid] = asg;
    }
    days[date] = plan;
  }

  // 2. 時間軸：本月用剛建好的班，前後月份用現有班表
  const working: AppState = { ...state, schedule: { ...state.schedule, ...days } };
  const win = monthWindow(config, ym);
  const ctx = buildCtx(working, params, win.from, win.to);
  const tls = buildTimelines(ctx);
  const ms = win.ms - win.from;
  const me = win.me - win.from;
  const dim = dates.length;

  const makePeople = (role: Staff['role']): Person[] => {
    const list: Person[] = [];
    for (const s of state.staff) {
      if (!s.active || s.role !== role) continue;
      const tl = tls.get(s.id);
      if (!tl) continue;
      let avail = 0;
      let annual = 0;
      for (let i = ms; i <= me; i++) {
        if (!ctx.openMask[i]) continue;
        if (!tl.leave[i]) avail++;
        else if (tl.leave[i] === 2) annual++;
      }
      const cap = Math.max(0, dim - offTargetOf(s, ym) - annual);
      list.push({
        staff: s,
        pr: profileOf(s, config),
        work: tl.work,
        leave: tl.leave,
        minutes: 0,
        evenings: 0,
        weekendDays: 0,
        days: 0,
        pen: 0,
        cap,
        weight: Math.max(0.5, Math.min(avail, cap)),
      });
    }
    const mean = list.reduce((a, p) => a + p.weight, 0) / (list.length || 1);
    for (const p of list) p.weight = Math.max(0.05, p.weight / (mean || 1));
    return list;
  };

  const makeSlots = (role: 'assistant' | 'reception'): Slot[] => {
    const slots: Slot[] = [];
    dates.forEach((date, idx) => {
      const i = ms + idx;
      for (const sid of SESSION_IDS) {
        if (!(ctx.openMask[i] & BIT[sid])) continue;
        const asg = days[date][sid];
        if (asg.locked) continue;
        const need = sessionNeed(params, asg.doctors.length);
        const count = role === 'assistant' ? need.assistants : need.receptionists;
        if (count > 0) slots.push({ i, sid, bit: BIT[sid], seats: new Array<number>(count).fill(-1) });
      }
    });
    return slots;
  };

  const assistants = makePeople('assistant');
  const assistantSlots = makeSlots('assistant');

  // 搭配模式：每個助理位置屬於一位醫師。設定為不搭配的人不能坐那個位置；
  // 固定搭配的助理先排給自己的醫師（排休、排滿、會違規或會休不到應休天數就不排，那個位置照一般方式找人代班）。
  // 先排好的人不放進 seats，後面的補缺、微調都不會把他換走。
  if (params.pairing) {
    const k = params.assist;
    const banOf = new Map<string, Uint8Array | null>();
    const fixedOf = new Map<string, number[]>();
    for (const d of state.staff) {
      if (d.role !== 'doctor' || !d.pairing) continue;
      let ban: Uint8Array | null = null;
      const fixed: number[] = [];
      assistants.forEach((person, pi) => {
        const pref = prefOf(d, person.staff);
        if (pref === 'no') (ban ??= new Uint8Array(assistants.length))[pi] = 1;
        else if (pref === 'fixed') fixed.push(pi);
      });
      banOf.set(d.id, ban);
      fixedOf.set(d.id, fixed);
    }
    const probe = new RoleSolver(ctx, ms, me, assistants, [], rng);
    for (const slot of assistantSlots) {
      const doctors = days[ctx.iso[slot.i]][slot.sid].doctors;
      const held: number[] = [];
      const open: string[] = [];
      slot.seats.forEach((_, seat) => {
        const d = doctors[Math.floor(seat / k)];
        // 當天已經在上班的優先（同一天跟同一位醫師、也不會多跑一天），再來是這個月上得少的
        const candidates = (fixedOf.get(d) ?? [])
          .filter((pi) => !held.includes(pi))
          .sort((x, y) => {
            const px = assistants[x];
            const py = assistants[y];
            return (py.work[slot.i] ? 1 : 0) - (px.work[slot.i] ? 1 : 0) || px.minutes - py.minutes || x - y;
          });
        const pick = candidates.find((pi) => {
          const person = assistants[pi];
          return (person.work[slot.i] !== 0 || person.days < person.cap) && probe.canAdd(person, slot.i, slot.bit);
        });
        if (pick === undefined) {
          open.push(d);
          return;
        }
        probe.place(assistants[pick], slot.i, slot.bit);
        held.push(pick);
      });
      slot.seats = new Array<number>(open.length).fill(SEAT_EMPTY);
      slot.docs = open;
      slot.bans = open.map((d) => banOf.get(d) ?? null);
      slot.held = held;
    }
  }

  const solvers = {
    assistant: new RoleSolver(ctx, ms, me, assistants, assistantSlots, rng),
    reception: new RoleSolver(ctx, ms, me, makePeople('reception'), makeSlots('reception'), rng),
  };
  for (const role of ['assistant', 'reception'] as const) {
    const solver = solvers[role];
    solver.seed();
    solver.repair();
    solver.improve();
    solver.polish();
    solver.repair();
  }

  // 3. 還缺的位置才動用流動：先直接補，補不了再請流動頂別人的班、讓那個人來補
  const floaters = makePeople('floater');
  const floaterSolver = new RoleSolver(ctx, ms, me, floaters, [], rng);
  const floaterAt = new Map<string, string[]>();
  const takeByFloater = (slot: Slot): (() => void) | null => {
    let pick: Person | null = null;
    let least = Infinity;
    for (const f of floaters) {
      if (!floaterSolver.canAdd(f, slot.i, slot.bit)) continue;
      const minutes = minutesIn(ctx, f.work, ms, me);
      if (minutes < least) {
        least = minutes;
        pick = f;
      }
    }
    if (!pick) return null;
    const who: Person = pick;
    const key = `${slot.i}:${slot.sid}`;
    who.work[slot.i] |= slot.bit;
    floaterAt.set(key, [...(floaterAt.get(key) ?? []), who.staff.id]);
    return () => {
      who.work[slot.i] &= ~slot.bit;
      const rest = [...(floaterAt.get(key) ?? [])];
      const at = rest.lastIndexOf(who.staff.id);
      if (at >= 0) rest.splice(at, 1);
      if (rest.length) floaterAt.set(key, rest);
      else floaterAt.delete(key);
    };
  };
  if (floaters.length) {
    for (const role of ['assistant', 'reception'] as const) {
      for (const slot of solvers[role].slots) {
        for (let k = 0; k < slot.seats.length; k++) {
          if (slot.seats[k] === SEAT_EMPTY && takeByFloater(slot)) slot.seats[k] = SEAT_FLOATER;
        }
      }
    }
    const budget = { left: HANDOVER_BUDGET };
    for (const role of ['assistant', 'reception'] as const) {
      const solver = solvers[role];
      for (const slot of solver.slots) {
        for (let k = 0; k < slot.seats.length; k++) {
          if (slot.seats[k] === SEAT_EMPTY && budget.left > 0) solver.handOver(slot, k, takeByFloater, budget);
        }
      }
    }
  }

  // 4. 寫回每一診
  const order = new Map(state.staff.map((s, idx) => [s.id, idx]));
  const byOrder = (a: string, b: string): number => (order.get(a) ?? 0) - (order.get(b) ?? 0);
  for (const role of ['assistant', 'reception'] as const) {
    const solver = solvers[role];
    for (const slot of solver.slots) {
      const ids = [...(slot.held ?? []), ...slot.seats.filter((pi) => pi >= 0)].map((pi) => solver.people[pi].staff.id);
      const asg = days[ctx.iso[slot.i]][slot.sid];
      if (role === 'assistant') asg.assistants = ids.sort(byOrder);
      else asg.receptionists = ids.sort(byOrder);
    }
  }
  for (const [key, ids] of floaterAt) {
    const [idx, sid] = key.split(':') as [string, SessionId];
    days[ctx.iso[+idx]][sid].floaters = ids.sort(byOrder);
  }

  // 5. 再驗一次：自己造成的違法警示一律拿掉，寧可留缺額
  const baseline = new Set(
    evaluateMonth(working, ym)
      .filter((a) => a.severity === 'critical')
      .map((a) => a.id),
  );
  for (let round = 0; round < 6; round++) {
    const bad = evaluateMonth({ ...state, schedule: { ...state.schedule, ...days } }, ym).filter(
      (a) =>
        a.severity === 'critical' &&
        a.staffId !== null &&
        a.ruleId !== 'C-ASSIST' &&
        a.ruleId !== 'C-RECEPTION' &&
        a.ruleId !== 'C-PAIR' &&
        !baseline.has(a.id) &&
        staffById.get(a.staffId)?.role !== 'doctor',
    );
    if (!bad.length) break;
    for (const a of bad) {
      const plan = days[a.date];
      if (!plan) continue;
      for (const sid of SESSION_IDS) {
        const asg = plan[sid];
        if (asg.locked) continue;
        asg.assistants = asg.assistants.filter((id) => id !== a.staffId);
        asg.receptionists = asg.receptionists.filter((id) => id !== a.staffId);
        asg.floaters = asg.floaters.filter((id) => id !== a.staffId);
      }
    }
  }

  // 搭配模式：把這一診誰跟誰記下來。人已經排定，這裡只決定怎麼配：固定搭配的在一起，其餘照順序。
  // 之後就算改了搭配設定，已經排好的班表也不會自己換組合。
  if (params.pairing) {
    for (const date of dates) {
      for (const sid of SESSION_IDS) {
        const asg = days[date][sid];
        if (asg.locked) continue;
        const pairs = pairsToStore(pairSession(asg, staffById, params.assist, false).rows);
        if (pairs) asg.pairs = pairs;
      }
    }
  }

  // 6. 缺額與說明
  const shortages: AutoScheduleResult['shortages'] = [];
  for (const date of dates) {
    const i = dayNumber(date) - ctx.start;
    for (const sid of SESSION_IDS) {
      if (!(ctx.openMask[i] & BIT[sid])) continue;
      const sh = sessionShortage(params, days[date][sid], ctx.known);
      if (sh.shortAssistants > 0) shortages.push({ date, sessionId: sid, role: 'assistant', missing: sh.shortAssistants });
      if (sh.shortReceptionists > 0) {
        shortages.push({ date, sessionId: sid, role: 'reception', missing: sh.shortReceptionists });
      }
    }
  }

  const notes: string[] = [];
  const final: AppState = { ...state, schedule: { ...state.schedule, ...days } };
  const finalCtx = buildCtx(final, params, win.ms, win.me);
  const finalTls = buildTimelines(finalCtx);
  const shortRoles = new Set(shortages.map((s) => s.role));
  for (const s of state.staff) {
    if (!s.active || s.role === 'doctor') continue;
    const tl = finalTls.get(s.id);
    if (!tl) continue;
    let workDays = 0;
    let annual = 0;
    for (let i = 0; i < finalCtx.n; i++) {
      if (tl.work[i]) workDays++;
      else if (tl.leave[i] === 2 && finalCtx.openMask[i]) annual++;
    }
    if (workDays === 0) continue;
    const off = dim - workDays - annual;
    const target = offTargetOf(s, ym);
    if (off < target) {
      const why =
        s.role === 'floater' || shortRoles.has(s.role as 'assistant' | 'reception')
          ? `${ROLE_LABEL[s.role]}人力不足`
          : `${ROLE_LABEL[s.role]}人力剛好，再多休就會有診次缺人`;
      notes.push(`${s.name} 這個月只休 ${off} 天，少於應休 ${target} 天：${why}。`);
    }
  }

  const sessionLabel = (sid: SessionId): string => config.sessions[sid]?.name ?? sid;
  const shortSlots: string[] = [];
  for (const role of ['assistant', 'reception'] as const) {
    const solver = solvers[role];
    for (const slot of solver.slots) {
      const date = ctx.iso[slot.i];
      const sh = shortages.find((x) => x.date === date && x.sessionId === slot.sid && x.role === role);
      if (!sh) continue;
      const why = solver.explain(slot);
      const parts: string[] = [];
      if (why.leave) parts.push(`${why.leave} 位排休`);
      if (why.daily) parts.push(`${why.daily} 位當天已排滿 ${params.dailyMax} 診`);
      if (why.rest) parts.push(`${why.rest} 位再排就休不到每 7 天 2 天`);
      if (why.streak) parts.push(`${why.streak} 位會連續上班太多天`);
      if (why.pair) parts.push(`${why.pair} 位和這一診醫師的搭配設定不符`);
      if (why.other) parts.push(`${why.other} 位會超過工時或休息時間的規定`);
      shortSlots.push(
        `${mdOf(date)}${sessionLabel(slot.sid)}缺 ${sh.missing} 位${ROLE_LABEL[role]}${parts.length ? `：其餘的人 ${parts.join('、')}` : '：沒有可排的人'}。`,
      );
    }
  }
  const NOTE_LIMIT = 8;
  notes.push(...shortSlots.slice(0, NOTE_LIMIT));
  if (shortSlots.length > NOTE_LIMIT) notes.push(`另外還有 ${shortSlots.length - NOTE_LIMIT} 診缺人，請看缺額清單。`);
  // 以最後留在班表上的為準（不含鎖定診次裡原本就排的流動）
  let floaterSessions = 0;
  for (const date of dates) {
    for (const sid of SESSION_IDS) {
      const asg = days[date][sid];
      if (!asg.locked) floaterSessions += asg.floaters.length;
    }
  }
  if (floaterSessions > 0) notes.push(`助理或櫃檯排不滿，動用流動人員 ${floaterSessions} 診。`);
  for (const [id, list] of skippedDoctors) {
    const name = staffById.get(id)?.name ?? id;
    const shown = list.slice(0, 5).map(mdOf).join('、');
    notes.push(`${name} ${shown}${list.length > 5 ? ` 等 ${list.length} 天` : ''}請假，當天的門診沒有帶入。`);
  }

  return { days, shortages, notes };
}

function minutesIn(ctx: Ctx, work: Uint8Array, from: number, to: number): number {
  let total = 0;
  for (let i = from; i <= to; i++) total += ctx.mi[i][work[i]].minutes;
  return total;
}
