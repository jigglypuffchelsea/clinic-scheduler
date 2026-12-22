import { signal } from '@preact/signals';
import { render } from 'preact';
import { decodeForm, LINK_PREFIX } from './domain/leaveCode';
import { Toast } from './ui/components';
import { BrokenLink, EmployeeApp } from './ui/EmployeeApp';
import { HoursPage } from './ui/HoursPage';
import { Icon, type IconName } from './ui/icons';
import { LeavePage } from './ui/LeavePage';
import { EmployeeRescue, Rescue, UnreadableNotice } from './ui/Rescue';
import { RosterPage } from './ui/RosterPage';
import { RulesPage } from './ui/RulesPage';
import { SettingsPage } from './ui/SettingsPage';
import { alerts, saveFailed, startPersistence } from './ui/store';
import './ui/styles.css';

const PAGES = [
  { id: 'roster', label: '班表', icon: 'calendar', view: RosterPage },
  { id: 'leave', label: '排休', icon: 'calendarOff', view: LeavePage },
  { id: 'hours', label: '工時', icon: 'clock', view: HoursPage },
  { id: 'rules', label: '警示', icon: 'shield', view: RulesPage },
  { id: 'settings', label: '設定', icon: 'settings', view: SettingsPage },
] as const satisfies readonly { id: string; label: string; icon: IconName; view: () => preact.JSX.Element }[];

const hash = signal(location.hash);
window.addEventListener('hashchange', () => {
  hash.value = location.hash;
  persistIfManager();
  window.scrollTo(0, 0);
});

function ManagerApp() {
  const page = PAGES.find((p) => hash.value === `#/${p.id}`) ?? PAGES[0], View = page.view;
  const critical = alerts.value.filter((a) => a.severity === 'critical').length;
  return (
    <div class="shell">
      <a class="skip" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>跳到內容</a>
      <nav class="rail" aria-label="主選單">
        {PAGES.map((p) => (
          <a key={p.id} href={`#/${p.id}`} aria-current={p.id === page.id ? 'page' : undefined}>
            <span class="rail-icon"><Icon name={p.icon} size={22} />{p.id === 'roster' && critical ? <b class="badge" aria-label={`${critical} 件要處理`}>{critical > 99 ? '99+' : critical}</b> : null}</span>
            <span>{p.label}</span>
          </a>
        ))}
      </nav>
      <main id="main" tabIndex={-1}>
        {saveFailed.value ? <p class="strip error" role="alert"><Icon name="alert" size={18} />瀏覽器不讓儲存，關掉就會不見。請先到設定下載備份。</p> : null}
        <UnreadableNotice />
        <Rescue key={page.id}><View /></Rescue>
      </main>
    </div>
  );
}

function App() {
  if (!hash.value.startsWith(LINK_PREFIX)) return <><Rescue><ManagerApp /></Rescue><Toast /></>;
  const form = decodeForm(hash.value.slice(LINK_PREFIX.length));
  return form ? <EmployeeRescue><EmployeeApp form={form} /></EmployeeRescue> : <BrokenLink />;
}

// 員工連結不碰主管的資料：只有主管端才啟動儲存
function persistIfManager(): void {
  const employee = location.hash.startsWith(LINK_PREFIX);
  document.title = employee ? '排休' : '排班';
  if (!employee) startPersistence();
}
persistIfManager();
// 重新整理後從頂端開始，資料出問題的提示才不會被捲出畫面
history.scrollRestoration = 'manual';
render(<App />, document.getElementById('app')!);
