import { signal } from '@preact/signals';
import { PUBLIC_URL } from '../config';
import { addMonths, daysInMonth, holidayOn, monthDates, openSessionsOn } from '../domain/calendar';
import { ROLE_LABEL } from '../domain/defaults';
import { analyzeLeave, buildLeaveForm, leaveKey, offConflicts } from '../domain/leave';
import { buildLeaveUrl, nameTag, parseReturns } from '../domain/leaveCode';
import type { ISODate, LeaveKind, Role, YM } from '../domain/types';
import { HolidayGap, Segmented, Sheet } from './components';
import { dayNum, md, ymLabel } from './format';
import { Icon } from './icons';
import { LeaveCalendar } from './LeaveCalendar';
import { activeStaff, commit, copyText, goMonth, meta, nameOf, peopleIn, requestAuto, staffById, state, toast, ym } from './store';

const pasteText = signal('');
const result = signal<{ added: string[]; updated: string[]; older: string[]; inactive: string[]; renamed: string[]; other: { ym: YM; names: string[] }[]; unknown: number; broken: number; brokenNames: string[] } | null>(null);
const editing = signal<string | null>(null);
const editMode = signal<LeaveKind>('off');
const linkCopied = signal(false);

const thisPage = (): string => location.href.replace(/#.*$/, '');
/** 手機打不開電腦裡的檔案，所以本機版的員工連結指到公開的空白頁 */
const employeeBase = (): string => meta.value.employeeUrl || (location.protocol === 'https:' ? thisPage() : PUBLIC_URL);

function importReturns(text: string): void {
  const { requests, tags, broken, brokenNames } = parseReturns(text), leaves = { ...state.value.leaves };
  const added: string[] = [], updated: string[] = [], older: string[] = [], inactive: string[] = [], renamed: string[] = [], other = new Map<YM, string[]>();
  let unknown = 0;
  const now = new Date().toISOString();
  for (const [i, sent] of requests.entries()) {
    // 員工手機時間調快時，記成現在，之後的更正才不會被當成舊的
    const r = sent.submittedAt > now ? { ...sent, submittedAt: now } : sent;
    const person = staffById.value.get(r.staffId);
    if (!person) { unknown++; continue; }
    if (!person.active) { inactive.push(person.name); continue; }
    // 名字對不上：連結被動過，或傳出連結後改過名字。不猜，交給主管確認
    if (tags[i] !== nameTag(person.name)) { renamed.push(person.name); continue; }
    const key = leaveKey(r.ym, r.staffId), prev = leaves[key];
    if (prev && prev.submittedAt > r.submittedAt) { older.push(person.name); continue; }
    leaves[key] = r;
    if (r.ym === ym.value) (prev && prev.submittedAt !== r.submittedAt ? updated : added).push(person.name); else other.set(r.ym, [...(other.get(r.ym) ?? []), nameOf(r.staffId)]);
  }
  const saved = added.length || updated.length || other.size;
  if (saved) commit({ ...state.value, leaves });
  result.value = { added, updated, older, inactive, renamed, other: [...other].map(([m, names]) => ({ ym: m, names })), unknown, broken, brokenNames };
  if (saved) pasteText.value = '';
}

export function LeavePage() {
  const full = buildLeaveForm(state.value, ym.value, meta.value.deadline[ym.value] ?? null);
  const form = { ...full, staff: full.staff.filter((s) => s.name) };
  const list = activeStaff.value, got = list.filter((s) => state.value.leaves[leaveKey(ym.value, s.id)]);
  const clash = offConflicts(state.value, ym.value), url = form.staff.length ? buildLeaveUrl(employeeBase(), form) : '';
  const shareText = `${ymLabel(ym.value)}排休，請點連結選日期${form.deadline ? `，${md(form.deadline)}前回傳` : ''}：\n${url}`;
  const roles: Role[] = ['assistant', 'reception', 'floater', 'doctor'];
  const r = result.value;
  // 已排班後才收到排休：列出撞班的人
  const broken = got.flatMap((s) => Object.keys(state.value.leaves[leaveKey(ym.value, s.id)]!.days).filter((d) => {
    const day = state.value.schedule[d];
    return day && openSessionsOn(state.value.config, d).some((x) => peopleIn(day[x]).includes(s.id));
  }));

  return (
    <div class="page">
      <header class="page-head">
        <div class="month-title"><h1>{ymLabel(ym.value)}排休</h1>
          <div class="month-nav">
            <button type="button" class="icon-btn" aria-label="上個月" onClick={() => { goMonth(addMonths(ym.value, -1)); result.value = null; }}><Icon name="left" /></button>
            <button type="button" class="icon-btn" aria-label="下個月" onClick={() => { goMonth(addMonths(ym.value, 1)); result.value = null; }}><Icon name="right" /></button>
          </div>
        </div>
        <div class="page-actions"><button type="button" class="btn primary" onClick={() => { location.hash = '#/roster'; requestAuto(); }}><Icon name="wand" size={18} />用這些排休排班</button></div>
      </header>

      <HolidayGap />
      <div class="leave-layout">
        <div class="leave-steps">
          <section class="card pad step">
            <h2>傳連結給員工</h2>
            <p>一條連結給全部人用，貼到 LINE 群組就好。員工點自己的名字選日期。</p>
            <label class="field"><span>最晚回傳日</span>
              <input type="date" value={form.deadline ?? ''} max={`${ym.value}-${daysInMonth(ym.value)}`} onChange={(e) => {
                const deadline = { ...meta.value.deadline }, v = e.currentTarget.value;
                if (v) deadline[ym.value] = v; else delete deadline[ym.value];
                meta.value = { ...meta.value, deadline };
              }} />
            </label>
            <div class="btn-row">
              <button type="button" class="btn blue-soft" disabled={!url} onClick={async () => { linkCopied.value = await copyText(shareText); toast(linkCopied.value ? '已複製，到 LINE 群組貼上' : '瀏覽器不讓複製，請改用「打開看看」後複製網址'); }}><Icon name="copy" size={18} />複製訊息和連結</button>
              <a class="btn" href={url ? buildLeaveUrl(thisPage(), form) : undefined} target="_blank" rel="noopener">打開看看<Icon name="external" size={16} /></a>
            </div>
            <p class="fine">連結裡有員工名單和應休天數，沒有班表，也沒有其他人的排休。員工會開到 {employeeBase().replace(/^https?:\/\//, '').replace(/\/$/, '')}。</p>
          </section>
          <section class="card pad step">
            <h2>貼上員工的回傳</h2>
            <p>把整段 LINE 對話複製貼上，系統會自己找出每個人的代碼。</p>
            <label class="field"><span class="sr">LINE 對話內容</span>
              <textarea rows={5} value={pasteText.value} placeholder="貼在這裡" onInput={(e) => (pasteText.value = e.currentTarget.value)}
                onPaste={(e) => { const t = e.clipboardData?.getData('text') ?? ''; if (/SR1\./.test(t)) { e.preventDefault(); importReturns(t); } }} />
            </label>
            <button type="button" class="btn blue-soft" disabled={!pasteText.value.trim()} onClick={() => importReturns(pasteText.value)}><Icon name="paste" size={18} />讀取排休</button>
            {r ? (
              <div class="import-result" role="status">
                {r.added.length ? <p class="good"><Icon name="okCircle" size={18} />已收到 {r.added.length} 人：{r.added.join('、')}</p> : null}
                {r.updated.length ? <p class="good"><Icon name="okCircle" size={18} />已更新 {r.updated.join('、')} 的排休，取代之前那一筆</p> : null}
                {r.other.map((o) => <p key={o.ym}><Icon name="info" size={18} />{o.names.join('、')} 傳的是 {ymLabel(o.ym)}，已存到那個月</p>)}
                {r.older.length ? <p><Icon name="info" size={18} />{r.older.join('、')} 已經有較新的排休，這筆舊的沒有收</p> : null}
                {r.renamed.length ? <p class="bad"><Icon name="alert" size={18} />{r.renamed.join('、')} 的代碼和名字對不上，沒有收。可能是傳出連結後改過名字，請重新傳連結，或點人名手動填</p> : null}
                {r.inactive.length ? <p><Icon name="info" size={18} />{r.inactive.join('、')} 已停用，沒有收</p> : null}
                {r.unknown ? <p class="bad"><Icon name="alert" size={18} />有 {r.unknown} 筆找不到對應的員工，可能是別家診所或已移除的人</p> : null}
                {r.broken ? <p class="bad"><Icon name="alert" size={18} />有 {r.broken} 筆代碼不完整{r.brokenNames.length ? `（${r.brokenNames.join('、')}）` : ''}，請對方重新傳一次</p> : null}
                {![r.added, r.updated, r.older, r.renamed, r.inactive, r.other].some((x) => x.length) && !r.unknown && !r.broken ? <p class="bad"><Icon name="alert" size={18} />沒有找到排休代碼。代碼是 SR1 開頭的那一行。</p> : null}
              </div>
            ) : null}
          </section>
        </div>

        <div class="leave-status">
          {clash.length || broken.length ? (
            <section class="card pad">
              <h2>撞期</h2>
              <ul class="inline-alerts">
                {clash.map((c) => <li key={c.date + c.role} class="notice"><Icon name="info" size={18} /><span>{md(c.date)} 有 {c.staffIds.length} 位{ROLE_LABEL[c.role]}要休：{c.staffIds.map(nameOf).join('、')}</span></li>)}
                {broken.length ? <li class="critical"><Icon name="alert" size={18} /><span>有 {broken.length} 天已經排了班，但員工要休。按「用這些排休排班」，可以只補這幾診。</span></li> : null}
              </ul>
            </section>
          ) : null}
          <section class="group">
            <div class="group-head"><h2>已收到 {got.length}／{list.length} 人</h2></div>
            {roles.map((role) => {
              const rows = list.filter((s) => s.role === role);
              if (!rows.length) return null;
              return (
                <div class="group-body" key={role} role="group" aria-label={ROLE_LABEL[role]}>
                  {rows.map((s) => {
                    const l = state.value.leaves[leaveKey(ym.value, s.id)], fs = form.staff.find((x) => x.id === s.id);
                    const a = l && fs ? analyzeLeave(form, s.id, l.days) : null;
                    const days = l ? Object.entries(l.days).sort(([x], [y]) => x.localeCompare(y)) : [];
                    return (
                      <button key={s.id} type="button" class="row row-btn" onClick={() => { editing.value = s.id; editMode.value = 'off'; }}>
                        <span class="row-text"><span class="row-title">{s.name}</span>
                          {l ? <span class="day-chips">{days.map(([d, k]) => <i key={d} class={k} aria-label={k === 'annual' ? `${md(d)}特休` : md(d)}>{dayNum(d)}</i>)}{!days.length ? '沒有要休' : null}</span> : null}
                          {l?.note ? <span class="row-note">「{l.note}」</span> : null}
                        </span>
                        {a ? <span class={`state ${a.remaining === 0 ? 'good' : 'warn'}`}>{a.remaining === 0 ? '選滿' : a.remaining > 0 ? `少 ${a.remaining} 天` : `多 ${-a.remaining} 天`}</span> : <span class="state">未回傳</span>}
                        <Icon name="right" size={18} />
                      </button>
                    );
                  })}
                </div>
              );
            })}
            <p class="group-note">點人名可以幫他手動填，例如沒有用 LINE 的人。</p>
          </section>
        </div>
      </div>
      {editing.value ? <EditLeave id={editing.value} /> : null}
    </div>
  );
}

function EditLeave({ id }: { id: string }) {
  const form = buildLeaveForm(state.value, ym.value, null), fs = form.staff.find((s) => s.id === id);
  if (!fs) return null;
  const key = leaveKey(ym.value, id), cur = state.value.leaves[key], picks = cur?.days ?? {}, a = analyzeLeave(form, id, picks);
  const toggle = (d: ISODate) => {
    const days = { ...picks };
    if (days[d] === editMode.value) delete days[d]; else days[d] = editMode.value;
    commit({ ...state.value, leaves: { ...state.value.leaves, [key]: { staffId: id, ym: ym.value, days, note: cur?.note ?? '', submittedAt: new Date().toISOString() } } });
  };
  const clear = () => {
    const leaves = { ...state.value.leaves };
    delete leaves[key];
    commit({ ...state.value, leaves });
  };
  const holidays = monthDates(ym.value).filter(holidayOn).length;
  return (
    <Sheet title={`${fs.name}的排休`} onClose={() => (editing.value = null)}>
      <Segmented<LeaveKind> label="假別" value={editMode.value} onChange={(v) => (editMode.value = v)} options={[{ id: 'off', label: '排休' }, { id: 'annual', label: '特休' }]} />
      <LeaveCalendar form={form} carryStreak={fs.carryStreak} picks={picks} onToggle={toggle} />
      <p class="fine">應休 {a.offTotal} 天{holidays ? `（含國定假日 ${holidays} 天）` : ''}，休診已算 {a.closedOff} 天，已選 {a.picked}／{a.toPick} 天{a.annual ? `，特休 ${a.annual} 天` : ''}。</p>
      <div class="btn-row"><button type="button" class="btn" disabled={!cur} onClick={clear}>清掉，改回未回傳</button></div>
    </Sheet>
  );
}
