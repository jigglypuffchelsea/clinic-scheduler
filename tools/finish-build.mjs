/**
 * 建置後檢查，並把成品放到三個使用位置。任何一項不過就中止，不會產出半成品。
 *   index.html                                     → GitHub Pages 首頁（主管端與員工端共用）
 *   plugins/clinic-scheduler/skills/setup/assets/  → plugin 複製給使用者的檔案（有這個資料夾才放）
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
// 打包進去的開源套件要附授權聲明，放在檔尾的註解裡，複製單檔時也跟著走
const notices = readFileSync(`${root}THIRD_PARTY_NOTICES.txt`, 'utf8').trim();
const html = readFileSync(`${root}dist/index.html`, 'utf8').replace('</body>', () => `<!--\n${notices}\n-->\n</body>`);
const fail = [];

const csp = (html.match(/http-equiv="Content-Security-Policy" content="([^"]*)"/)?.[1] ?? '').replaceAll('&#39;', "'");
if (!csp.startsWith("default-src 'none'")) fail.push('缺少 CSP，或預設不是全部禁止');
if (/connect-src|https?:/.test(csp)) fail.push('CSP 不應開放任何對外連線');
if (/<(script|link|img|iframe)[^>]+(src|href)="(https?:)?\/\//i.test(html)) fail.push('有外部資源');
if (/<script[^>]+src=/i.test(html)) fail.push('JS 沒有打包進單檔');
if (/<link[^>]+stylesheet/i.test(html)) fail.push('CSS 沒有打包進單檔');
if (/\bfetch\(|XMLHttpRequest|sendBeacon|new WebSocket|EventSource/.test(html)) fail.push('程式含網路請求');
// 不能出現在成品的診所名，一行一個，放在不進 git 的 clinic-names.local
const names = existsSync(`${root}clinic-names.local`) ? readFileSync(`${root}clinic-names.local`, 'utf8').split('\n').map((x) => x.trim()).filter(Boolean) : [];
if (/牙醫(?!師)/.test(html) || names.some((n) => html.includes(n))) fail.push('殘留診所名稱');
// 原始碼、文件、測試也會公開，一起查。圖片查不到，要自己打開看
const open = ['README.md', 'LICENSE', '.gitignore', 'package.json'].filter((f) => existsSync(`${root}${f}`)).concat(['src', 'tests', 'tools', 'docs', 'data', 'plugins', '.claude-plugin'].filter((d) => existsSync(`${root}${d}`)).flatMap((d) => readdirSync(`${root}${d}`, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => `${f.parentPath ?? f.path}/${f.name}`.replace(root, ''))));
for (const f of open) { const text = readFileSync(`${root}${f}`, 'utf8'); if (names.some((n) => text.includes(n))) fail.push(`${f} 有診所名稱`); }
if (!/<meta name="robots" content="noindex/.test(html)) fail.push('缺少不給搜尋引擎收錄的標記');
if (html.includes('cli-scheduler')) fail.push('還有舊網址');
if (!html.includes('<div id="app">')) fail.push('缺少 #app');
if (notices.includes('-->') || !/Jason Miller[\s\S]*-->\s*<\/body>/.test(html)) fail.push('缺少開源套件的授權聲明');

if (fail.length) {
  console.error('建置檢查沒過：\n- ' + fail.join('\n- '));
  process.exit(1);
}
writeFileSync(`${root}index.html`, html);
const pluginCopy = `${root}plugins/clinic-scheduler/skills/setup/assets/`;
if (existsSync(pluginCopy)) writeFileSync(`${pluginCopy}scheduler.html`, html);
writeFileSync(`${root}.nojekyll`, '');
console.log(`建置完成：index.html ${(html.length / 1024).toFixed(0)} KB，單檔、無外部資源、禁止網路請求`);
