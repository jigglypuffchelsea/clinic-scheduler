import { signal } from '@preact/signals';
import { autoOffTarget } from '../domain/core';
import { altWeekOf, HOLIDAY_YEARS, HOLIDAYS, monthDates, weekdayOf } from '../domain/calendar';
import { defaultState, ROLE_LABEL } from '../domain/defaults';
import { normalizeState } from '../domain/normalize';
import { dropPairingOf } from '../domain/pairing';
import type { AppState, ConfigEra, DoctorSlot, PairPref, Role, SessionId, Staff, Weekday } from '../domain/types';
import { SESSION_IDS } from '../domain/types';
import { Group, Row, Segmented, SessionTag, Sheet, Switch } from './components';
import { md, ymLabel } from './format';
import { Icon } from './icons';
import { commit, download, keepPrevious, type Meta, meta, pairingOn, peopleIn, previousState, select, staffById, state, toast, today, ym } from './store';

const ROLES: Role[] = ['doctor', 'assistant', 'reception', 'floater'];
const PREFIX: Record<Role, string> = { doctor: 'd', assistant: 'a', reception: 'r', floater: 'f' };
const WEEK: Weekday[] = [1, 2, 3, 4, 5, 6, 0];
const WD = '日一二三四五六';
const editingStaff = signal<string | null>(null);
/** 正在新增、還沒按「新增」的人。取消就不會留下空白的人 */
const draft = signal<Staff | null>(null);
/** 正在確認要不要移除的人 */
const leaving = signal<string | null>(null);
const editingSlot = signal<{ day: Weekday; session: SessionId } | null>(null);
const confirming = signal<null | 'reset' | 'fresh'>(null);
/** Safari 會清掉超過 7 天沒打開的網站資料 */
const isSafari = /^((?!chrome|android|crios|fxios|edg).)*safari/i.test(navigator.userAgent);

type Hours = Partial<Pick<AppState['config'], 'sessions' | 'openSessions' | 'closedOnHolidays'>>;
const setConfig = (patch: Partial<AppState['config']>) => commit({ ...state.value, config: { ...state.value.config, ...patch } });
/** 等使用者決定從什麼時候開始的門診變更 */
const pendingHours = signal<Hours | null>(null);
/** 今天已經回答過「從什麼時候開始」，連續改好幾格時不重複問 */
let answered: { day: string; keepPast: boolean } | null = null;

/** 班表上已經過去、還沒被舊設定保護到的日子 */
const unprotectedPast = (): boolean => {
  const last = state.value.config.history?.at(-1)?.until ?? '';
  return Object.keys(state.value.schedule).some((d) => d <= today() && d > last);
};
function applyHours(patch: Hours, keepPast: boolean): void {
  const c = state.value.config, era: ConfigEra = { until: today(), sessions: c.sessions, openSessions: c.openSessions, closedOnHolidays: c.closedOnHolidays };
  setConfig(keepPast && unprotectedPast() ? { ...patch, history: [...(c.history ?? []), era] } : patch);
}
/** 改診別時間、開診日：有過去的班表時，先問要不要連以前一起改 */
function changeHours(patch: Hours): void {
  if (!unprotectedPast()) setConfig(patch);
  else if (answered?.day === today()) applyHours(patch, answered.keepPast);
  else pendingHours.value = patch;
}
const sameName = (name: string, id: string): boolean => state.value.staff.some((s) => s.active && s.id !== id && s.name === name);
const setStaff = (id: string, patch: Partial<Staff>) => commit({ ...state.value, staff: state.value.staff.map((s) => (s.id === id ? { ...s, ...patch } : s)) });

/** 打開或關掉搭配模式。關掉只拿掉開關，每位醫師的設定和班表上的搭配都留著 */
function setPairing(on: boolean): void {
  const { pairing: _, ...rest } = state.value.config;
  commit({ ...state.value, config: on ? { ...rest, pairing: true } : rest });
}
/** 一位醫師的搭配設定，寫成一句話 */
function pairingSummary(d: Staff): string {
  const names = (pref: PairPref) => state.value.staff.filter((a) => a.active && a.role === 'assistant' && d.pairing?.[a.id] === pref).map((a) => a.name);
  const fixed = names('fixed'), no = names('no');
  return [fixed.length ? `固定：${fixed.join('、')}` : '', no.length ? `不搭配：${no.join('、')}` : ''].filter(Boolean).join('；') || '每位助理都可以搭配';
}
function setPref(d: Staff, assistantId: string, pref: PairPref | 'ok'): void {
  const { [assistantId]: _, ...rest } = d.pairing ?? {}, next = pref === 'ok' ? rest : { ...rest, [assistantId]: pref };
  const { pairing: __, ...base } = d;
  commit({ ...state.value, staff: state.value.staff.map((p) => (p.id !== d.id ? p : Object.keys(next).length ? { ...base, pairing: next } : base)) });
}

function addStaff(role: Role): void {
  // 代碼用亂數、不重複使用：離職的人以前傳的回傳碼，不能被算到新人頭上
  const used = new Set(state.value.staff.map((s) => s.id));
  let id: string;
  do id = PREFIX[role] + Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => (b % 36).toString(36)).join(''); while (used.has(id));
  const person: Staff = { id, name: '', role, active: true, underLaborLaw: role !== 'doctor', partTime: false, nightRestricted: false, monthlyOffDays: null };
  draft.value = person;
}
/** 今天以後還排在班表上的日子 */
const upcoming = (id: string): string[] =>
  Object.keys(state.value.schedule).filter((d) => d > today() && SESSION_IDS.some((x) => peopleIn(state.value.schedule[d]![x]).includes(id)));

/** 今天以後的班一律空出來。以前上過班的人只停用、保留紀錄；沒上過的直接刪掉，排休一起刪 */
function removeStaff(id: string): void {
  const s = state.value, future = upcoming(id), schedule = { ...s.schedule }, out = (list: string[]) => list.filter((x) => x !== id);
  for (const d of future) schedule[d] = Object.fromEntries(SESSION_IDS.map((x) => {
    const a = schedule[d]![x];
    return [x, { ...a, doctors: out(a.doctors), assistants: out(a.assistants), receptionists: out(a.receptionists), floaters: out(a.floaters) }];
  })) as AppState['schedule'][string];
  const used = Object.values(schedule).some((d) => SESSION_IDS.some((x) => peopleIn(d[x]).includes(id)));
  const leaves = Object.fromEntries(Object.entries(s.leaves).filter(([, l]) => l.staffId !== id || (used && l.ym <= today().slice(0, 7))));
  const doctorPattern = structuredClone(s.config.doctorPattern);
  for (const d of WEEK) for (const x of SESSION_IDS) doctorPattern[d][x] = doctorPattern[d][x].filter((slot) => slot.staffId !== id);
  // 其他醫師對這個人的搭配設定一起清掉，不留一筆看不到也改不到的資料
  const staff = dropPairingOf(used ? s.staff.map((p) => (p.id === id ? { ...p, active: false } : p)) : s.staff.filter((p) => p.id !== id), id);
  commit({ ...s, schedule, leaves, config: { ...s.config, doctorPattern }, staff });
  editingStaff.value = null;
  toast(`${used ? '已停用，過去的班表會保留' : '已移除'}${future.length ? `。空出 ${future.length} 天的班，請重新排` : ''}`, true);
}

export function SettingsPage() {
  const { config, staff } = state.value, prev = previousState(), gone = staff.filter((s) => !s.active);
  return (
    <div class="page narrow">
      <header class="page-head"><h1>設定</h1></header>

      {meta.value.sample ? (
        <div class="banner"><p><strong>現在是範例資料。</strong>要用在自己的診所，先清掉範例，再加人員和門診。</p>
          <button type="button" class="btn small" onClick={() => (confirming.value = 'fresh')}>清掉範例，重新開始</button></div>
      ) : null}

      {ROLES.map((role) => (
        <Group key={role} title={ROLE_LABEL[role]} grid action={<button type="button" class="link" onClick={() => addStaff(role)}><Icon name="plus" size={16} />新增</button>}
          note={role === 'floater' ? '人手不夠時才會排流動人員。' : undefined}>
          {staff.filter((s) => s.role === role && s.active).map((s) => (
            <button key={s.id} type="button" class="row row-btn" onClick={() => (editingStaff.value = s.id)}>
              <span class="row-text"><span class="row-title">{s.name}</span>
                {s.partTime || s.nightRestricted || s.monthlyOffDays !== null ? <span class="row-note">{[s.partTime && '部分工時', s.nightRestricted && '晚上 10 點後不排', s.monthlyOffDays !== null && `每月休 ${s.monthlyOffDays} 天`].filter(Boolean).join('、')}</span> : null}
              </span><Icon name="right" size={18} />
            </button>
          ))}
          {!staff.some((s) => s.role === role && s.active) ? <p class="row muted">還沒有{ROLE_LABEL[role]}</p> : null}
        </Group>
      ))}

      {gone.length ? (
        <Group title="已停用的人員" note="以前的班表還有他們的紀錄，所以留著名字。回來上班就按「恢復」。">
          {gone.map((s) => <Row key={s.id} title={s.name} note={ROLE_LABEL[s.role]}><button type="button" class="btn small" onClick={() => {
            if (sameName(s.name, s.id)) { toast(`已經有一位「${s.name}」，先把其中一位改名`); return; }
            setStaff(s.id, { active: true }); toast(`${s.name} 已恢復`, true);
          }}>恢復</button></Row>)}
        </Group>
      ) : null}

      <PairingGroup />

      <Group title="診別時間" note="工時照這裡的起訖時間計算。">
        {SESSION_IDS.map((id) => (
          <Row key={id} title={<SessionTag id={id} full />}>
            <span class="time-range">
              {(['start', 'end'] as const).map((k, i) => (
                <span key={k}>{i ? <span aria-hidden="true">至</span> : null}<input type="time" aria-label={`${config.sessions[id].name}${k === 'start' ? '開始' : '結束'}`} value={config.sessions[id][k]} required
                  onChange={(e) => {
                    const v = e.currentTarget.value, next = { ...config.sessions[id], [k]: v };
                    if (!v || next.start >= next.end) { e.currentTarget.value = config.sessions[id][k]; toast('結束時間要晚於開始時間'); return; }
                    changeHours({ sessions: { ...config.sessions, [id]: next } });
                  }} /></span>
              ))}
            </span>
          </Row>
        ))}
      </Group>

      <Group title="每週門診" note="點格子排固定醫師；用上面的開關決定那天有沒有開診。單日臨時調整，到班表點那一天改。">
        <div class="scroll-x" tabIndex={0} role="region" aria-label="每週門診表">
          <table class="pattern">
            <thead><tr><th scope="col"><span class="sr">診別</span></th>{WEEK.map((d) => <th key={d} scope="col">週{WD[d]}</th>)}</tr></thead>
            <tbody>{SESSION_IDS.map((s) => (
              <tr key={s}><th scope="row"><SessionTag id={s} full /></th>
                {WEEK.map((d) => {
                  const on = config.openSessions[d].includes(s), slots = config.doctorPattern[d][s];
                  return (
                    <td key={d} class={on ? '' : 'closed'}>
                      <Switch label={`週${WD[d]}${config.sessions[s].name}開診`} checked={on} onChange={(v) => changeHours({ openSessions: { ...config.openSessions, [d]: SESSION_IDS.filter((x) => (x === s ? v : config.openSessions[d].includes(x))) } })} />
                      {on ? <button type="button" class="pattern-cell" aria-label={`週${WD[d]}${config.sessions[s].name}醫師，${slots.length} 位`} onClick={() => (editingSlot.value = { day: d, session: s })}>
                        {slots.length ? slots.map((x) => <span key={x.staffId}>{staffById.value.get(x.staffId)?.name}{x.weeks !== 'every' ? <small>{x.weeks === 'odd' ? '1、3、5 週' : x.weeks === 'even' ? '2、4 週' : '隔週'}</small> : null}</span>) : <span class="muted">加醫師</span>}
                      </button> : <span class="muted">休</span>}
                    </td>
                  );
                })}</tr>
            ))}</tbody>
          </table>
        </div>
      </Group>

      <Group title="國定假日" note="投票日只有具投票權、當天原本要上班的人放假，請自己處理。">
        <Row title="國定假日預設休診" note="關掉的話，國定假日照常開診，上班的人會列入「要加給」。"><Switch label="國定假日預設休診" checked={config.closedOnHolidays} onChange={(closedOnHolidays) => changeHours({ closedOnHolidays })} /></Row>
        <details class="row details"><summary>看 {HOLIDAY_YEARS.from} 到 {HOLIDAY_YEARS.to} 年清單</summary><ul>{HOLIDAYS.filter((h) => !h.observed).map((h) => <li key={h.date}><button type="button" class="link" onClick={() => { select(h.date, 'm'); location.hash = '#/roster'; }}>{h.date.slice(0, 4)}/{md(h.date)}</button> {h.name}</li>)}</ul></details>
      </Group>

      <Group title="資料" note={`班表只存在這台電腦的這個瀏覽器，一個瀏覽器放一家診所。清除瀏覽紀錄會一起刪掉，換電腦前請先備份。${isSafari ? 'Safari 可能會清掉超過 7 天沒打開的網站資料，建議改用 Chrome 或 Edge。' : ''}`}>
        <Row title="備份" note={meta.value.lastBackup ? `上次備份 ${md(meta.value.lastBackup)}` : '還沒備份過'}>
          <button type="button" class="btn small" onClick={() => { download(`排班備份_${today()}.clinic-roster.json`, JSON.stringify({ ...state.value, extra: { savedAt: today(), deadline: meta.value.deadline, employeeUrl: meta.value.employeeUrl } }), 'application/json'); meta.value = { ...meta.value, lastBackup: today() }; }}><Icon name="dl" size={16} />下載備份</button>
        </Row>
        <Row title="還原" note="會取代現在的全部資料，可以按復原退回。">
          <label class="btn small"><Icon name="ul" size={16} />選備份檔<input class="sr" type="file" accept=".json,application/json" onChange={(e) => { void restore(e.currentTarget); }} /></label>
        </Row>
        {prev ? <Row title="回到上一份資料" note={`還原或清除之前的那一份，${prev.staff.filter((s) => s.active).length} 位人員。`}><button type="button" class="btn small" onClick={() => { keepPrevious(); commit(prev, true); meta.value = { ...meta.value, sample: false, notes: {} }; toast('已換回上一份資料', true); }}>換回來</button></Row> : null}
        <Row title="員工連結網址" note="多半不用改。自己架了一份才需要填，要 https 開頭。" htmlFor="emp-url">
          <input id="emp-url" type="url" placeholder="使用預設" value={meta.value.employeeUrl} onChange={(e) => {
            const v = e.currentTarget.value.trim();
            if (v && !HTTPS.test(v)) { toast('網址要以 https:// 開頭'); e.currentTarget.value = meta.value.employeeUrl; return; }
            meta.value = { ...meta.value, employeeUrl: v };
          }} />
        </Row>
        <Row title="回到範例資料"><button type="button" class="btn small danger" onClick={() => (confirming.value = 'reset')}>清除全部</button></Row>
      </Group>

      {editingStaff.value ? <StaffSheet id={editingStaff.value} /> : null}
      {draft.value ? <NewStaffSheet /> : null}
      {pendingHours.value ? <HoursSheet patch={pendingHours.value} /> : null}
      {editingSlot.value ? <SlotSheet {...editingSlot.value} /> : null}
      {confirming.value ? <ConfirmSheet kind={confirming.value} /> : null}
    </div>
  );
}

async function restore(input: HTMLInputElement): Promise<void> {
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  let next: AppState | null = null, extra: Partial<Pick<Meta, 'deadline' | 'employeeUrl' | 'lastBackup'>> = {};
  try { const raw = JSON.parse(await file.text()); next = normalizeState(raw); extra = readExtra(raw); } catch { /* 不是 JSON，下面統一提示 */ }
  if (!next) { toast('這個檔案不是排班備份，沒有匯入'); return; }
  keepPrevious();
  commit(next, true);
  meta.value = { ...meta.value, sample: false, notes: {}, ...extra };
  toast(extra.employeeUrl ? `已還原備份。員工連結會開到 ${extra.employeeUrl.replace(/^https:\/\//, '')}` : '已還原備份', true);
}

const HTTPS = /^https:\/\/[^\s#]+$/;
/** 備份檔附帶的設定：回傳期限、員工連結網址、備份日期。舊備份沒有這段就略過 */
function PairingGroup() {
  const { staff, rules } = state.value, on = pairingOn.value, doctors = staff.filter((s) => s.role === 'doctor' && s.active);
  const set = rules['C-ASSIST'].value ?? 1, used = Math.max(1, Math.ceil(set - 1e-9));
  return (
    <Group title="跟診搭配" note={on ? <>點醫師，設定哪位助理固定搭配、哪位不搭配。固定搭配的助理排休、當天排滿或會超時的時候，系統會找別人代班，班表上標「代」。{set !== used ? `「跟診助理人數」目前設 ${set} 位，搭配模式下以每位醫師 ${used} 位計算。` : ''}</> : undefined}>
      <Row title="醫師固定搭配跟診助理" note="一位醫師固定配一位助理的診所（例如牙科）可以打開：班表改成一組一組顯示，自動排班也照每位醫師的搭配排。關掉只是不顯示，設定和班表都會留著。">
        <Switch label="醫師固定搭配跟診助理" checked={on} onChange={setPairing} />
      </Row>
      {on ? doctors.map((d) => (
        <button key={d.id} type="button" class="row row-btn" aria-label={`${d.name}的跟診搭配：${pairingSummary(d)}`} onClick={() => (editingStaff.value = d.id)}>
          <span class="row-text"><span class="row-title">{d.name}</span><span class="row-note">{pairingSummary(d)}</span></span><Icon name="right" size={18} />
        </button>
      )) : null}
      {on && !doctors.length ? <p class="row muted">先在上面新增醫師</p> : null}
    </Group>
  );
}

/** 醫師的設定裡：每位跟診助理選「可以、固定、不搭配」 */
function PairingOptions({ s }: { s: Staff }) {
  const assistants = state.value.staff.filter((a) => a.role === 'assistant' && a.active);
  return (
    <section class="pair-options" aria-labelledby="pair-options-title">
      <h3 id="pair-options-title">跟診搭配</h3>
      <div class="group-body flat">
        {assistants.map((a) => (
          <Row key={a.id} title={a.name}>
            <Segmented label={`${s.name}和${a.name}的搭配`} value={s.pairing?.[a.id] ?? 'ok'} onChange={(v) => setPref(s, a.id, v)}
              options={[{ id: 'ok', label: '可以' }, { id: 'fixed', label: '固定', tone: 'good' }, { id: 'no', label: '不搭配', tone: 'bad' }]} />
          </Row>
        ))}
        {!assistants.length ? <p class="row muted">還沒有跟診助理</p> : null}
      </div>
      <p class="group-note">固定：自動排班會先把他排給這位醫師。不搭配：自動排班不會把他排給這位醫師，手動排了會提醒。自動排好的班表不會跟著設定變，要重新排班才會套用。</p>
    </section>
  );
}

function readExtra(raw: unknown): Partial<Pick<Meta, 'deadline' | 'employeeUrl' | 'lastBackup'>> {
  const e = (raw as { extra?: { savedAt?: unknown; deadline?: unknown; employeeUrl?: unknown } } | null)?.extra;
  if (!e || typeof e !== 'object') return {};
  const day = /^20\d\d-\d\d-\d\d$/;
  return {
    employeeUrl: typeof e.employeeUrl === 'string' && HTTPS.test(e.employeeUrl) ? e.employeeUrl : '',
    deadline: Object.fromEntries(Object.entries(e.deadline && typeof e.deadline === 'object' ? e.deadline : {}).filter(([k, v]) => /^20\d\d-\d\d$/.test(k) && typeof v === 'string' && day.test(v))) as Meta['deadline'],
    lastBackup: typeof e.savedAt === 'string' && day.test(e.savedAt) ? e.savedAt : null,
  };
}

function HoursSheet({ patch }: { patch: Hours }) {
  const pick = (keepPast: boolean) => { answered = { day: today(), keepPast }; applyHours(patch, keepPast); pendingHours.value = null; toast(keepPast ? '明天起照新的設定，以前的班表和工時不變' : '以前的班表和工時也一起重算了', true); };
  return (
    <Sheet title="從什麼時候開始？" onClose={() => (pendingHours.value = null)}>
      <p>今天和以前已經有班表。診別時間或開診日真的調整了，選「明天起」，以前的工時照原本的算；當初就填錯了，才選「連以前一起改」。</p>
      <div class="btn-row"><button type="button" class="btn" onClick={() => pick(false)}>連以前一起改</button><button type="button" class="btn primary" onClick={() => pick(true)}>明天起</button></div>
    </Sheet>
  );
}

const nameError = signal('');
const taken = (name: string): string => `已經有一位「${name}」，請加上姓氏或編號區分`;
const NameError = () => <small id="name-error" class="field-error" role="alert">{nameError.value}</small>;

/** 名字要填了才建立；和在職的人同名會擋下來，手機名單上才分得出誰是誰 */
function NewStaffSheet() {
  const s = draft.value!, close = () => { draft.value = null; nameError.value = ''; };
  const save = (e: Event) => {
    e.preventDefault();
    const name = s.name.trim();
    if (!name) return;
    if (sameName(name, s.id)) { nameError.value = taken(name); return; }
    commit({ ...state.value, staff: [...state.value.staff, { ...s, name }] });
    close();
    toast(`已新增 ${name}`, true);
  };
  return (
    <Sheet title={`新增${ROLE_LABEL[s.role]}`} onClose={close}>
      <form class="stack" onSubmit={save}>
        <label class="field"><span>名字</span><input type="text" maxLength={20} value={s.name} placeholder="員工在手機上會看到這個名字" autoFocus aria-describedby="name-error" onInput={(e) => { nameError.value = ''; draft.value = { ...s, name: e.currentTarget.value }; }} /><NameError /></label>
        <StaffOptions s={s} set={(patch) => (draft.value = { ...draft.value!, ...patch })} />
        <button type="submit" class="btn primary big" disabled={!s.name.trim()}>新增</button>
      </form>
    </Sheet>
  );
}

function StaffSheet({ id }: { id: string }) {
  const s = staffById.value.get(id);
  if (!s) return null;
  return (
    <Sheet title={s.name} onClose={() => { editingStaff.value = null; leaving.value = null; nameError.value = ''; }}>
      <label class="field"><span>名字</span><input type="text" maxLength={20} value={s.name} aria-describedby="name-error" onInput={() => (nameError.value = '')} onChange={(e) => {
        const name = e.currentTarget.value.trim();
        if (!name || sameName(name, id)) { nameError.value = name ? taken(name) : '名字不能空白，先保留原本的'; e.currentTarget.value = s.name; return; }
        setStaff(id, { name });
      }} /><NameError /></label>
      <StaffOptions s={s} set={(patch) => setStaff(id, patch)} />
      {s.role === 'doctor' && pairingOn.value ? <PairingOptions s={s} /> : null}
      {leaving.value === id ? (
        <div class="strip error confirm"><p>{s.name} 從明天起還有 {upcoming(id).length} 天的班，移除後會空出來，要重新找人。如果還要上班，等離職後再移除。</p>
          <div class="btn-row"><button type="button" class="btn" onClick={() => (leaving.value = null)}>先不要</button><button type="button" class="btn danger-fill" onClick={() => removeStaff(id)}>移除並空出這些班</button></div></div>
      ) : <button type="button" class="btn danger" onClick={() => { if (upcoming(id).length) leaving.value = id; else removeStaff(id); }}><Icon name="trash" size={18} />移除這個人</button>}
    </Sheet>
  );
}

/** 新增和編輯共用的選項 */
function StaffOptions({ s, set }: { s: Staff; set: (patch: Partial<Staff>) => void }) {
  const auto = autoOffTarget(ym.value), short = s.underLaborLaw && s.monthlyOffDays !== null ? auto - s.monthlyOffDays : 0;
  return (
      <div class="group-body flat">
        <Row title="適用勞基法" note={s.role === 'doctor' ? '一般受僱醫師不適用。還在接受 PGY、專科或負責醫師訓練的醫師、牙醫師、中醫師適用，請打開。' : '助理、護理師、櫃檯都適用。'}><Switch label="適用勞基法" checked={s.underLaborLaw} onChange={(underLaborLaw) => set({ underLaborLaw })} /></Row>
        <Row title="部分工時" note="固定用一般工時檢查，不套用變形工時。"><Switch label="部分工時" checked={s.partTime} onChange={(partTime) => set({ partTime })} /></Row>
        <Row title="晚上 10 點後不排班" note="懷孕或哺乳期間依法不得在晚上 10 點到早上 6 點上班。哺乳期間原則上算到產後一年。"><Switch label="晚上 10 點後不排班" checked={s.nightRestricted} onChange={(nightRestricted) => set({ nightRestricted })} /></Row>
        <Row title="每月應休天數" note={short > 0 ? `比自動算的 ${auto} 天少 ${short} 天（${ymLabel(ym.value)}）。自己填的話，國定假日和補假要另外給，不然就是少給假。` : '建議留空，會照每個月的週六日加國定假日自動算。自己填的話，要把國定假日算進去。'} htmlFor="off-days"><input id="off-days" type="number" inputMode="numeric" min={0} max={31} value={s.monthlyOffDays ?? ''} placeholder="自動" onChange={(e) => {
          const v = e.currentTarget.value;
          set({ monthlyOffDays: v === '' ? null : Math.min(31, Math.max(0, Math.round(Number(v)))) });
        }} /></Row>
      </div>
  );
}

function SlotSheet({ day, session }: { day: Weekday; session: SessionId }) {
  const { config, staff } = state.value, slots = config.doctorPattern[day][session];
  /** 目前這個月的前兩個星期幾，用日期說明隔週是哪一週 */
  const alt = monthDates(ym.value).filter((d) => weekdayOf(d) === day).slice(0, 2);
  const set = (next: DoctorSlot[]) => setConfig({ doctorPattern: { ...config.doctorPattern, [day]: { ...config.doctorPattern[day], [session]: next } } });
  return (
    <Sheet title={`週${WD[day]}${config.sessions[session].name}`} onClose={() => (editingSlot.value = null)}>
      <div class="group-body flat">
        {staff.filter((s) => s.role === 'doctor' && s.active).map((s) => {
          const slot = slots.find((x) => x.staffId === s.id);
          return (
            <Row key={s.id} title={s.name}>
              {slot ? <select aria-label={`${s.name}看診週次`} value={slot.weeks} onChange={(e) => set(slots.map((x) => (x.staffId === s.id ? { ...x, weeks: e.currentTarget.value as DoctorSlot['weeks'] } : x)))}><option value="every">每週</option>{alt.map((d) => <option key={d} value={altWeekOf(d)}>隔週，從 {md(d)}起</option>)}<option value="odd">每月第 1、3、5 個週{WD[day]}</option><option value="even">每月第 2、4 個週{WD[day]}</option></select> : null}
              <Switch label={`${s.name}看診`} checked={!!slot} onChange={(v) => set(v ? [...slots, { staffId: s.id, weeks: 'every' }] : slots.filter((x) => x.staffId !== s.id))} />
            </Row>
          );
        })}
        {!staff.some((s) => s.role === 'doctor' && s.active) ? <p class="row muted">先在上面新增醫師</p> : null}
      </div>
      <p class="fine">改完固定門診，要重新按一次「自動排班」才會套用到班表。</p>
    </Sheet>
  );
}

function ConfirmSheet({ kind }: { kind: 'reset' | 'fresh' }) {
  const run = () => {
    const base = defaultState();
    // 直接拿範例改成自己診所的人也要留底；完全沒改過的範例不用，免得蓋掉更早留的那一份
    const s = state.value, own = (x: AppState) => JSON.stringify([x.staff, x.config, x.rules, x.leaves]);
    if (!meta.value.sample || own(s) !== own(base)) keepPrevious();
    if (kind === 'fresh') {
      const empty = structuredClone(base.config.doctorPattern);
      for (const d of WEEK) for (const s of SESSION_IDS) empty[d][s] = [];
      commit({ ...base, staff: [], config: { ...base.config, doctorPattern: empty } }, true);
      toast('範例已清掉，從新增醫師開始', true);
    } else { commit(base, true); toast('已回到範例資料', true); }
    meta.value = { ...meta.value, sample: kind === 'reset', lastBackup: null, deadline: {}, notes: {} };
    confirming.value = null;
  };
  return (
    <Sheet title={kind === 'fresh' ? '清掉範例，重新開始？' : '清除全部資料？'} onClose={() => (confirming.value = null)}>
      <p>{kind === 'fresh' ? '範例的人員、門診和班表會清空，診別時間和警示條件保留預設值。' : `人員、門診、排休和所有月份的班表（含 ${ym.value}）都會換回範例。清掉後可以在「設定」換回上一份，但只留最近一份，重要的資料請先下載備份。`}</p>
      <div class="btn-row"><button type="button" class="btn" onClick={() => (confirming.value = null)}>取消</button><button type="button" class={`btn ${kind === 'fresh' ? 'primary' : 'danger-fill'}`} onClick={run}>{kind === 'fresh' ? '清掉範例' : '清除全部'}</button></div>
    </Sheet>
  );
}
