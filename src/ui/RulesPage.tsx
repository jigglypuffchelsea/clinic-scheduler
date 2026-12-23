import { HOUR_SYSTEM_LABEL, RULE_DEFS } from '../domain/defaults';
import type { HourSystem, RuleDef, RuleId } from '../domain/types';
import { Group, Row, Stepper, Switch } from './components';
import { SEVERITY } from './format';
import { Icon } from './icons';
import { alerts, commit, state, ym } from './store';
import { ymLabel } from './format';

const setRule = (id: RuleId, patch: { enabled?: boolean; value?: number }): void =>
  commit({ ...state.value, rules: { ...state.value.rules, [id]: { ...state.value.rules[id], ...patch } } });

export function RulesPage() {
  const { config } = state.value, defs = Object.values(RULE_DEFS);
  const count = (id: RuleId) => alerts.value.filter((a) => a.ruleId === id).length;
  const setConfig = (patch: Partial<typeof config>) => commit({ ...state.value, config: { ...config, ...patch } });
  return (
    <div class="page narrow">
      <header class="page-head"><h1>警示條件</h1></header>
      <p class="lead">改了馬上重算。每條旁邊的數字是 {ymLabel(ym.value)}觸發了幾次。</p>

      <Group title="診所自己的規則" note="這些是你們內部的約定，隨時可以改或關掉。">
        {defs.filter((d) => d.source === 'clinic' && (d.id !== 'C-PAIR' || config.pairing)).map((d) => <RuleRow key={d.id} def={d} hits={count(d.id)} />)}
      </Group>

      <Group title="工時制度" note="變形工時要先經工會同意；沒有工會的，要經勞資會議同意。部分工時人員不能用變形工時，系統會自動改用一般工時檢查。">
        <Row title="適用制度" htmlFor="hour-system" note={{ normal: '每天 8 小時、每週 40 小時，每 7 天休 2 天。', w2: '每天最多 10 小時、每週最多 48 小時，2 週合計 80 小時。', w4: '每天最多 10 小時，4 週合計 160 小時，每 2 週至少 2 天例假。', w8: '每天最多 8 小時、每週最多 48 小時，8 週合計 320 小時。' }[config.hourSystem]}>
          <select id="hour-system" value={config.hourSystem} onChange={(e) => setConfig({ hourSystem: e.currentTarget.value as HourSystem })}>
            {(Object.keys(HOUR_SYSTEM_LABEL) as HourSystem[]).map((h) => <option key={h} value={h}>{HOUR_SYSTEM_LABEL[h]}</option>)}
          </select>
        </Row>
        {config.hourSystem !== 'normal' || config.overtimeConsent ? (
          <Row title="週期從哪天開始算" note={config.overtimeConsent ? '每三個月的加班合計，也從這天的月份開始算。' : undefined} htmlFor="cycle-start"><input id="cycle-start" type="date" value={config.cycleStart} onChange={(e) => e.currentTarget.value && setConfig({ cycleStart: e.currentTarget.value })} /></Row>
        ) : null}
        <Row title="已同意放寬加班上限" note="經工會或勞資會議同意後，每月上限從 46 小時放寬到 54 小時，每三個月合計 138 小時。30 人以上要報備查。">
          <Switch label="已同意放寬加班上限" checked={config.overtimeConsent} onChange={(overtimeConsent) => setConfig({ overtimeConsent })} />
        </Row>
      </Group>

      <Group title="勞基法" note={<>數值查證日 2026 年 12 月 22 日。違法等級的規則不能關，只能設得更嚴。這裡只檢查班表，請假、出勤紀錄和加班費金額不在範圍內。診所要讓員工加班，得先經工會或勞資會議同意；員工 3 人以下的，本人同意即可。有疑問請問勞工局或撥 1955。</>}>
        {defs.filter((d) => d.source === 'law').map((d) => <RuleRow key={d.id} def={d} hits={count(d.id)} />)}
      </Group>
    </div>
  );
}

function RuleRow({ def, hits }: { def: RuleDef; hits: number }) {
  const s = state.value.rules[def.id];
  return (
    <div class={`rule ${s.enabled ? '' : 'off'}`}>
      <div class="rule-text">
        <h3><span class={`sev ${def.severity}`} title={SEVERITY[def.severity].label}><Icon name={SEVERITY[def.severity].icon} size={16} /></span>{def.title}</h3>
        <p>{def.description}</p>
        {def.article ? (def.url ? <a href={def.url} target="_blank" rel="noopener noreferrer">{def.article}<Icon name="external" size={14} /></a> : <span class="muted">{def.article}</span>) : null}
      </div>
      <div class="rule-control">
        <span class={`hits ${hits ? def.severity : ''}`} aria-label={`本月觸發 ${hits} 次`}>{hits}</span>
        {def.range && s.value !== null ? <Stepper label={def.title} value={s.value} min={def.range.min} max={def.range.max} step={def.range.step} unit={def.unit ?? ''} onChange={(value) => setRule(def.id, { value })} /> : null}
        {def.canDisable ? <Switch label={`${def.title}，提醒`} checked={s.enabled} onChange={(enabled) => setRule(def.id, { enabled })} /> : <span class="locked"><Icon name="lock" size={14} />法定</span>}
      </div>
    </div>
  );
}
