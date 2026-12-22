import { signal } from '@preact/signals';
import { addDays, configOn, openSessionsOn } from '../domain/calendar';
import { ROLE_LABEL } from '../domain/defaults';
import { candidateStatus } from '../domain/rules';
import type { Role, SessionId } from '../domain/types';
import { SESSION_IDS } from '../domain/types';
import { Row, Switch } from './components';
import { longDate, num, SEVERITY, wd } from './format';
import { Icon } from './icons';
import { alerts, editSession, emptyAssignment, gaps, nameOf, ROLE_FIELD, select, selected, setDaySessions, staffById, state, togglePerson } from './store';

/** 目前展開候選名單的職務，key = 日期+診別+職務 */
const expanded = signal<string | null>(null);

export function SessionEditor({ showHeader }: { showHeader?: boolean }) {
  const sel = selected.value;
  if (!sel) return null;
  const { date, session } = sel, { config } = state.value;
  const open = openSessionsOn(config, date), a = state.value.schedule[date]?.[session] ?? emptyAssignment();
  const short = gaps(a), missing: Partial<Record<Role, number>> = { assistant: short.assistants, reception: short.receptionists };
  const related = alerts.value.filter((x) => x.date === date && (!x.sessionId || x.sessionId === session));
  const toggleSession = (s: SessionId) => {
    const next = open.includes(s) ? open.filter((x) => x !== s) : SESSION_IDS.filter((x) => x === s || open.includes(x));
    setDaySessions(date, next);
  };
  const step = (n: number) => { const d = addDays(date, n), o = openSessionsOn(config, d); select(d, o.includes(session) ? session : o[0] ?? 'm'); };

  return (
    <div class="editor">
      {showHeader ? (
        <header class="panel-head">
          <button type="button" class="icon-btn" aria-label="前一天" onClick={() => step(-1)}><Icon name="left" /></button>
          <h2>{longDate(date)}<small>週{wd(date)}</small></h2>
          <button type="button" class="icon-btn" aria-label="後一天" onClick={() => step(1)}><Icon name="right" /></button>
          <button type="button" class="icon-btn" aria-label="關閉編輯" onClick={() => (selected.value = null)}><Icon name="x" /></button>
        </header>
      ) : null}
      <div class="segmented" role="group" aria-label="診別">
        {SESSION_IDS.map((s) => (
          <button key={s} type="button" aria-pressed={s === session} onClick={() => select(date, s)}>
            {config.sessions[s].name}{open.includes(s) ? null : <span class="seg-off">休</span>}
          </button>
        ))}
      </div>

      {related.length ? (
        <ul class="inline-alerts">{related.map((x) => (
          <li key={x.id} class={x.severity}><Icon name={SEVERITY[x.severity].icon} size={16} /><span>{x.message}{x.suggestion ? <small>{x.suggestion}</small> : null}</span></li>
        ))}</ul>
      ) : null}

      {open.includes(session) ? (
        <>
          <p class="editor-time">{configOn(config, date).sessions[session].start} 至 {configOn(config, date).sessions[session].end}</p>
          {(['doctor', 'assistant', 'reception', 'floater'] as Role[]).map((role) => <RoleSection key={role} role={role} missing={missing[role] ?? 0} />)}
          <div class="group-body flat">
            <Row title="鎖定這一診" note="重新自動排班時，這一診不會被改動。">
              <Switch label="鎖定這一診" checked={!!a.locked} onChange={(locked) => editSession(date, session, (x) => ({ ...x, locked }))} />
            </Row>
          </div>
        </>
      ) : <p class="panel-empty">這一診休診，沒有人需要排班。</p>}

      <div class="group-body flat">
        {SESSION_IDS.map((s) => (
          <Row key={s} title={`這天開${config.sessions[s].name}`}><Switch label={`這天開${config.sessions[s].name}`} checked={open.includes(s)} onChange={() => toggleSession(s)} /></Row>
        ))}
        {open.length > 1 ? <Row title="整天休診"><button type="button" class="btn small" onClick={() => setDaySessions(date, [])}>這天全關</button></Row> : null}
      </div>
    </div>
  );
}

function RoleSection({ role, missing }: { role: Role; missing: number }) {
  const { date, session, staffId } = selected.value!;
  const a = state.value.schedule[date]?.[session] ?? emptyAssignment(), ids = a[ROLE_FIELD[role]];
  const key = date + session + role;
  const isOpen = expanded.value === key || (missing > 0 && expanded.value !== `-${key}`);
  const list = isOpen ? candidateStatus(state.value, date, session, role).filter((c) => !ids.includes(c.staffId)) : [];
  if (role === 'floater' && !ids.length && !state.value.staff.some((s) => s.role === 'floater' && s.active)) return null;
  return (
    <section class="role">
      <div class="role-head">
        <h3>{ROLE_LABEL[role]}</h3>
        {missing ? <span class="miss">還缺 {missing} 位</span> : <span class="muted">{ids.length} 位</span>}
        <button type="button" class="link" aria-expanded={isOpen} onClick={() => (expanded.value = isOpen ? `-${key}` : key)}>{isOpen ? '收合' : '加人'}</button>
      </div>
      {ids.length ? (
        <div class="chips">{ids.map((id) => (
          <button key={id} type="button" class={`chip ${id === staffId ? 'focus' : ''}`} aria-label={`把${nameOf(id)}移出這一診`}
            onClick={() => { const p = staffById.value.get(id); p ? togglePerson(date, session, p) : editSession(date, session, (x) => ({ ...x, [ROLE_FIELD[role]]: ids.filter((y) => y !== id) })); }}>
            {nameOf(id)}<Icon name="x" size={14} />
          </button>
        ))}</div>
      ) : null}
      {isOpen ? (
        <ul class="candidates">
          {list.map((c) => (
            <li key={c.staffId}><button type="button" class={c.level} onClick={() => togglePerson(date, session, staffById.value.get(c.staffId)!)}>
              <Icon name="plus" size={16} />
              <span class="cand-name">{nameOf(c.staffId)}{c.reasons.length ? <small>{c.reasons.join('、')}</small> : null}</span>
              <span class="cand-hours">{num(c.monthHours)} 小時</span>
            </button></li>
          ))}
          {!list.length ? <li class="muted pad">沒有其他{ROLE_LABEL[role]}可以加</li> : null}
        </ul>
      ) : null}
    </section>
  );
}
