/**
 * 醫師和跟診助理的搭配：一診裡誰跟誰。
 *
 * 班表只記「這一診有哪些醫師、哪些助理」（四份名單）。誰跟誰另外記在 Assignment.pairs，
 * 而且只當提示：對得上名單的照用，沒寫到的在這裡推算。所以把人加進來、拿掉、移除人員，
 * 都不必另外整理 pairs，畫面、警示、自動排班看到的永遠是同一個答案。
 *
 * 推算的順序：位置盡量排滿 → 避開「不搭配」→ 每位醫師都先有一位 →「固定搭配」越多越好 → 助理先於流動 → 照名單順序。
 * 同樣的資料一定算出同樣的結果。
 */
import type { Assignment, Staff } from './types';

export type Pref = 'fixed' | 'ok' | 'no';

/** 這位醫師和這個人的搭配設定。只有跟診助理能設定；流動人員一律「可以」 */
export function prefOf(doctor: Staff | undefined, helper: Staff | undefined): Pref {
  if (!doctor || !helper || helper.role !== 'assistant') return 'ok';
  return doctor.pairing?.[helper.id] ?? 'ok';
}

/** 這位醫師有沒有設定固定搭配、而且還在職的助理 */
export function hasFixed(doctor: Staff | undefined, staff: Map<string, Staff>): boolean {
  if (!doctor?.pairing) return false;
  for (const [id, pref] of Object.entries(doctor.pairing)) {
    const s = staff.get(id);
    if (pref === 'fixed' && s?.active && s.role === 'assistant') return true;
  }
  return false;
}

export interface PairSeat {
  id: string;
  pref: Pref;
  /** 代班：這位醫師有固定搭配的助理，但這一診跟診的不是其中一位 */
  sub: boolean;
}

export interface PairRow {
  doctorId: string;
  helpers: PairSeat[];
  /** 還缺幾位 */
  missing: number;
}

export interface SessionPairs {
  /** 依這一診的醫師順序，一位醫師一列 */
  rows: PairRow[];
  /** 在這一診、但沒有搭配到醫師的助理或流動（位置都滿了才會有） */
  extra: string[];
}

const COST_OK = 1e5;
const COST_FLOATER = 5e4;
/** 每位醫師配不只一位時，先讓每位醫師都有人，再排第二位 */
const COST_LEVEL = 1e6;
const COST_NO = 1e8;
const COST_EMPTY = 1e10;

/**
 * 最小成本指派（匈牙利演算法）。cost 是 n 列、m 欄，n ≤ m；回傳每一列配到哪一欄。
 * 人數很少（一診頂多十來個位置），但用窮舉會在少數極端資料上卡住，所以用多項式時間的作法。
 */
function assign(cost: number[][]): number[] {
  const n = cost.length;
  const m = n ? cost[0].length : 0;
  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(m + 1).fill(0);
  const p = new Array<number>(m + 1).fill(0);
  const way = new Array<number>(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array<number>(m + 1).fill(Infinity);
    const used = new Array<boolean>(m + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j] < delta) {
          delta = minv[j];
          j1 = j;
        }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else {
          minv[j] -= delta;
        }
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0);
  }
  const out = new Array<number>(n).fill(-1);
  for (let j = 1; j <= m; j++) if (p[j]) out[p[j] - 1] = j - 1;
  return out;
}

const unique = (ids: string[] | undefined): string[] => [...new Set(ids ?? [])];

/**
 * 一診的搭配。
 * @param perDoctor 每位醫師配幾位（Params.assist，搭配模式下是整數、至少 1）
 * @param usePairs 傳 false 就不看已經記下來的 pairs，整個重新推算（自動排班寫回時用）
 */
export function pairSession(
  asg: Assignment | undefined,
  staff: Map<string, Staff>,
  perDoctor: number,
  usePairs = true,
): SessionPairs {
  const doctors = unique(asg?.doctors);
  const assistants = unique(asg?.assistants);
  const pool = unique([...assistants, ...(asg?.floaters ?? [])]);
  const k = Math.max(1, Math.round(perDoctor));
  const taken = new Set<string>();
  const lists = new Map<string, string[]>(doctors.map((d) => [d, []]));

  // 1. 已經記下來的搭配：人還在這一診、位置還有，就照用
  if (usePairs && asg?.pairs) {
    for (const d of doctors) {
      const list = lists.get(d)!;
      for (const id of asg.pairs[d] ?? []) {
        if (list.length >= k) break;
        if (!pool.includes(id) || taken.has(id)) continue;
        taken.add(id);
        list.push(id);
      }
    }
  }

  // 2. 其餘的位置用推算的
  // 每位醫師配不只一位時，位置一輪一輪排：大家都先有第一位，才輪到第二位
  const seats: { doctor: string; level: number }[] = [];
  for (let level = 0; level < k; level++) {
    for (const d of doctors) if (lists.get(d)!.length <= level) seats.push({ doctor: d, level });
  }
  const rest = pool.filter((id) => !taken.has(id));
  if (seats.length && rest.length) {
    const cost = seats.map((seat, i) => {
      const doctor = staff.get(seat.doctor);
      const row = rest.map((id, j) => {
        const pref = prefOf(doctor, staff.get(id));
        const base = pref === 'fixed' ? 0 : pref === 'no' ? COST_NO : COST_OK;
        // 同分時照名單順序：第一個位置配第一個人
        return base + seat.level * COST_LEVEL + (assistants.includes(id) ? 0 : COST_FLOATER) + (i - j) * (i - j);
      });
      for (let x = 0; x < seats.length; x++) row.push(COST_EMPTY);
      return row;
    });
    const picked = new Map<string, string[]>();
    assign(cost).forEach((j, i) => {
      if (j < 0 || j >= rest.length) return;
      taken.add(rest[j]);
      picked.set(seats[i].doctor, [...(picked.get(seats[i].doctor) ?? []), rest[j]]);
    });
    for (const [d, ids] of picked) lists.get(d)!.push(...ids);
  }

  const rows: PairRow[] = doctors.map((d) => {
    const doctor = staff.get(d);
    const fixed = hasFixed(doctor, staff);
    const helpers = lists.get(d)!.map((id): PairSeat => {
      const pref = prefOf(doctor, staff.get(id));
      return { id, pref, sub: fixed && pref !== 'fixed' };
    });
    return { doctorId: d, helpers, missing: Math.max(0, k - helpers.length) };
  });
  return { rows, extra: pool.filter((id) => !taken.has(id)) };
}

/** 把推算結果變成要存的 pairs；沒有任何搭配就回傳 undefined（不留空物件） */
export function pairsToStore(rows: PairRow[]): Record<string, string[]> | undefined {
  const out: Record<string, string[]> = {};
  for (const r of rows) if (r.helpers.length) out[r.doctorId] = r.helpers.map((h) => h.id);
  return Object.keys(out).length ? out : undefined;
}

/** 移除人員時，把所有醫師對這個人的搭配設定一起清掉 */
export function dropPairingOf(staff: Staff[], id: string): Staff[] {
  return staff.map((s) => {
    if (!s.pairing || !(id in s.pairing)) return s;
    const { [id]: _, ...rest } = s.pairing;
    const { pairing: __, ...base } = s;
    return Object.keys(rest).length ? { ...base, pairing: rest } : base;
  });
}
