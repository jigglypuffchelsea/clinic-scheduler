import type { ComponentChildren } from 'preact';
import { useEffect, useId, useRef } from 'preact/hooks';
import { holidaysKnown } from '../domain/calendar';
import type { SessionId } from '../domain/types';
import { Icon } from './icons';
import { state, toastMsg, undo, ym } from './store';

export function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T; options: { id: T; label: string; badge?: number; tone?: 'good' | 'bad' }[]; onChange: (v: T) => void; label: string;
}) {
  return (
    <div class="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" class={o.tone} aria-pressed={o.id === value} onClick={() => onChange(o.id)}>
          {o.label}{o.badge ? <span class="seg-badge">{o.badge}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled }: {
  checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean;
}) {
  return (
    <button type="button" role="switch" class="switch" aria-checked={checked} aria-label={label} disabled={disabled}
      onClick={() => onChange(!checked)}><i /></button>
  );
}

export function Stepper({ value, min, max, step = 1, unit, label, onChange }: {
  value: number; min: number; max: number; step?: number; unit?: string; label: string; onChange: (v: number) => void;
}) {
  const set = (v: number) => onChange(Math.min(max, Math.max(min, Math.round(v / step) * step)));
  return (
    <div class="stepper" role="group" aria-label={label}>
      <button type="button" aria-label={`${label}減少`} disabled={value <= min} onClick={() => set(value - step)}><Icon name="minus" size={16} /></button>
      <output aria-live="polite">{value}{unit ? <small>{unit}</small> : null}</output>
      <button type="button" aria-label={`${label}增加`} disabled={value >= max} onClick={() => set(value + step)}><Icon name="plus" size={16} /></button>
    </div>
  );
}

/** 分組清單裡的一列 */
export function Row({ title, note, children, htmlFor }: {
  title: ComponentChildren; note?: ComponentChildren; children?: ComponentChildren; htmlFor?: string;
}) {
  return (
    <div class="row">
      <div class="row-text">
        {htmlFor ? <label for={htmlFor}>{title}</label> : <span class="row-title">{title}</span>}
        {note ? <span class="row-note">{note}</span> : null}
      </div>
      {children ? <div class="row-control">{children}</div> : null}
    </div>
  );
}

export function Group({ title, note, children, action, grid }: {
  title: string; note?: ComponentChildren; children: ComponentChildren; action?: ComponentChildren; grid?: boolean;
}) {
  const id = useId();
  return (
    <section class="group" aria-labelledby={id}>
      <div class="group-head"><h2 id={id}>{title}</h2>{action}</div>
      <div class={`group-body ${grid ? 'people-grid' : ''}`}>{children}</div>
      {note ? <p class="group-note">{note}</p> : null}
    </section>
  );
}

/** 國定假日資料沒收錄到的年份：明講會少算，不讓人以為沒事 */
export function HolidayGap() {
  if (holidaysKnown(ym.value)) return null;
  return <p class="strip warn" role="status"><Icon name="alert" size={18} /><span>{ym.value.slice(0, 4)} 年的國定假日還沒收錄，休診、應休天數和加倍工資都沒算進去。重新整理網頁看看有沒有新版；還沒有的話，在班表點那一天，手動改成休診。</span></p>;
}

export function SessionTag({ id, full }: { id: SessionId; full?: boolean }) {
  const s = state.value.config.sessions[id];
  return <span class={`session-tag s-${id}`}>{full ? s.name : s.short}</span>;
}

/** 手機底部面板／桌機置中視窗。用原生 dialog，Esc 與焦點由瀏覽器處理 */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ComponentChildren }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} class="sheet" aria-label={title} onClose={onClose}
      onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }}>
      <div class="sheet-inner">
        <header class="sheet-head"><h2>{title}</h2>
          <button type="button" class="icon-btn" aria-label="關閉" onClick={() => ref.current?.close()}><Icon name="x" /></button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

export function Toast() {
  const t = toastMsg.value;
  return (
    <div class="toast-region" role="status" aria-live="polite">
      {t ? <div class="toast"><span>{t.text}</span>{t.undo ? <button type="button" onClick={undo}>復原</button> : null}</div> : null}
    </div>
  );
}
