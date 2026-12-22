/**
 * 排休連結與回傳碼。
 * - 連結：主管產生，內容放在網址 # 後面，瀏覽器不會把這段送給網站主機。
 * - 回傳碼：員工選完後產生的一行文字，主管把整段 LINE 對話貼回來就能解析。
 * 兩者都是外部輸入，解析時逐欄檢查，格式不對就丟掉。
 */
import type { ISODate, LeaveForm, LeaveKind, LeaveRequest, Role, YM } from './types';

const ROLES: Role[] = ['doctor', 'assistant', 'reception', 'floater'];
const ID = /^[a-z0-9]{1,8}$/;
const YM_RE = /^20\d\d-(0[1-9]|1[0-2])$/;
export const LINK_PREFIX = '#L.';

function toB64(text: string): string {
  let bin = '';
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64(code: string): string {
  const bin = atob(code.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

/** FNV-1a，只用來發現複製時漏字，不是防偽 */
export function checksum(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

const isDay = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 31;
const isNum = (n: unknown, min: number, max: number): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max;

export function encodeForm(f: LeaveForm): string {
  return toB64(
    JSON.stringify([
      1, f.ym, f.deadline,
      f.staff.map((s) => [s.id, s.name, ROLES.indexOf(s.role), s.offTotal, s.carryStreak]),
      f.closed, f.holidays.map((h) => [h.d, h.name]), f.dayHours, f.maxStreak, f.weekStart,
    ]),
  );
}

export function decodeForm(code: string): LeaveForm | null {
  try {
    const a: unknown = JSON.parse(fromB64(code));
    if (!Array.isArray(a) || a[0] !== 1) return null;
    const [, ym, deadline, staff, closed, holidays, dayHours, maxStreak, weekStart] = a;
    if (typeof ym !== 'string' || !YM_RE.test(ym)) return null;
    if (deadline !== null && !(typeof deadline === 'string' && /^20\d\d-\d\d-\d\d$/.test(deadline))) return null;
    if (deadline && !(new Date(`${deadline}T00:00:00Z`).getTime() > 0)) return null;
    if (!Array.isArray(staff) || !staff.length || staff.length > 200) return null;
    if (new Set(staff.map((s: unknown) => (Array.isArray(s) ? s[0] : s))).size !== staff.length) return null;
    if (!Array.isArray(closed) || !closed.every(isDay) || !Array.isArray(holidays)) return null;
    if (!isNum(dayHours, 0, 24) || !isNum(maxStreak, 1, 31)) return null;
    return {
      v: 1, ym, deadline, closed, dayHours, maxStreak,
      weekStart: weekStart === 0 ? 0 : 1,
      holidays: holidays.map((h: unknown) => {
        if (!Array.isArray(h) || !isDay(h[0]) || typeof h[1] !== 'string') throw new Error('holiday');
        return { d: h[0], name: h[1].slice(0, 30) };
      }),
      staff: staff.map((s: unknown) => {
        if (!Array.isArray(s) || typeof s[0] !== 'string' || !ID.test(s[0]) || typeof s[1] !== 'string') throw new Error('staff');
        if (!Number.isInteger(s[2]) || !ROLES[s[2] as number] || !isNum(s[3], 0, 31) || !isNum(s[4], 0, 31)) throw new Error('staff');
        return { id: s[0], name: s[1].slice(0, 30), role: ROLES[s[2] as number]!, offTotal: s[3], carryStreak: s[4] };
      }),
    };
  } catch {
    return null;
  }
}

export const buildLeaveUrl = (base: string, form: LeaveForm): string =>
  base.replace(/#.*$/, '') + LINK_PREFIX + encodeForm(form);

const dayBits = (days: Record<ISODate, LeaveKind>, kind: LeaveKind): number =>
  Object.entries(days).reduce((n, [d, k]) => (k === kind ? n | (1 << (Number(d.slice(8)) - 1)) : n), 0) >>> 0;

/** 姓名的短指紋：連結被動過、或主管改過名字時，讀取端看得出對不上 */
export const nameTag = (name: string): string => checksum(name.trim()).slice(-4);

export function encodeReturn(r: LeaveRequest, name: string): string {
  const body = [
    r.ym.slice(2).replace('-', ''), r.staffId, nameTag(name),
    dayBits(r.days, 'off').toString(36), dayBits(r.days, 'annual').toString(36),
    Math.floor(Date.parse(r.submittedAt) / 1000).toString(36),
    r.note.trim() ? toB64(r.note.trim().slice(0, 60)) : '-',
  ].join('.');
  return `SR1.${body}.${checksum(body)}`;
}

export interface ParsedReturns {
  requests: LeaveRequest[];
  /** 和 requests 同順序：員工送出時看到的名字指紋 */
  tags: string[];
  /** 看得出是回傳碼、但內容不完整的筆數 */
  broken: number;
  /** 不完整的那幾筆，從代碼前面的訊息讀出來的名字；讀不到就不列 */
  brokenNames: string[];
}

/** 從任意文字（例如整段 LINE 對話）抓出所有回傳碼；同一人同月只留最新一筆 */
export function parseReturns(text: string): ParsedReturns {
  const latest = new Map<string, { req: LeaveRequest; tag: string }>();
  let broken = 0, from = 0;
  const brokenNames: string[] = [];
  const bad = (before: string): void => {
    broken++;
    const head = before.lastIndexOf('【排休回傳】');
    const name = head < 0 ? '' : (before.slice(head).split(/\r?\n/)[1] ?? '').trim().slice(0, 20);
    if (name && !brokenNames.includes(name)) brokenNames.push(name);
  };
  for (const m of text.matchAll(/SR1\.[A-Za-z0-9._-]+/g)) {
    const code = m[0], before = text.slice(from, m.index);
    from = m.index + code.length;
    const p = code.replace(/\.+$/, '').split('.');
    const body = p.slice(1, 8).join('.');
    if (p.length !== 9 || checksum(body) !== p[8]) { bad(before); continue; }
    const [, yymm, staffId, tag, off, annual, ts, note] = p as [string, string, string, string, string, string, string, string, string];
    const ym: YM = `20${yymm.slice(0, 2)}-${yymm.slice(2)}`;
    const offBits = parseInt(off, 36), annualBits = parseInt(annual, 36), at = parseInt(ts, 36) * 1000;
    // 時間要落在 2020 到 2100 年之間，超出的多半是代碼被改過
    if (!YM_RE.test(ym) || !ID.test(staffId) || !Number.isFinite(offBits + annualBits) || !(at >= 1577836800000 && at < 4102444800000)) { bad(before); continue; }
    const last = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5)), 0).getDate();
    const days: Record<ISODate, LeaveKind> = {};
    for (let d = 1; d <= last; d++) {
      const iso = `${ym}-${String(d).padStart(2, '0')}`;
      if ((annualBits >>> (d - 1)) & 1) days[iso] = 'annual';
      else if ((offBits >>> (d - 1)) & 1) days[iso] = 'off';
    }
    let text2 = '';
    try { text2 = note === '-' ? '' : fromB64(note).slice(0, 60); } catch { bad(before); continue; }
    const req: LeaveRequest = { staffId, ym, days, note: text2, submittedAt: new Date(at).toISOString() };
    const key = `${ym}:${staffId}`, prev = latest.get(key);
    if (!prev || prev.req.submittedAt <= req.submittedAt) latest.set(key, { req, tag });
  }
  return { requests: [...latest.values()].map((x) => x.req), tags: [...latest.values()].map((x) => x.tag), broken, brokenNames };
}
