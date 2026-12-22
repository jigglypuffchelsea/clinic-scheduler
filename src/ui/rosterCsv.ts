/** 班表下載檔。排法和「人員」檢視一樣：一列一個人、一欄一天，最後是工時和休假天數 */
import { monthDates } from '../domain/calendar';
import { ROLE_LABEL } from '../domain/defaults';
import { leaveKey } from '../domain/leave';
import { staffStats } from '../domain/rules';
import type { AppState, Assignment, Role, YM } from '../domain/types';
import { SESSION_IDS } from '../domain/types';
import { dayNum, wd, ymLabel } from './format';

export type CsvCell = string | number;

/** 職務順序和「人員」檢視一樣 */
const ROLES: Role[] = ['assistant', 'reception', 'floater', 'doctor'];
const inSession = (a: Assignment | undefined, id: string): boolean =>
  !!a && (a.doctors.includes(id) || a.assistants.includes(id) || a.receptionists.includes(id) || a.floaters.includes(id));

/**
 * 每一格：有上班寫當天的診別簡稱（早午晚），沒上班但請了假寫「休」或「特」，其他留空。
 * 休和應休分成兩欄：寫成「9/11」會被試算表當成日期。
 */
export function rosterRows(state: AppState, ym: YM): CsvCell[][] {
  const dates = monthDates(ym), stats = new Map(staffStats(state, ym).map((s) => [s.staffId, s]));
  const rows: CsvCell[][] = [
    [ymLabel(ym), ...dates.map(dayNum), '工時', '休天數', '應休天數'],
    ['人員', ...dates.map(wd), '', '', ''],
  ];
  for (const role of ROLES) {
    const list = state.staff.filter((p) => p.role === role && stats.has(p.id));
    if (!list.length) continue;
    rows.push([ROLE_LABEL[role], ...dates.map(() => ''), '', '', '']);
    for (const p of list) {
      const s = stats.get(p.id)!, leave = state.leaves[leaveKey(ym, p.id)];
      rows.push([
        p.active ? p.name : `${p.name}（已停用）`,
        ...dates.map((d) => {
          const mine = SESSION_IDS.filter((x) => inSession(state.schedule[d]?.[x], p.id));
          if (mine.length) return mine.map((x) => state.config.sessions[x].short).join('');
          const kind = leave?.days[d];
          return kind === 'annual' ? '特' : kind === 'off' ? '休' : '';
        }),
        Math.round(s.hours * 10) / 10, s.offDays, role === 'doctor' ? '' : s.offTarget,
      ]);
    }
  }
  return rows;
}

/** 試算表會把 = + - @ 開頭的內容當公式執行，姓名是使用者輸入，前面補單引號 */
const cell = (v: CsvCell): string =>
  typeof v === 'number' ? String(v) : `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;

/** 開頭的 BOM 讓 Excel 用 UTF-8 讀中文 */
export const toCsv = (rows: CsvCell[][]): string => '\uFEFF' + rows.map((r) => r.map(cell).join(',')).join('\r\n');
