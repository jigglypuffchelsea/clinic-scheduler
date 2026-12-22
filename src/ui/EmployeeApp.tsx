import { signal } from '@preact/signals';
import { encodeReturn } from '../domain/leaveCode';
import { analyzeLeave } from '../domain/leave';
import { ROLE_LABEL } from '../domain/defaults';
import type { ISODate, LeaveForm, LeaveKind, Role } from '../domain/types';
import { Segmented } from './components';
import { md, num, ymLabel } from './format';
import { Icon } from './icons';
import { LeaveCalendar } from './LeaveCalendar';
import { copyText, today } from './store';

const who = signal<string | null>(null);
const picks = signal<Record<ISODate, LeaveKind>>({});
const mode = signal<LeaveKind>('off');
const note = signal('');
const message = signal<string | null>(null);
const copied = signal(false);
/** LINE 分享網址只在手機和平板有效；電腦上會跳到 LINE 官網，所以改成複製 */
const onPhone = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const lineUrl = (text: string) => `https://line.me/R/share?text=${encodeURIComponent(text)}`;

const draftKey = (form: LeaveForm, id: string) => `clinic-scheduler.draft:${form.ym}:${id}`;
function choose(form: LeaveForm, id: string): void {
  who.value = id;
  message.value = null;
  window.scrollTo(0, 0);
  try {
    const d = JSON.parse(localStorage.getItem(draftKey(form, id)) ?? 'null') as { picks?: Record<ISODate, LeaveKind>; note?: string } | null;
    picks.value = d?.picks ?? {};
    note.value = d?.note ?? '';
  } catch { picks.value = {}; note.value = ''; }
}
function saveDraft(form: LeaveForm): void {
  try { localStorage.setItem(draftKey(form, who.value!), JSON.stringify({ picks: picks.value, note: note.value })); } catch { /* 無痕模式不能存，不影響回傳 */ }
}

export function EmployeeApp({ form }: { form: LeaveForm }) {
  const me = form.staff.find((s) => s.id === who.value);
  return (
    <main class="employee">
      {!me ? <PickName form={form} /> : message.value ? <Done text={message.value} /> : <PickDays form={form} />}
    </main>
  );
}

function PickName({ form }: { form: LeaveForm }) {
  const roles: Role[] = ['assistant', 'reception', 'floater', 'doctor'];
  return (
    <>
      <h1>{ymLabel(form.ym)}排休</h1>
      <p class="lead">先點自己的名字。{form.deadline ? <>請在 <strong>{md(form.deadline)}</strong> 前回傳。</> : null}</p>
      {roles.map((r) => {
        const list = form.staff.filter((s) => s.role === r);
        return list.length ? (
          <section class="group" key={r} aria-label={ROLE_LABEL[r]}>
            <div class="group-head"><h2>{ROLE_LABEL[r]}</h2></div>
            <div class="group-body">{list.map((s) => (
              <button key={s.id} type="button" class="row row-btn" onClick={() => choose(form, s.id)}><span class="row-title">{s.name}</span><Icon name="right" size={18} /></button>
            ))}</div>
          </section>
        ) : null;
      })}
      <p class="fine">你選的日期只會用 LINE 傳給主管。這個網頁沒有資料庫，草稿只留在這台裝置。</p>
    </>
  );
}

function PickDays({ form }: { form: LeaveForm }) {
  const me = form.staff.find((s) => s.id === who.value)!, r = analyzeLeave(form, me.id, picks.value);
  const canSend = r.canSubmit || r.toPick === 0;
  const late = form.deadline !== null && today() > form.deadline, begun = today().slice(0, 7) >= form.ym;
  const toggle = (d: ISODate) => {
    const next = { ...picks.value };
    if (next[d] === mode.value) delete next[d]; else next[d] = mode.value;
    picks.value = next;
    saveDraft(form);
  };
  const send = () => {
    const days = Object.entries(picks.value).sort(([a], [b]) => a.localeCompare(b));
    const list = (k: LeaveKind) => days.filter(([, v]) => v === k).map(([d]) => md(d)).join('、');
    const code = encodeReturn({ staffId: me.id, ym: form.ym, days: picks.value, note: note.value, submittedAt: new Date().toISOString() }, me.name);
    const text = [`【排休回傳】${ymLabel(form.ym)}`, me.name, r.picked ? `排休 ${r.picked} 天：${list('off')}` : '不用另外排休', r.annual ? `特休 ${r.annual} 天：${list('annual')}` : '',
      note.value.trim() ? `備註：${note.value.trim()}` : '', '', code, '（上面這行是系統代碼，請不要改）'].filter((x, i) => x || i === 5).join('\n');
    message.value = text;
    copied.value = false;
    window.scrollTo(0, 0);
    // 電腦多半是櫃檯共用，送出後不留草稿；手機留著，從 LINE 切回來還能改
    if (onPhone) location.href = lineUrl(text);
    else try { localStorage.removeItem(draftKey(form, me.id)); } catch { /* 沒存過就不用刪 */ }
  };
  return (
    <>
      <div class="emp-head">
        <h1>{ymLabel(form.ym)}排休</h1>
        <button type="button" class="btn small" onClick={() => (who.value = null)}>{me.name}<span class="muted">換人</span></button>
      </div>
      {late ? <p class="strip error"><Icon name="alert" size={18} />已超過回傳期限 {md(form.deadline!)}，送出前先跟主管說一聲。</p>
        : begun ? <p class="strip error"><Icon name="alert" size={18} />{ymLabel(form.ym)}已經開始了，班表可能排好了。送出前先跟主管說一聲。</p> : null}

      <section class="quota" aria-live="polite">
        <div class="quota-row"><p class="quota-main">{r.toPick === 0 && !r.picked ? <>休診日已經休滿</> : r.remaining > 0 ? <>還可以選 <b>{r.remaining}</b> 天</> : r.remaining === 0 ? <>已選滿 <b>{r.picked}</b> 天</> : <>多選了 <b>{-r.remaining}</b> 天</>}</p>
        <div class="slots" aria-hidden="true">{Array.from({ length: Math.max(r.toPick, r.picked) }, (_, i) => <i key={i} class={i < r.picked ? (i < r.toPick ? 'full' : 'extra') : ''} />)}</div></div>
        <p class="quota-sub">本月應休 {r.offTotal} 天，休診已算 {r.closedOff} 天，自己選 {r.toPick} 天</p>
      </section>

      <div class="card pad">
        <Segmented<LeaveKind> label="假別" value={mode.value} onChange={(v) => (mode.value = v)} options={[{ id: 'off', label: '選排休' }, { id: 'annual', label: '選特休' }]} />
        <LeaveCalendar form={form} carryStreak={me.carryStreak} picks={picks.value} onToggle={toggle} />
        <p class="legend"><span><i class="key band" />上班</span><span><i class="key band over" />連續超過 {form.maxStreak} 天</span></p>
      </div>

      <section class="group" aria-label="試算">
        <div class="group-head"><h2>這樣選的結果</h2></div>
        <div class="group-body calc">
          <div class="row"><span>最多上班</span><b>{r.workDays} 天</b></div>
          <div class="row"><span>預估工時上限</span><b>{num(r.estimatedHours)} 小時</b></div>
          <div class="row"><span>最長連續上班</span><b class={r.longestStreak > form.maxStreak ? 'warn-text' : ''}>{r.longestStreak} 天</b></div>
          {r.annual ? <div class="row"><span>特休</span><b>{r.annual} 天</b></div> : null}
        </div>
      </section>
      {r.messages.length ? <ul class="inline-alerts">{r.messages.map((m) => <li key={m.text} class={m.tone === 'ok' ? 'good' : m.tone === 'warn' ? 'notice' : 'critical'}><Icon name={m.tone === 'ok' ? 'okCircle' : m.tone === 'warn' ? 'info' : 'alert'} size={18} /><span>{m.text}</span></li>)}</ul> : null}

      <label class="field"><span>想跟主管說的話（可不填）</span>
        <input type="text" maxLength={60} value={note.value} placeholder="例：20 號要回診，晚診可以上" onInput={(e) => { note.value = e.currentTarget.value; saveDraft(form); }} />
      </label>
      <div class="sticky-cta">
        <button type="button" class="btn primary big" disabled={!canSend} onClick={send}><Icon name="send" size={20} />{onPhone ? '用 LINE 回傳' : '產生回傳訊息'}</button>
        {!canSend ? <span class="fine">先在日曆上點想休的日子</span> : null}
      </div>
    </>
  );
}

function Done({ text }: { text: string }) {
  const copy = async () => { copied.value = await copyText(text); };
  const copyLabel = copied.value ? '已複製，到 LINE 貼上' : onPhone ? 'LINE 沒打開？複製文字' : '複製文字';
  return (
    <>
      <h1>{onPhone ? '選主管或群組，按傳送' : '複製後貼到 LINE'}</h1>
      <p class="lead">{onPhone ? 'LINE 會跳出來，內容已經填好。傳出去才算完成。' : '整段一起貼給主管或群組。傳出去才算完成。'}</p>
      <pre class="message">{text}</pre>
      <div class="stack">
        {onPhone ? <a class="btn primary big" href={lineUrl(text)}><Icon name="send" size={20} />再開一次 LINE</a> : null}
        <button type="button" class={`btn big ${onPhone ? '' : 'primary'}`} onClick={() => { void copy(); }}><Icon name={copied.value ? 'check' : 'copy'} size={20} />{copyLabel}</button>
        <button type="button" class="btn ghost big" onClick={() => { message.value = null; copied.value = false; }}>回去改日期</button>
      </div>
    </>
  );
}

export function BrokenLink() {
  return (
    <main class="employee">
      <h1>這個連結不完整</h1>
      <p class="lead">可能是複製時少了幾個字。請主管重新傳一次，或回到 LINE 群組直接點原本的連結。</p>
    </main>
  );
}
