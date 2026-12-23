import { signal } from '@preact/signals';
import { addDays, configOn, openSessionsOn } from '../domain/calendar';
import { ROLE_LABEL } from '../domain/defaults';
import { prefOf } from '../domain/pairing';
import { candidateStatus } from '../domain/rules';
import type { Role, SessionId } from '../domain/types';
import { SESSION_IDS } from '../domain/types';
import { Row, Switch } from './components';
import { longDate, num, SEVERITY, wd } from './format';
import { Icon } from './icons';
import { alerts, editSession, emptyAssignment, gaps, nameOf, pairingOn, pairsOf, pickHelper, ROLE_FIELD, select, selected, setDaySessions, showAssistGap, staffById, state, togglePerson } from './store';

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
          {(['doctor', 'assistant', 'reception', 'floater'] as Role[]).map((role) => (pairingOn.value && role === 'assistant'
            ? <PairSection key={role} missing={missing.assistant ?? 0} /> : <RoleSection key={role} role={role} missing={missing[role] ?? 0} />))}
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

/** 把人移出這一診。名單上已經沒有這個人（被移除了）也拿得掉 */
function takeOut(id: string, role: Role): void {
  const { date, session } = selected.value!, p = staffById.value.get(id);
  if (p) togglePerson(date, session, p);
  else editSession(date, session, (x) => ({ ...x, [ROLE_FIELD[role]]: x[ROLE_FIELD[role]].filter((y) => y !== id) }));
}

const PREF_RANK = { fixed: 0, ok: 1, no: 2 }, LEVEL_RANK = { ok: 0, warn: 1, blocked: 2 };

/** 搭配模式：一位醫師一列，直接看到誰跟誰，也在這裡選人、換人 */
function PairSection({ missing }: { missing: number }) {
  const { date, session, staffId } = selected.value!;
  const a = state.value.schedule[date]?.[session] ?? emptyAssignment(), { rows, extra } = pairsOf(a), gap = showAssistGap.value;
  const firstGap = gap ? rows.find((r) => r.missing)?.doctorId : undefined;
  const others = extra.filter((id) => a.assistants.includes(id)), otherKey = `${date}${session}pair-other`;
  const otherOpen = expanded.value === otherKey || (!rows.length && expanded.value !== `-${otherKey}`);
  const chip = (id: string, role: Role, tag?: string, bad?: boolean) => (
    <button key={id} type="button" class={`chip ${id === staffId ? 'focus' : ''} ${bad ? 'bad' : ''}`} aria-label={`把${nameOf(id)}移出這一診${tag ? `（${tag}）` : ''}`} onClick={() => takeOut(id, role)}>
      {nameOf(id)}{tag ? <small>{tag}</small> : null}<Icon name="x" size={14} />
    </button>
  );
  return (
    <section class="role pairs">
      <div class="role-head"><h3>跟診搭配</h3>{missing ? <span class="miss">還缺 {missing} 位</span> : <span class="muted">{rows.length} 位醫師</span>}</div>
      {rows.map((row) => {
        const key = `${date}${session}pair:${row.doctorId}`, isOpen = expanded.value === key || (row.doctorId === firstGap && expanded.value !== `-${key}`);
        const action = row.missing ? '選人' : '換人';
        return (
          <div key={row.doctorId} class="pair-row">
            <div class="pair-line">
              <span class="pair-doc">{nameOf(row.doctorId)}</span>
              <span class="chips">
                {row.helpers.map((h) => chip(h.id, a.assistants.includes(h.id) ? 'assistant' : 'floater', h.pref === 'no' ? '設定不符' : h.sub ? '代班' : undefined, h.pref === 'no'))}
                {gap && row.missing ? <span class="miss">缺{row.missing > 1 ? ` ${row.missing} 位` : ''}</span> : null}
              </span>
              <button type="button" class="link" aria-expanded={isOpen} aria-label={`${nameOf(row.doctorId)}的跟診，${isOpen ? '收合名單' : action}`}
                onClick={() => (expanded.value = isOpen ? `-${key}` : key)}>{isOpen ? '收合' : action}</button>
            </div>
            {isOpen ? <PairCandidates doctorId={row.doctorId} /> : null}
          </div>
        );
      })}
      <div class="pair-row">
        <div class="pair-line">
          <span class="pair-doc muted">{rows.length ? '其他助理' : '還沒有醫師'}</span>
          <span class="chips">{others.map((id) => chip(id, 'assistant'))}</span>
          <button type="button" class="link" aria-expanded={otherOpen} aria-label={otherOpen ? '收合助理名單' : '加助理，不指定醫師'} onClick={() => (expanded.value = otherOpen ? `-${otherKey}` : otherKey)}>{otherOpen ? '收合' : '加人'}</button>
        </div>
        {otherOpen ? (
          <ul class="candidates">
            {candidateStatus(state.value, date, session, 'assistant').filter((c) => !a.assistants.includes(c.staffId)).map((c) => (
              <li key={c.staffId}><button type="button" class={c.level} onClick={() => togglePerson(date, session, staffById.value.get(c.staffId)!)}>
                <Icon name="plus" size={16} />
                <span class="cand-name">{nameOf(c.staffId)}{c.reasons.length ? <small>{c.reasons.join('、')}</small> : null}</span>
                <span class="cand-hours">{num(c.monthHours)} 小時</span>
              </button></li>
            ))}
            {a.assistants.length >= state.value.staff.filter((x) => x.role === 'assistant' && x.active).length ? <li class="muted pad">沒有其他跟診助理可以加</li> : null}
          </ul>
        ) : null}
      </div>
    </section>
  );
}

/** 這位醫師可以選誰跟診：固定搭配的排最前面，設定為不搭配的排最後 */
function PairCandidates({ doctorId }: { doctorId: string }) {
  const { date, session } = selected.value!;
  const a = state.value.schedule[date]?.[session] ?? emptyAssignment(), { rows } = pairsOf(a), doctor = staffById.value.get(doctorId);
  const mine = rows.find((r) => r.doctorId === doctorId)?.helpers.map((h) => h.id) ?? [];
  const withDoctor = new Map(rows.flatMap((r) => r.helpers.map((h) => [h.id, r.doctorId] as const)));
  const here = new Set([...a.assistants, ...a.floaters]);
  const list = (['assistant', 'floater'] as const).flatMap((role, order) => candidateStatus(state.value, date, session, role).map((c) => ({ c, order })))
    .filter(({ c }) => !mine.includes(c.staffId))
    .map((x) => ({ ...x, pref: prefOf(doctor, staffById.value.get(x.c.staffId)), inside: here.has(x.c.staffId) }))
    .sort((x, y) => PREF_RANK[x.pref] - PREF_RANK[y.pref] || (x.inside ? 0 : LEVEL_RANK[x.c.level]) - (y.inside ? 0 : LEVEL_RANK[y.c.level]) || x.order - y.order);
  return (
    <ul class="candidates">
      {list.map(({ c, pref, inside }) => {
        const other = withDoctor.get(c.staffId);
        // 搭配設定和「已經在這一診」是說明，不是警告，用不同顏色和排班的提醒分開
        const tag = pref === 'fixed' ? '固定搭配' : pref === 'no' ? '設定為不搭配' : '', where = inside ? (other ? `這一診跟${nameOf(other)}` : '已經在這一診') : '', reasons = inside ? [] : c.reasons;
        return (
          <li key={c.staffId}><button type="button" class={pref === 'no' ? 'warn' : inside ? 'ok' : c.level} onClick={() => { pickHelper(date, session, doctorId, staffById.value.get(c.staffId)!); expanded.value = `-${date}${session}pair:${doctorId}`; }}>
            <Icon name={inside ? 'swap' : 'plus'} size={16} />
            <span class="cand-name">{nameOf(c.staffId)}
              {tag || where ? <small class={pref === 'fixed' ? 'good' : pref === 'no' ? '' : 'plain'}>{[tag, where].filter(Boolean).join('，')}</small> : null}
              {reasons.length ? <small>{reasons.join('、')}</small> : null}
            </span>
            <span class="cand-hours">{num(c.monthHours)} 小時</span>
          </button></li>
        );
      })}
      {!list.length ? <li class="muted pad">沒有其他人可以選</li> : null}
    </ul>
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
            onClick={() => takeOut(id, role)}>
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
