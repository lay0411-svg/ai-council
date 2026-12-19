// index.html 안의 인라인 <script> 내용으로 CSP sha256 해시를 다시 계산해 넣는다.
// index.html의 스크립트를 고친 뒤에는 반드시 `node build_csp.mjs` 를 한 번 실행하세요(안 하면 화면이 동작하지 않음).
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const file = new URL('./index.html', import.meta.url);
let html = readFileSync(file, 'utf8');
const m = /<script>([\s\S]*?)<\/script>/.exec(html);
if (!m) throw new Error('inline <script> not found');
const hash = 'sha256-' + createHash('sha256').update(m[1], 'utf8').digest('base64');
html = html.replace(/script-src '[^']*'/, `script-src '${hash}'`);
writeFileSync(file, html);
console.log('CSP script hash:', hash);
