import { addDays, monthDates, weekdayOf } from '../domain/calendar';
import type { ISODate, LeaveForm, LeaveKind } from '../domain/types';
import { dayNum, longDate, wd } from './format';

/** 選排休用的整月日曆。沒休的日子會連成「連續上班帶」，超過上限變橘色 */
export function LeaveCalendar({ form, carryStreak, picks, onToggle }: {
  form: LeaveForm; carryStreak: number; picks: Record<ISODate, LeaveKind>; onToggle: (d: ISODate) => void;
}) {
  const dates = monthDates(form.ym), closed = new Set(form.closed), hol = new Map(form.holidays.map((h) => [h.d, h.name]));
  const lead = (weekdayOf(dates[0]!) - form.weekStart + 7) % 7;
  const works = (d: ISODate) => !closed.has(dayNum(d)) && !picks[d];
  const over = new Set<ISODate>();
  let run: ISODate[] = [], carry = carryStreak;
  const flush = () => { if (run.length + carry > form.maxStreak) run.forEach((d) => over.add(d)); run = []; carry = 0; };
  dates.forEach((d) => (works(d) ? run.push(d) : flush()));
  flush();
  const col = (d: ISODate) => (weekdayOf(d) - form.weekStart + 7) % 7;

  return (
    <div class="leave-cal">
      <div class="leave-cal-head" aria-hidden="true">{Array.from({ length: 7 }, (_, i) => <span key={i}>{'日一二三四五六'[(i + form.weekStart) % 7]}</span>)}</div>
      <div class="leave-cal-grid">
        {Array.from({ length: lead }, (_, i) => <span key={`x${i}`} />)}
        {dates.map((d) => {
          const isClosed = closed.has(dayNum(d)), kind = picks[d], w = works(d), h = hol.get(dayNum(d));
          const prev = addDays(d, -1), next = addDays(d, 1);
          const joinL = w && col(d) > 0 && (dayNum(d) > 1 ? works(prev) : false), joinR = w && col(d) < 6 && dayNum(d) < dates.length && works(next);
          const status = isClosed ? '休診，自動算休' : kind === 'off' ? '已選排休' : kind === 'annual' ? '已選特休' : over.has(d) ? '上班，連續太多天' : '上班';
          return (
            <button key={d} type="button" disabled={isClosed} aria-pressed={!!kind} aria-label={`${longDate(d)}週${wd(d)}${h ? `，${h}` : ''}，${status}`}
              class={`lday ${isClosed ? 'closed' : ''} ${kind ?? ''} ${w ? 'work' : ''} ${over.has(d) ? 'over' : ''} ${joinL ? 'jl' : ''} ${joinR ? 'jr' : ''}`}
              onClick={() => onToggle(d)}>
              <span class="lnum">{dayNum(d)}</span>
              <span class="lcap">{kind === 'off' ? '休' : kind === 'annual' ? '特休' : isClosed ? '休診' : h ? '國假' : ''}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
