import calendar from 'lucide-static/icons/calendar-days.svg?raw';
import calendarOff from 'lucide-static/icons/calendar-off.svg?raw';
import clock from 'lucide-static/icons/clock.svg?raw';
import shield from 'lucide-static/icons/shield-check.svg?raw';
import settings from 'lucide-static/icons/settings.svg?raw';
import left from 'lucide-static/icons/chevron-left.svg?raw';
import right from 'lucide-static/icons/chevron-right.svg?raw';
import down from 'lucide-static/icons/chevron-down.svg?raw';
import wand from 'lucide-static/icons/wand-sparkles.svg?raw';
import alert from 'lucide-static/icons/triangle-alert.svg?raw';
import coins from 'lucide-static/icons/coins.svg?raw';
import info from 'lucide-static/icons/info.svg?raw';
import okCircle from 'lucide-static/icons/circle-check.svg?raw';
import check from 'lucide-static/icons/check.svg?raw';
import x from 'lucide-static/icons/x.svg?raw';
import copy from 'lucide-static/icons/copy.svg?raw';
import send from 'lucide-static/icons/send.svg?raw';
import lock from 'lucide-static/icons/lock.svg?raw';
import printer from 'lucide-static/icons/printer.svg?raw';
import dl from 'lucide-static/icons/download.svg?raw';
import ul from 'lucide-static/icons/upload.svg?raw';
import plus from 'lucide-static/icons/plus.svg?raw';
import minus from 'lucide-static/icons/minus.svg?raw';
import trash from 'lucide-static/icons/trash-2.svg?raw';
import undo from 'lucide-static/icons/undo-2.svg?raw';
import external from 'lucide-static/icons/external-link.svg?raw';
import paste from 'lucide-static/icons/clipboard-paste.svg?raw';
import pencil from 'lucide-static/icons/pencil.svg?raw';
import panelClose from 'lucide-static/icons/panel-right-close.svg?raw';
import panelOpen from 'lucide-static/icons/panel-right-open.svg?raw';
import swap from 'lucide-static/icons/arrow-left-right.svg?raw';

const ICONS = {
  calendar, calendarOff, clock, shield, settings, left, right, down, wand, alert, coins, info, okCircle, check, x, copy,
  send, lock, printer, dl, ul, plus, minus, trash, undo, external, paste, pencil, panelClose, panelOpen, swap,
};
export type IconName = keyof typeof ICONS;

const inner = (svg: string): string => svg.replace(/^[\s\S]*?<svg[\s\S]*?>/, '').replace(/<\/svg>\s*$/, '');

/** 圖示來源：Lucide（ISC 授權），打包時直接寫進檔案 */
export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg class="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" dangerouslySetInnerHTML={{ __html: inner(ICONS[name]) }} />
  );
}
