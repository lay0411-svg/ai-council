// index.html 정적 검수 (Node 18+, 외부 패키지 없음). 실행: node test_frontend.mjs
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
let pass = 0; const fails = [];
const ok = (c, n) => { if (c) pass++; else { fails.push(n); console.log('  ✗', n); } };

const m = /<script>([\s\S]*?)<\/script>/.exec(html);
const js = m ? m[1] : '';
ok(!!js, '인라인 스크립트 1개');
ok((html.match(/<script/g) || []).length === 1, '외부 스크립트·CDN 없음');
ok(!/<link[^>]+rel=["']?stylesheet/i.test(html) && !/https?:\/\/[^"' ]*cdn/i.test(html), '외부 CSS·CDN 없음');
try { new vm.Script(js); ok(true, 'JS 문법'); } catch (e) { ok(false, 'JS 문법: ' + e.message); }

// CSP 해시가 스크립트와 맞는지
const hash = 'sha256-' + createHash('sha256').update(js, 'utf8').digest('base64');
ok(html.includes(`script-src '${hash}'`), 'CSP script 해시 일치 (다르면 node build_csp.mjs 실행)');

// 필수 id / label
const ids = ['btnGuide', 'btnCopyCmd', 'roomSelect', 'btnNewRoom', 'btnRoomSettings', 'btnShare', 'btnReels', 'chat', 'btnRunRound', 'btnConclusion', 'newTopic', 'newPreset', 'newCode', 'newRoomSubmit', 'newReelsFill', 'newReelsPanel', 'newModelPlanner', 'newModelCritic', 'newModelBuilder', 'newModelDesigner', 'reelsDialog', 'reelsPanel', 'reelsCopy', 'reelsNew', 'settingsDialog', 'settingsForm', 'settingsSubmit', 'setModelPlanner', 'setModelCritic', 'setModelBuilder', 'setModelDesigner', 'extAuthor', 'extContent', 'extCode', 'extSubmit', 'extMsg', 'authorList'];
for (const id of ids) ok(new RegExp(`id="${id}"`).test(html), `#${id} 존재`);
ok(/<main id="chat"/.test(html), '<main id="chat">');
for (const f of ['extAuthor', 'extContent', 'extCode']) ok(new RegExp(`<label for="${f}">`).test(html), `label for=${f}`);
ok(/<label for="extAuthor">AI 이름<\/label>/.test(html) && /<label for="extContent">의견 내용<\/label>/.test(html) && /<label for="extCode">패스코드<\/label>/.test(html), 'label 문구');
ok(/id="extAuthor" name="author" list="authorList" maxlength="30"/.test(html), 'extAuthor 속성');
ok(/id="extContent" name="content" maxlength="6000" rows="2"/.test(html), 'extContent 속성');
ok(/id="extCode" name="code" type="password" maxlength="6" autocomplete="off"/.test(html), 'extCode 속성');
ok(/<button id="extSubmit"[^>]*type="submit">발언 등록<\/button>/.test(html), 'extSubmit 버튼');
ok(/id="extMsg" aria-live="polite"/.test(html), 'extMsg aria-live');
for (const v of ['키링', 'Hark', 'ChatGPT', '클로드', '그록', '코파일럿', '경상현']) ok(html.includes(`<option value="${v}">`), 'datalist ' + v);
for (const v of ['free">자유 토론', 'chief">조장 회의체', 'brief">간담회', 'reels">🎬 릴스·영상 회의']) ok(html.includes(`value="${v}`), 'preset ' + v);
ok(js.includes('/api/models') && js.includes('/api/presets'), '무료 모델·프리셋 API 호출');
ok(js.includes("S.roomId + '/models'"), '방 모델 변경 API 호출');
ok(html.includes('720p~1080p') && html.includes('AI 라벨') && js.includes('FALLBACK_REELS_REF'), '릴스 고퀄리티 참고 기준');
ok(/viewport-fit=cover/.test(html), 'viewport-fit=cover');
ok(/<noscript>[\s\S]*ai-council\.lay0411\.workers\.dev\/raw/.test(html), 'noscript 안내');
ok(/prefers-color-scheme: dark/.test(html), '다크 모드');
ok(/safe-area-inset-bottom/.test(html) && /100dvh/.test(html) && /visualViewport/.test(js), 'iOS 키보드·안전영역');
ok(/data-turn-id/.test(js) && /data-kind/.test(js), '말풍선 data-turn-id / data-kind');
ok(/after_id=/.test(js) && /2500/.test(js), '2.5초 after_id 증분 폴링');
ok(js.includes("var API = 'https://ai-council.lay0411.workers.dev'"), 'API 주소');

// 보안
ok(!/\.innerHTML\s*=|insertAdjacentHTML|outerHTML\s*=|document\.write/.test(js), 'innerHTML/insertAdjacentHTML/document.write 미사용');
ok(!/localStorage|sessionStorage|document\.cookie|indexedDB/.test(js), '패스코드를 저장소에 두지 않음');
ok(!/\beval\(|new Function/.test(js), 'eval 미사용');
ok(!/\b\d{6}\b/.test(js.replace(/#[0-9A-Fa-f]{6}/g, '').replace(/65000|60000|15000|20000|12000|10000/g, '')), 'JS에 6자리 숫자(패스코드 의심) 없음');
ok(!/(SUBMIT_KEY|ADMIN_KEY|GEMINI_API_KEY|GROQ_API_KEY|sk-|AIza)/.test(html), 'HTML에 키 이름·값 없음');
ok(/rel = 'noopener noreferrer nofollow'/.test(js) && /protocol === 'https:'/.test(js), '링크는 http(s)만 + noopener');
ok(!/history\.(push|replace)State\([^;]*\b(code|sessionCode)\b/.test(js), 'URL에 패스코드 넣지 않음');

console.log(`결과: ${pass} 통과 / ${fails.length} 실패`);
if (fails.length) process.exit(1);
