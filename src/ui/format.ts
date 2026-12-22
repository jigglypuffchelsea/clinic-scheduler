import { weekdayOf } from '../domain/calendar';
import type { ISODate, Severity, YM } from '../domain/types';

const WD = '日一二三四五六';
export const dayNum = (d: ISODate): number => Number(d.slice(8));
export const wd = (d: ISODate): string => WD[weekdayOf(d)]!;
/** 1/12（二） */
export const md = (d: ISODate): string => `${Number(d.slice(5, 7))}/${dayNum(d)}（${wd(d)}）`;
export const longDate = (d: ISODate): string => `${Number(d.slice(5, 7))} 月 ${dayNum(d)} 日`;
export const ymLabel = (ym: YM): string => `${Number(ym.slice(0, 4))} 年 ${Number(ym.slice(5))} 月`;
export const num = (n: number): string => String(Math.round(n * 10) / 10);
/** 「助理 A」在已標明職務的地方只顯示「A」；真實姓名不動 */
export const shortName = (name: string): string => name.replace(/^(醫師|助理|櫃檯|流動)\s*(?=\S)/, '');
export const SEVERITY: Record<Severity, { label: string; icon: 'alert' | 'coins' | 'info' }> = {
  critical: { label: '要處理', icon: 'alert' },
  cost: { label: '要加給', icon: 'coins' },
  notice: { label: '提醒', icon: 'info' },
};
/** 月曆格子窄，國定假日用短名 */
export const holidayShort = (name: string): string =>
  name.replace('中華民國', '').replace('暨金門古寧頭大捷', '').replace(/（.*）$/, '').replace('孔子誕辰紀念日／', '');
