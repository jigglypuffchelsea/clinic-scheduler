import { computed, signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import { addDays, addMonths, holidayOn, monthDates, observedHolidayOn, openSessionsOn, weekdayOf } from '../domain/calendar';
import { leaveKey } from '../domain/leave';
import { ROLE_LABEL } from '../domain/defaults';
import type { Alert, Assignment, ISODate, Role, SessionId, Severity } from '../domain/types';
import { SESSION_IDS } from '../domain/types';
import { HolidayGap, Segmented, SessionTag, Sheet } from './components';
import { SessionEditor } from './SessionEditor';
import { dayNum, holidayShort, longDate, md, num, SEVERITY, shortName, wd, ymLabel } from './format';
import { Icon } from './icons';
import { rosterRows, toCsv } from './rosterCsv';
import {
  activeStaff, alerts, asking, canUndo, clearMonth, download, gaps, goMonth, manualSlots, meta, monthPlanned, nameOf, pairingOn, pairsOf, peopleIn, requestAuto, rosterStaff, runAuto, select, selected,
  showAssistGap, state, stats, today, troubled, undo, ym,
} from './store';
import { isNarrow } from './viewport';

type View = 'month' | 'table' | 'people';
const view = signal<View>('month');
const menuOpen = signal(false);

/** 每一格有沒有要處理的事，key = 日期+診別 */
const issueMap = computed(() => {
  const m = new Map<string, Severity>();
  const rank = { critical: 0, cost: 1, notice: 2 };
  const put = (k: string, s: Severity) => { const cur = m.get(k); if (!cur || rank[s] < rank[cur]) m.set(k, s); };
  for (const a of alerts.value) {
    if (a.sessionId) put(a.date + a.sessionId, a.severity);
    // 以天或週計算的警示沒有診別，標在那個人當天上的診
    else if (a.staffId) for (const s of SESSION_IDS) if (peopleIn(state.value.schedule[a.date]?.[s]).includes(a.staffId)) put(a.date + s, a.severity);
  }
  return m;
});

/** 格子右上角的記號：形狀和顏色都不同，不只靠顏色分 */
const Mark = ({ issue }: { issue?: Severity | undefined }) =>
  issue ? <span class={`mark ${issue}`}><Icon name={SEVERITY[issue].icon} size={14} /></span> : null;

export function RosterPage() {
  const sel = selected.value;
  // 收起時仍可點任何一診：右側暫時打開編輯，關掉就回到放大的班表
  const wide = meta.value.wide && !sel && !isNarrow.value;
  // 從警示清單點過來時，把那一格捲進畫面
  useEffect(() => {
    if (!sel) return;
    peekDay.value = sel.date;
    document.querySelector('.panel')?.scrollTo(0, 0);
    document.querySelector('.roster-main :is(.slot, .tcell, .pcell).on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [sel?.date, sel?.session, sel?.staffId]);
  // 用鍵盤打開編輯時，焦點跟著進到右側；Esc 或關掉後回到原本那一格。滑鼠操作不移動焦點
  const opener = useRef<HTMLElement | null>(null), editing = !!sel && !isNarrow.value;
  useEffect(() => {
    if (!editing) return;
    const from = document.activeElement as HTMLElement | null, byKey = !!from?.matches('.roster-main :focus-visible');
    opener.current = byKey ? from : null;
    if (byKey) document.querySelector<HTMLElement>('.panel .panel-head button')?.focus({ preventScroll: true });
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !menuOpen.value && !document.querySelector('dialog[open]')) selected.value = null; };
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('keydown', esc);
      const back = opener.current;
      if (back?.isConnected && !document.activeElement?.closest('.roster-main')) back.focus({ preventScroll: true });
    };
  }, [editing]);
  return (
    <div class={`roster ${isNarrow.value ? 'is-narrow' : wide ? 'is-wide' : ''}`}>
      <div class="roster-main">
        <Header />
        {meta.value.sample ? <SampleBanner /> : null}
        <HolidayGap />
        {!monthPlanned.value ? <NotPlanned /> : null}
        <Toolbar />
        {view.value === 'table' ? <TableView /> : view.value === 'people' ? <PeopleView /> : isNarrow.value ? <CompactMonth /> : <MonthView />}
      </div>
      {isNarrow.value ? (
        <>
          <AlertList />
          <Figures />
          {sel ? (
            <Sheet title={`${longDate(sel.date)}・週${wd(sel.date)}`} onClose={() => (selected.value = null)}><SessionEditor /></Sheet>
          ) : null}
        </>
      ) : wide ? null : (
        <aside class="panel" aria-label={sel ? '編輯班別' : '要處理的事'}>
          {sel ? <SessionEditor showHeader /> : <AlertList />}
        </aside>
      )}
      {asking.value ? <AskSheet kind={asking.value} /> : null}
      {monthPlanned.value ? <div class="print-only" aria-hidden="true"><h1>{ymLabel(ym.value)}班表</h1><MonthView /></div> : null}
    </div>
  );
}

function Header() {
  return (
    <header class="page-head">
      <div class="month-title">
        <h1>{ymLabel(ym.value)}</h1>
        <div class="month-nav">
          <button type="button" class="icon-btn" aria-label="上個月" onClick={() => goMonth(addMonths(ym.value, -1))}><Icon name="left" /></button>
          <button type="button" class="icon-btn" aria-label="下個月" onClick={() => goMonth(addMonths(ym.value, 1))}><Icon name="right" /></button>
        </div>
      </div>
      <div class="page-actions">
        <button type="button" class="icon-btn" aria-label="復原上一步" title="復原上一步" disabled={!canUndo.value} onClick={undo}><Icon name="undo" /></button>
        <MoreMenu />
        <button type="button" class="btn primary" onClick={requestAuto}><Icon name="wand" size={18} />自動排班</button>
      </div>
    </header>
  );
}

function AskSheet({ kind }: { kind: 'auto' | 'redo' | 'clear' }) {
  const close = () => (asking.value = null), go = (fn: () => void) => () => { close(); fn(); };
  if (kind === 'redo') {
    const bad = troubled(), n = bad.size;
    return (
      <Sheet title={`${ymLabel(ym.value)}已經排過班了`} onClose={close}>
        <p>{n ? `有 ${n} 診缺人，或排到要休的人。只補這幾診的話，其他人的班不會變。` : '目前沒有缺人，也沒有排到要休的人。'}</p>
        <p>整個月重排，沒鎖定的診可能都會換人。班表已經發給員工的話，要重新通知大家。</p>
        <div class="btn-row"><button type="button" class={`btn ${n ? '' : 'danger'}`} onClick={go(() => runAuto())}>整個月重排</button>
          {n ? <button type="button" class="btn primary" onClick={go(() => runAuto(false, bad))}>只補這 {n} 診</button> : <button type="button" class="btn primary" onClick={close}>先不要</button>}</div>
      </Sheet>
    );
  }
  return kind === 'auto' ? (
    <Sheet title={`有 ${manualSlots()} 診已經手動排了人`} onClose={close}>
      <p>保留的話，這幾診會鎖定，自動排班只排其他的。</p>
      <div class="btn-row"><button type="button" class="btn" onClick={go(() => runAuto())}>全部重排</button><button type="button" class="btn primary" onClick={go(() => runAuto(true))}>保留，排其他的</button></div>
    </Sheet>
  ) : (
    <Sheet title={`清空 ${ymLabel(ym.value)}的班表？`} onClose={close}>
      <p>這個月排好的班會全部拿掉，包含鎖定的診。員工的排休會留著。</p>
      <div class="btn-row"><button type="button" class="btn" onClick={close}>取消</button><button type="button" class="btn danger-fill" onClick={go(clearMonth)}>清空這個月</button></div>
    </Sheet>
  );
}

function MoreMenu() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen.value) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent) {
        if (e.key !== 'Escape') return;
        menuOpen.value = false;
        ref.current?.querySelector('button')?.focus();
      } else if (!ref.current?.contains(e.target as Node)) menuOpen.value = false;
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close); };
  }, [menuOpen.value]);
  const run = (fn: () => void) => () => { menuOpen.value = false; fn(); };
  return (
    <div class="menu-wrap" ref={ref}>
      <button type="button" class="btn" aria-expanded={menuOpen.value} onClick={() => (menuOpen.value = !menuOpen.value)}>輸出<Icon name="down" size={16} /></button>
      {menuOpen.value ? (
        <div class="menu">
          <button type="button" onClick={run(printRoster)}><Icon name="printer" size={18} />列印月曆或存成 PDF</button>
          <button type="button" onClick={run(exportCsv)}><Icon name="dl" size={18} />下載 Excel 可開的 CSV</button>
          <button type="button" class="danger" disabled={!monthPlanned.value} onClick={run(() => (asking.value = 'clear'))}><Icon name="trash" size={18} />清空這個月的班表</button>
        </div>
      ) : null}
    </div>
  );
}

/** 先讓選單關起來再叫出列印視窗 */
const printRoster = (): void => { setTimeout(() => window.print(), 60); };

export function exportCsv(): void {
  download(`班表_${ym.value}.csv`, toCsv(rosterRows(state.value, ym.value)), 'text/csv');
}

function SampleBanner() {
  return (
    <div class="banner">
      <p><strong>這是範例資料。</strong>人員和門診都是假的，可以先隨意按按看。</p>
      <a class="btn small" href="#/settings">換成我的診所</a>
    </div>
  );
}

function NotPlanned() {
  const got = activeStaff.value.filter((s) => state.value.leaves[leaveKey(ym.value, s.id)]).length;
  if (!activeStaff.value.length) return (
    <div class="banner">
      <p><strong>先新增人員和門診。</strong>填好醫師、助理、櫃檯和每週門診，才能自動排班。</p>
      <a class="btn small" href="#/settings">去設定</a>
    </div>
  );
  return (
    <div class="banner">
      <p><strong>{ymLabel(ym.value)}還沒排班。</strong>{got ? `已收到 ${got} 人的排休，` : '還沒收到任何人的排休，'}按「自動排班」就會帶入固定門診並配好人。</p>
      {got ? null : <a class="btn small" href="#/leave">先收排休</a>}
    </div>
  );
}

function Figures() {
  const open = monthDates(ym.value).reduce((n, d) => n + openSessionsOn(state.value.config, d).length, 0);
  const people = stats.value.filter((s) => s.sessions > 0);
  const hours = people.reduce((n, s) => n + s.hours, 0);
  return (
    <dl class="figures">
      <div><dt>營業診次</dt><dd>{open}</dd></div>
      <div><dt>排班人數</dt><dd>{people.length}</dd></div>
      <div><dt>總工時</dt><dd>{num(hours)}</dd></div>
    </dl>
  );
}

/** 收起或打開右側面板，焦點跟著移到另一顆按鈕，鍵盤使用者不會迷路 */
function setWide(wide: boolean): void {
  meta.value = { ...meta.value, wide };
  requestAnimationFrame(() => document.querySelector<HTMLElement>(wide ? '.status-pill' : '.panel-close')?.focus({ preventScroll: true }));
}

/** 一句話說有沒有事要處理。手機點了捲到清單；桌機收起面板時，點了把面板打開 */
function StatusPill() {
  const narrow = isNarrow.value, notes = meta.value.notes[ym.value]?.length ?? 0;
  if (!monthPlanned.value && narrow) return null;
  const n = alerts.value.filter((a) => a.severity === 'critical').length, rest = alerts.value.length - n;
  const [tone, icon, text] = !monthPlanned.value ? ['plain', 'info', '要處理的事'] as const : n ? ['critical', 'alert', `${n} 件要處理${rest ? `，另有 ${rest} 則提醒` : ''}`] as const
    : rest ? ['cost', 'info', `沒有違規或缺人，有 ${rest} 則提醒`] as const : ['good', 'okCircle', notes ? `沒有違規或缺人，有 ${notes} 則說明` : '沒有違規，也沒有缺人'] as const;
  return (
    <button type="button" class={`status-pill ${tone}`} aria-label={narrow ? undefined : `${text}，打開右側清單`} title={narrow ? undefined : '打開右側清單'} onClick={() => {
      const first = (['critical', 'cost', 'notice'] as const).find((s) => alerts.value.some((a) => a.severity === s));
      if (first) showAll.value = { ...showAll.value, [first]: true };
      if (!narrow) setWide(false);
      else requestAnimationFrame(() => document.querySelector('.alerts')?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
    }}>
      <Icon name={icon} size={20} /><span>{text}</span>{!narrow ? <Icon name="panelOpen" size={18} /> : alerts.value.length || notes ? <Icon name="down" size={18} /> : null}
    </button>
  );
}

function Toolbar() {
  return (
    <div class="toolbar">
      {isNarrow.value ? <StatusPill /> : null}
      <Segmented<View> label="檢視方式" value={view.value} onChange={(v) => (view.value = v)}
        options={[{ id: 'month', label: '月曆' }, { id: 'table', label: '總表' }, { id: 'people', label: '人員' }]} />
      {isNarrow.value ? null : <Figures />}
      {!isNarrow.value && meta.value.wide && !selected.value ? <StatusPill /> : null}
    </div>
  );
}

const Names = ({ ids, label, missing = 0 }: { ids: string[]; label: string; missing?: number }) =>
  ids.length || missing ? (
    <span class="names"><i>{label}</i><span>{ids.map((id) => <span key={id} class="nm">{shortName(nameOf(id))}</span>)}{missing ? <b class="miss">缺{missing}</b> : null}</span></span>
  ) : null;

/**
 * 搭配模式的「醫、助」兩行：一位醫師和跟診的人寫成一組（A＋E），一組不拆行。
 * 代班用「代」字標示，不只靠顏色；沒搭配到醫師的助理另外列在「助」。
 */
const PairLines = ({ a }: { a: Assignment }) => {
  const { rows, extra } = pairsOf(a), gap = showAssistGap.value;
  return (
    <>
      {rows.length ? (
        <span class="names pairs"><i>醫</i><span>{rows.map((r) => (
          <span key={r.doctorId} class="pr"><span class="pri">
            <span class="nm">{shortName(nameOf(r.doctorId))}</span>
            {r.helpers.map((h, i) => (
              <span key={h.id} class="hp"><span class="plus" aria-hidden="true">{i ? '、' : '+'}</span><span class="hn"><span class="ht">{shortName(nameOf(h.id))}</span>{h.sub ? <small class="sub">代</small> : null}</span></span>
            ))}
            {gap && r.missing ? <b class="hp miss"><span class="plus" aria-hidden="true">{r.helpers.length ? '、' : '+'}</span><span class="hn">缺{r.missing > 1 ? r.missing : ''}</span></b> : null}
          </span></span>
        ))}</span></span>
      ) : null}
      <Names label="助" ids={extra} />
    </>
  );
};
/** 讀給螢幕報讀器聽的搭配 */
const pairText = (a: Assignment): string => {
  const { rows, extra } = pairsOf(a);
  return [
    ...rows.map((r) => `${nameOf(r.doctorId)}${r.helpers.length ? `搭配${r.helpers.map((h) => nameOf(h.id) + (h.sub ? '（代班）' : '')).join('、')}` : showAssistGap.value ? '缺跟診助理' : ''}`),
    ...(extra.length ? [`其他助理${extra.map(nameOf).join('、')}`] : []),
    ...(a.receptionists.length ? [`櫃檯${a.receptionists.map(nameOf).join('、')}`] : []),
  ].join('，');
};

function dayLabel(d: ISODate): { text: string; holiday: boolean } | null {
  const h = holidayOn(d);
  if (h) return { text: holidayShort(h.name), holiday: true };
  const o = observedHolidayOn(d);
  return o ? { text: '政府補假', holiday: false } : null;
}

const sessionAria = (d: ISODate, s: SessionId): string => {
  const a = state.value.schedule[d]?.[s], issue = issueMap.value.get(d + s);
  const who = !a ? '還沒排' : !peopleIn(a).length ? '沒有人' : pairingOn.value ? pairText(a) : peopleIn(a).map(nameOf).join('、');
  return `${longDate(d)}週${wd(d)}${state.value.config.sessions[s].name}，${who}${issue ? `，${SEVERITY[issue].label}` : ''}`;
};

function MonthView() {
  const dates = monthDates(ym.value), start = state.value.config.weekStart;
  const lead = (weekdayOf(dates[0]!) - start + 7) % 7, t = today(), sel = selected.value;
  const heads = Array.from({ length: 7 }, (_, i) => '日一二三四五六'[(i + start) % 7]);
  return (
    <div class={`card month ${lead + dates.length > 35 ? 'six-weeks' : ''}`}>
      <div class="month-head" aria-hidden="true">{heads.map((h) => <span key={h}>週{h}</span>)}</div>
      <div class="month-grid">
        {Array.from({ length: lead }, (_, i) => <div key={`x${i}`} class="day blank" />)}
        {dates.map((d) => {
          const open = openSessionsOn(state.value.config, d), label = dayLabel(d);
          return (
            <div key={d} class={`day ${open.length ? '' : 'closed'} ${sel?.date === d ? 'on' : ''}`}>
              <div class="day-head">
                <button type="button" class={`day-num ${d === t ? 'today' : ''}`} aria-label={`${longDate(d)}，設定這天的診別`} onClick={() => select(d, open[0] ?? 'm')}>{dayNum(d)}</button>
                {label ? <span class={label.holiday ? 'hol' : 'obs'}>{label.text}</span> : null}
              </div>
              {open.length ? open.map((s) => {
                const a = state.value.schedule[d]?.[s], issue = issueMap.value.get(d + s);
                return (
                  <button key={s} type="button" class={`slot s-${s} ${issue ? `has-${issue}` : ''} ${sel?.date === d && sel.session === s ? 'on' : ''}`}
                    aria-label={sessionAria(d, s)} onClick={() => select(d, s)}>
                    <span class="slot-tag"><SessionTag id={s} />{a?.locked ? <Icon name="lock" size={12} /> : null}</span>
                    <span class="slot-body">
                      {a && peopleIn(a).length ? (
                        <>
                          {pairingOn.value ? <PairLines a={a} /> : <><Names label="醫" ids={a.doctors} /><Names label="助" ids={[...a.assistants, ...a.floaters]} missing={gaps(a).assistants} /></>}
                          <Names label="櫃" ids={a.receptionists} missing={gaps(a).receptionists} />
                        </>
                      ) : <span class="muted">未排</span>}
                    </span>
                    <Mark issue={issue} />
                  </button>
                );
              }) : <span class="closed-text">休診</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CompactMonth() {
  const dates = monthDates(ym.value), start = state.value.config.weekStart;
  const lead = (weekdayOf(dates[0]!) - start + 7) % 7, t = today();
  const day = peekDay.value && peekDay.value.startsWith(ym.value) ? peekDay.value : dates.includes(t) ? t : dates.find((d) => openSessionsOn(state.value.config, d).length) ?? dates[0]!;
  const open = openSessionsOn(state.value.config, day);
  return (
    <>
      <div class="card compact">
        <div class="month-head" aria-hidden="true">{Array.from({ length: 7 }, (_, i) => <span key={i}>{'日一二三四五六'[(i + start) % 7]}</span>)}</div>
        <div class="compact-grid">
          {Array.from({ length: lead }, (_, i) => <span key={`x${i}`} />)}
          {dates.map((d) => {
            const o = openSessionsOn(state.value.config, d);
            const worst = o.map((s) => issueMap.value.get(d + s)), bad = worst.includes('critical'), warn = !bad && worst.some(Boolean);
            return (
              <button key={d} type="button" class={`cday ${o.length ? '' : 'closed'} ${d === day ? 'on' : ''} ${holidayOn(d) ? 'hol' : ''}`} aria-pressed={d === day}
                aria-label={`${longDate(d)}週${wd(d)}${o.length ? '' : '，休診'}${bad ? '，有要處理的事' : warn ? '，有提醒' : ''}`} onClick={() => { peekDay.value = d; requestAnimationFrame(() => document.querySelector('.day-detail')?.scrollIntoView({ block: 'nearest' })); }}>
                <span>{dayNum(d)}</span>
                <i class="dots">{o.map((s) => <b key={s} class={issueMap.value.get(d + s) === 'critical' ? 'bad' : issueMap.value.get(d + s) ? 'warn' : state.value.schedule[d]?.[s] ? 'ok' : ''} />)}</i>
              </button>
            );
          })}
        </div>
      </div>
      <section class="group day-detail" aria-label={`${longDate(day)}的班`}>
        <div class="group-head"><h2>{longDate(day)}・週{wd(day)}</h2>{dayLabel(day) ? <span class="hol">{dayLabel(day)!.text}</span> : null}</div>
        <div class="group-body">
          {open.length ? open.map((s) => {
            const a = state.value.schedule[day]?.[s];
            return (
              <button key={s} type="button" class="row row-btn" aria-label={sessionAria(day, s)} onClick={() => select(day, s)}>
                <SessionTag id={s} full />
                <span class="slot-body">
                  {a && peopleIn(a).length ? (
                    <>
                      {pairingOn.value ? <PairLines a={a} /> : <><Names label="醫" ids={a.doctors} /><Names label="助" ids={[...a.assistants, ...a.floaters]} missing={gaps(a).assistants} /></>}
                      <Names label="櫃" ids={a.receptionists} missing={gaps(a).receptionists} />
                    </>
                  ) : <span class="muted">未排</span>}
                </span>
                <Mark issue={issueMap.value.get(day + s)} />
                <Icon name="right" size={18} />
              </button>
            );
          }) : <button type="button" class="row row-btn" onClick={() => select(day, 'm')}><span class="muted">這天休診，點這裡可以改成開診</span><Icon name="right" size={18} /></button>}
        </div>
      </section>
    </>
  );
}
const peekDay = signal<ISODate | null>(null);

function TableView() {
  const dates = monthDates(ym.value), t = today(), sel = selected.value, { sessions } = state.value.config;
  return (
    <div class="card scroll-x" tabIndex={0} role="region" aria-label="橫向總表，可左右捲動">
      <table class="table-view">
        <thead><tr><th class="corner" scope="col">診別</th>
          {dates.map((d) => {
            const l = dayLabel(d);
            return <th key={d} scope="col" class={`${d === t ? 'today' : ''} ${weekdayOf(d) === 0 || l?.holiday ? 'red' : ''}`}><b>{dayNum(d)}</b><small>週{wd(d)}</small>{l ? <em>{l.text}</em> : null}</th>;
          })}</tr></thead>
        <tbody>{SESSION_IDS.map((s) => (
          <tr key={s}><th scope="row"><SessionTag id={s} full /><small>{sessions[s].start}<br />{sessions[s].end}</small></th>
            {dates.map((d) => {
              if (!openSessionsOn(state.value.config, d).includes(s)) return <td key={d} class="closed">休</td>;
              const a = state.value.schedule[d]?.[s], issue = issueMap.value.get(d + s);
              const { assistants: missA, receptionists: missR } = gaps(a);
              if (pairingOn.value && a) {
                const { rows, extra } = pairsOf(a), gap = showAssistGap.value;
                return (
                  <td key={d}><button type="button" class={`tcell ${issue ? `has-${issue}` : ''} ${sel?.date === d && sel.session === s ? 'on' : ''}`} aria-label={sessionAria(d, s)} onClick={() => select(d, s)}>
                    {rows.length ? (
                      <span class="tpairs">{rows.map((r, i) => (
                        <span key={r.doctorId} class="tpair">
                          <strong class="nm">{a.locked && !i ? <Icon name="lock" size={14} /> : null}{nameOf(r.doctorId)}</strong>
                          <span class="tags">
                            {r.helpers.map((h) => <span key={h.id} class={`tag ${a.assistants.includes(h.id) ? 'assist' : 'float'}`}>{nameOf(h.id)}{h.sub ? <small class="sub">代</small> : null}</span>)}
                            {gap && r.missing ? <span class="tag miss">缺{r.missing > 1 ? ` ${r.missing}` : ''} 助理</span> : null}
                          </span>
                        </span>
                      ))}</span>
                    ) : <strong>{a.locked ? <Icon name="lock" size={14} /> : null}<span class="muted">未排醫師</span></strong>}
                    <span class="tags">
                      {extra.map((id) => <span key={id} class={`tag ${a.assistants.includes(id) ? 'assist' : 'float'}`}>{nameOf(id)}</span>)}
                      {a.receptionists.map((id) => <span key={id} class="tag recep">{nameOf(id)}</span>)}
                      {missR ? <span class="tag miss">缺 {missR} 櫃檯</span> : null}
                    </span>
                    <Mark issue={issue} />
                  </button></td>
                );
              }
              return (
                <td key={d}><button type="button" class={`tcell ${issue ? `has-${issue}` : ''} ${sel?.date === d && sel.session === s ? 'on' : ''}`} aria-label={sessionAria(d, s)} onClick={() => select(d, s)}>
                  <strong>{a?.locked ? <Icon name="lock" size={14} /> : null}{a?.doctors.length ? a.doctors.map((id, i) => <span key={id} class="nm">{nameOf(id)}{i < a.doctors.length - 1 ? '、' : ''}</span>) : <span class="muted">未排醫師</span>}</strong>
                  <span class="tags">
                    {a?.assistants.map((id) => <span key={id} class="tag assist">{nameOf(id)}</span>)}
                    {a?.floaters.map((id) => <span key={id} class="tag float">{nameOf(id)}</span>)}
                    {missA ? <span class="tag miss">缺 {missA} 助理</span> : null}
                    {a?.receptionists.map((id) => <span key={id} class="tag recep">{nameOf(id)}</span>)}
                    {missR ? <span class="tag miss">缺 {missR} 櫃檯</span> : null}
                  </span>
                  <Mark issue={issue} />
                </button></td>
              );
            })}</tr>
        ))}</tbody>
      </table>
    </div>
  );
}

const worksOn = (id: string, d: ISODate): boolean => {
  const day = state.value.schedule[d];
  return !!day && SESSION_IDS.some((s) => peopleIn(day[s]).includes(id));
};

/** 連續上班帶：每天屬於第幾天、整段多長 */
function streaks(id: string, dates: ISODate[]): Map<ISODate, { first: boolean; last: boolean; index: number; length: number }> {
  const out = new Map<ISODate, { first: boolean; last: boolean; index: number; length: number }>();
  let run: ISODate[] = [];
  const flush = () => { run.forEach((d, i) => out.set(d, { first: i === 0, last: i === run.length - 1, index: i + 1, length: run.length })); run = []; };
  for (let d = addDays(dates[0]!, -14); d <= addDays(dates.at(-1)!, 14); d = addDays(d, 1)) worksOn(id, d) ? run.push(d) : flush();
  flush();
  return out;
}

function PeopleView() {
  const dates = monthDates(ym.value), t = today(), sel = selected.value, st = new Map(stats.value.map((s) => [s.staffId, s]));
  const cap = state.value.rules['C-STREAK'].enabled ? state.value.rules['C-STREAK'].value ?? 5 : 6;
  const roles: Role[] = ['assistant', 'reception', 'floater', 'doctor'];
  return (
    <>
      <p class="legend">
        <span><i class="key band" />連續上班</span><span><i class="key band over" />連續超過 {cap} 天</span>
        <span><i class="key s-m" />早</span><span><i class="key s-a" />午</span><span><i class="key s-e" />晚</span><span><i class="leave off">休</i>排休</span><span><i class="leave annual">特</i>特休</span>
      </p>
      <div class="card scroll-x" tabIndex={0} role="region" aria-label="人員檢視，可左右捲動">
        <table class="people">
          <thead><tr><th class="corner" scope="col">人員</th>
            {dates.map((d) => <th key={d} scope="col" class={`${d === t ? 'today' : ''} ${weekdayOf(d) === 0 || holidayOn(d) ? 'red' : ''}`}><b>{dayNum(d)}</b><small>{wd(d)}</small></th>)}
            <th scope="col" class="sum">工時</th><th scope="col" class="sum">休／應休</th></tr></thead>
          {roles.map((role) => {
            const list = rosterStaff.value.filter((s) => s.role === role);
            if (!list.length) return null;
            return (
              <tbody key={role}>
                <tr class="role-row"><th colSpan={dates.length + 3} scope="rowgroup"><span>{ROLE_LABEL[role]}</span></th></tr>
                {list.map((p) => {
                  const map = streaks(p.id, dates), s = st.get(p.id), leave = state.value.leaves[leaveKey(ym.value, p.id)];
                  return (
                    <tr key={p.id}><th scope="row">{p.name}{p.active ? null : <small class="muted">已停用</small>}</th>
                      {dates.map((d) => {
                        const run = map.get(d), kind = leave?.days[d], open = openSessionsOn(state.value.config, d);
                        const mine = run ? SESSION_IDS.filter((x) => peopleIn(state.value.schedule[d]?.[x]).includes(p.id)) : [];
                        const over = run && role !== 'doctor' && run.length > cap;
                        const text = run ? `${mine.map((x) => state.value.config.sessions[x].short).join('')}，連續上班第 ${run.index} 天` : kind === 'annual' ? '特休' : kind === 'off' ? '排休' : open.length ? '沒排班' : '休診';
                        return (
                          <td key={d} class={open.length ? '' : 'closed'}>
                            <button type="button" class={`pcell ${run ? 'work' : ''} ${run?.first ? 'first' : ''} ${run?.last ? 'last' : ''} ${over ? 'over' : ''} ${sel?.date === d && (!sel.staffId || sel.staffId === p.id) ? 'on' : ''}`}
                              aria-label={`${p.name} ${md(d)}：${text}`} title={text} onClick={() => select(d, mine[0] ?? open[0] ?? 'm', p.id)}>
                              {run ? <span class="bars">{SESSION_IDS.map((x) => <i key={x} class={mine.includes(x) ? `s-${x}` : ''} />)}</span>
                                : kind ? <span class={`leave ${kind}`}>{kind === 'annual' ? '特' : '休'}</span> : null}
                            </button>
                          </td>
                        );
                      })}
                      <td class="sum">{s ? num(s.hours) : '–'}</td><td class={`sum ${s && p.role !== 'doctor' && s.offDays < s.offTarget ? 'low' : ''}`}>{s ? (p.role === 'doctor' ? s.offDays : `${s.offDays}／${s.offTarget}`) : '–'}</td>
                    </tr>
                  );
                })}
              </tbody>
            );
          })}
        </table>
      </div>
    </>
  );
}

const showAll = signal<Record<Severity, boolean>>({ critical: true, cost: false, notice: false });

const showNotes = signal(true);

function AlertList() {
  const notes = meta.value.notes[ym.value] ?? [];
  const all = alerts.value, order: Severity[] = ['critical', 'cost', 'notice'];
  const groups = order.map((s) => ({ s, items: all.filter((a) => a.severity === s) })).filter((g) => g.items.length);
  const titles: Record<Severity, string> = { critical: '違法或缺人，要處理', cost: '可以排，但要加給', notice: '提醒' };
  return (
    <div class="alerts">
      <div class="alerts-head"><h2>要處理的事</h2>
        {isNarrow.value ? null : <button type="button" class="link panel-close" aria-label="收起要處理的事，放大班表" title="收起，放大班表" onClick={() => setWide(true)}>收起<Icon name="panelClose" size={18} /></button>}
      </div>
      {!monthPlanned.value ? <p class="panel-empty">排班後，這裡會列出缺人、超時、休假不足的地方，點一下就跳到那一格。</p>
        : !groups.length ? <p class="panel-empty good"><Icon name="okCircle" />沒有違規，也沒有缺人。</p>
          : groups.map(({ s, items }) => {
            const open = showAll.value[s];
            return (
              <section key={s} class={`alert-group ${s}`}>
                <button type="button" class="alert-head" aria-expanded={open} onClick={() => (showAll.value = { ...showAll.value, [s]: !open })}>
                  <Icon name={SEVERITY[s].icon} size={18} /><span>{titles[s]}</span><b>{items.length}</b><Icon name={open ? 'down' : 'right'} size={16} />
                </button>
                {open ? <ul>{items.map((a) => <AlertItem key={a.id} a={a} />)}</ul> : null}
              </section>
            );
          })}
      {notes.length ? (
        <section class="alert-group">
          <button type="button" class="alert-head" aria-expanded={showNotes.value} onClick={() => (showNotes.value = !showNotes.value)}>
            <Icon name="info" size={18} /><span>自動排班的說明</span><b>{notes.length}</b><Icon name={showNotes.value ? 'down' : 'right'} size={16} />
          </button>
          {showNotes.value ? <ul class="notes">{notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
        </section>
      ) : null}
      <p class="panel-foot">勞基法檢查只看班表，不能代替實際出勤紀錄。<a href="#/rules">調整警示條件</a></p>
    </div>
  );
}

function AlertItem({ a }: { a: Alert }) {
  const open = openSessionsOn(state.value.config, a.date);
  return (
    <li><button type="button" onClick={() => select(a.date, a.sessionId ?? open[0] ?? 'm', a.staffId ?? undefined)}>
      <span class="alert-msg">{a.message}</span>{a.suggestion ? <span class="alert-tip">{a.suggestion}</span> : null}
    </button></li>
  );
}
