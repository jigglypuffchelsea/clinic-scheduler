/**
 * 自動排班的基準：沒開「醫師固定搭配跟診助理」的診所，排出來的班表必須和加這個功能之前逐格相同。
 * 這裡的指紋是在加功能之前的版本上算出來的；任何一格不同，指紋就會變。
 */
import { describe, expect, it } from 'vitest';
import { autoSchedule } from '../src/domain/autoSchedule';
import { monthDates } from '../src/domain/calendar';
import type { AppState, AutoScheduleResult, YM } from '../src/domain/types';
import { freshState, setLeave } from './helpers';

/** 只看四份名單、鎖定、缺額與說明，不受之後新增的選填欄位影響 */
export function fingerprint(r: AutoScheduleResult): string {
  const parts: string[] = [];
  for (const date of Object.keys(r.days).sort()) {
    for (const sid of ['m', 'a', 'e'] as const) {
      const a = r.days[date][sid];
      parts.push(`${date}${sid}:${a.doctors.join(',')}|${a.assistants.join(',')}|${a.receptionists.join(',')}|${a.floaters.join(',')}|${a.locked ? 1 : 0}`);
    }
  }
  parts.push(JSON.stringify(r.shortages), JSON.stringify(r.notes));
  let h = 0x811c9dc5;
  const text = parts.join('\n');
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export const CASES: { name: string; ym: YM; seed?: number; build: () => AppState }[] = [
  { name: '預設資料 2027-01', ym: '2027-01', build: freshState },
  { name: '預設資料 2027-01 seed 1', ym: '2027-01', seed: 1, build: freshState },
  { name: '預設資料 2027-02', ym: '2027-02', build: freshState },
  { name: '預設資料 2026-08', ym: '2026-08', build: freshState },
  { name: '預設資料 2026-08 seed 7', ym: '2026-08', seed: 7, build: freshState },
  {
    name: '5 位助理同一天排休（動用流動）', ym: '2026-08', build: () => {
      const s = freshState();
      for (const id of ['a1', 'a2', 'a3', 'a4', 'a5']) setLeave(s, id, { '2026-08-03': 'off' });
      return s;
    },
  },
  {
    name: '只剩 3 位助理（流動頂班）', ym: '2026-08', build: () => {
      const s = freshState();
      for (const id of ['a4', 'a5', 'a6', 'a7']) s.staff.find((x) => x.id === id)!.active = false;
      return s;
    },
  },
  { name: '每位醫師配 2 位助理', ym: '2026-08', build: () => { const s = freshState(); s.rules['C-ASSIST'].value = 2; return s; } },
  { name: '每位醫師配 0.5 位助理', ym: '2026-08', build: () => { const s = freshState(); s.rules['C-ASSIST'].value = 0.5; return s; } },
  { name: '關掉跟診助理規則', ym: '2026-08', build: () => { const s = freshState(); s.rules['C-ASSIST'].enabled = false; return s; } },
  {
    name: '流動整個月請假、每位醫師 2 位助理', ym: '2026-08', build: () => {
      const s = freshState();
      s.rules['C-ASSIST'].value = 2;
      setLeave(s, 'f1', Object.fromEntries(monthDates('2026-08').map((d) => [d, 'off' as const])));
      return s;
    },
  },
  {
    name: '有鎖定的診', ym: '2026-08', build: () => {
      const s = freshState();
      const first = autoSchedule(s, '2026-08');
      s.schedule = { ...first.days };
      s.schedule['2026-08-04'] = { ...s.schedule['2026-08-04'], m: { ...s.schedule['2026-08-04'].m, assistants: ['a7'], locked: true } };
      return s;
    },
  },
];

export const BASELINE: Record<string, string> = {
  '預設資料 2027-01': '7f8a0ff3',
  '預設資料 2027-01 seed 1': 'd85370ab',
  '預設資料 2027-02': '13c5a192',
  '預設資料 2026-08': '29e0b4b8',
  '預設資料 2026-08 seed 7': '92777d5d',
  '5 位助理同一天排休（動用流動）': 'da59f7a2',
  '只剩 3 位助理（流動頂班）': '9ac82c42',
  '每位醫師配 2 位助理': 'fc719da4',
  '每位醫師配 0.5 位助理': 'bbcbd64e',
  '關掉跟診助理規則': '29e0b4b8',
  '流動整個月請假、每位醫師 2 位助理': '46b98880',
  '有鎖定的診': 'd2016925',
};

describe('沒開配對功能時，自動排班結果和以前逐格相同', () => {
  for (const c of CASES) {
    it(c.name, () => {
      expect(fingerprint(autoSchedule(c.build(), c.ym, c.seed))).toBe(BASELINE[c.name]);
    });
  }
});
