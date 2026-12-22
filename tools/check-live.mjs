// 上線後執行：確認公開網址上的檔案和這裡建置的是同一份。員工連結都會開到那個網址。
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const url = readFileSync('src/config.ts', 'utf8').match(/PUBLIC_URL = '([^']+)'/)?.[1];
const hash = (b) => createHash('sha256').update(b).digest('hex').slice(0, 12);
const res = await fetch(url, { cache: 'no-store' });
const live = hash(Buffer.from(await res.arrayBuffer())), local = hash(readFileSync('index.html'));
console.log(`${url}\n公開版 ${live}（HTTP ${res.status}）\n本機版 ${local}`);
if (live !== local) { console.error('不一致：公開網址不是這一版'); process.exit(1); }
console.log('一致');
