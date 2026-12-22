import { signal } from '@preact/signals';
import { addMonths } from '../domain/calendar';
import { HOUR_SYSTEM_LABEL, HOUR_SYSTEMS, ROLE_LABEL } from '../domain/defaults';
import type { Role, StaffStats } from '../domain/types';
import { Segmented } from './components';
import { md, num, ymLabel } from './format';
import { Icon } from './icons';
import { goMonth, monthPlanned, staffById, state, stats, ym } from './store';

type Filter = 'all' | Role;
type SortKey = 'hours' | 'overtimeHours' | 'workDays' | 'longestStreak' | 'eveningSessions' | 'offDays';
const filter = signal<Filter>('all');
const sort = signal<{ key: SortKey; desc: boolean }>({ key: 'hours', desc: true });

const COLS: { key: SortKey; label: string }[] = [
  { key: 'hours', label: '工時' }, { key: 'overtimeHours', label: '加班' }, { key: 'workDays', label: '上班天數' },
  { key: 'offDays', label: '休／應休' }, { key: 'longestStreak', label: '最長連續' }, { key: 'eveningSessions', label: '晚診' },
];

export function HoursPage() {
  const { key, desc } = sort.value;
  const rows = stats.value
    .filter((s) => filter.value === 'all' || staffById.value.get(s.staffId)?.role === filter.value)
    .sort((a, b) => (desc ? b[key] - a[key] : a[key] - b[key]));
  const max = Math.max(1, ...rows.map((r) => r.hours));
  const cap = state.value.rules['C-STREAK'].value ?? 5;
  return (
    <div class="page">
      <header class="page-head">
        <div class="month-title"><h1>{ymLabel(ym.value)}工時</h1>
          <div class="month-nav">
            <button type="button" class="icon-btn" aria-label="上個月" onClick={() => goMonth(addMonths(ym.value, -1))}><Icon name="left" /></button>
            <button type="button" class="icon-btn" aria-label="下個月" onClick={() => goMonth(addMonths(ym.value, 1))}><Icon name="right" /></button>
          </div>
        </div>
      </header>
      <div class="toolbar">
        <Segmented<Filter> label="職務" value={filter.value} onChange={(v) => (filter.value = v)}
          options={[{ id: 'all', label: '全部' }, { id: 'assistant', label: '助理' }, { id: 'reception', label: '櫃檯' }, { id: 'doctor', label: '醫師' }]} />
        <p class="toolbar-note">依各診實際起訖時間計算，工時制度：{HOUR_SYSTEM_LABEL[state.value.config.hourSystem]}</p>
      </div>
      {!monthPlanned.value ? <div class="card pad empty"><h2>這個月還沒排班</h2><p>排好班之後，這裡會算出每個人的工時、加班和休假天數。</p><a class="btn blue-soft" href="#/roster">去排班</a></div> : (
        <div class="card scroll-x" tabIndex={0} role="region" aria-label="工時表，可左右捲動">
          <table class="hours">
            <thead><tr><th scope="col">人員</th>
              {COLS.map((c) => (
                <th key={c.key} scope="col" aria-sort={key === c.key ? (desc ? 'descending' : 'ascending') : 'none'}>
                  <button type="button" onClick={() => (sort.value = { key: c.key, desc: key === c.key ? !desc : true })}>{c.label}{key === c.key ? <span class={desc ? '' : 'flip'}><Icon name="down" size={14} /></span> : null}</button>
                </th>
              ))}
              <th scope="col">每週工時</th></tr></thead>
            <tbody>{rows.map((r) => <HoursRow key={r.staffId} r={r} max={max} cap={cap} />)}</tbody>
          </table>
        </div>
      )}
      <p class="fine">醫師多半不適用勞基法，只統計工時，不算加班。每週工時會把跨月的那幾天一起算。</p>
    </div>
  );
}

function HoursRow({ r, max, cap }: { r: StaffStats; max: number; cap: number }) {
  const p = staffById.value.get(r.staffId);
  if (!p) return null;
  const law = p.underLaborLaw, system = HOUR_SYSTEMS[p.partTime ? 'normal' : state.value.config.hourSystem], weekCap = system.weeklyCap ?? Infinity;
  return (
    <tr>
      <th scope="row">{p.name}<small>{ROLE_LABEL[p.role]}</small></th>
      <td><b>{num(r.hours)}</b><span class="hbar" aria-hidden="true"><i style={{ transform: `scaleX(${r.hours / max})` }} /></span></td>
      <td class={law && r.overtimeHours > 0 ? 'warn-text' : ''}>{law ? num(r.overtimeHours) : '–'}</td>
      <td>{r.workDays}</td>
      <td class={law && r.offDays < r.offTarget ? 'warn-text' : ''}>{law ? `${r.offDays}／${r.offTarget}` : r.offDays}</td>
      <td class={law && r.longestStreak > cap ? 'warn-text' : ''}>{r.longestStreak} 天</td>
      <td>{r.eveningSessions}</td>
      <td><span class="weeks">{r.weeks.map((w) => <i key={w.start} class={law && w.hours > weekCap ? 'over' : ''} title={`${md(w.start)}起`}>{num(w.hours)}</i>)}</span></td>
    </tr>
  );
}
