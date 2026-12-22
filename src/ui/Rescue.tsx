import { Component, type ComponentChildren } from 'preact';
import { Icon } from './icons';
import { commit, dismissUnreadable, download, keepPrevious, meta, paused, previousState, rawData, today, unreadable, unreadableData } from './store';

/** 畫面出錯時不要整頁空白：資料還在，讓人先救出來 */
export class Rescue extends Component<{ children: ComponentChildren }, { failed: boolean }> {
  override state = { failed: false };
  static override getDerivedStateFromError() { return { failed: true }; }
  override render() {
    if (!this.state.failed) return this.props.children;
    const prev = previousState();
    return (
      <div class="page narrow">
        <header class="page-head"><h1>這一頁打不開</h1></header>
        <section class="card pad">
          <p>班表資料還在這個瀏覽器裡。先下載一份留底，再試下面的方法。</p>
          <div class="stack">
            <button type="button" class="btn primary" onClick={() => download(`排班備份_${today()}.clinic-roster.json`, rawData(), 'application/json')}><Icon name="dl" size={18} />下載目前的資料</button>
            {prev ? <button type="button" class="btn blue-soft" onClick={() => { keepPrevious(); commit(prev, true); meta.value = { ...meta.value, sample: false, notes: {} }; this.setState({ failed: false }); }}>換回上一份資料</button> : null}
            <button type="button" class="btn blue-soft" onClick={() => location.reload()}>重新整理</button>
          </div>
        </section>
      </div>
    );
  }
}

/** 員工頁出錯：員工沒有資料要救，只要知道怎麼辦 */
export class EmployeeRescue extends Component<{ children: ComponentChildren }, { failed: boolean }> {
  override state = { failed: false };
  static override getDerivedStateFromError() { return { failed: true }; }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main class="employee">
        <h1>這一頁打不開</h1>
        <p class="lead">請重新整理一次。還是不行的話，直接在 LINE 告訴主管你想休哪幾天。</p>
        <button type="button" class="btn primary big" onClick={() => location.reload()}>重新整理</button>
      </main>
    );
  }
}

export function UnreadableNotice() {
  if (paused.value === 'newer') return (
    <div class="strip error confirm" role="alert"><p>這個瀏覽器裡的排班資料，這一頁讀不懂，可能是較新的版本存的。資料沒有動，這一頁先停止存檔。請重新整理；還是一樣的話，改開新版的排班系統。</p>
      <div class="btn-row"><button type="button" class="btn" onClick={() => location.reload()}>重新整理</button></div></div>
  );
  if (!unreadable.value) return null;
  return (
    <div class="strip error confirm" role="alert"><p>這個瀏覽器有一份排班資料讀不出來。原始資料還留著，請先下載，再到「設定」用備份檔還原。{paused.value ? '處理好之前，這裡的修改不會存檔。' : ''}</p>
      <div class="btn-row"><button type="button" class="btn" onClick={() => download(`排班備份_讀不出來_${today()}.clinic-roster.json`, unreadableData() ?? '', 'application/json')}>下載原始資料</button><button type="button" class="btn" onClick={dismissUnreadable}>下載好了，不用再提醒</button></div></div>
  );
}
