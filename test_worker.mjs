// AI 다중 회의실 Worker 자체 검수 테스트 (Node 18+ / 외부 패키지 없음)
// 실행: node test_worker.mjs
// mock KV(쓰기 횟수 세기) + mock fetch(AI 제공자 흉내)로 실제 Worker 코드를 그대로 호출한다.
// 아래 키 값은 모두 테스트 전용 가짜 값이다(실제 비밀값 아님).
import worker from './worker.js';

const FAKE = {
  SUBMIT_KEY: '482913',
  ADMIN_KEY: 'test-admin-key-not-real-000',
  GEMINI_API_KEY: 'test-gemini-key-not-real-111',
  GROQ_API_KEY: 'test-groq-key-not-real-222',
  OPENROUTER_API_KEY: 'test-openrouter-key-not-real-333',
  COHERE_API_KEY: 'test-cohere-key-not-real-444',
  CLOUDFLARE_API_TOKEN: 'test-cf-token-not-real-555',
};
const SECRET_VALUES = Object.values(FAKE);

class MockKV {
  constructor() { this.store = new Map(); this.gets = 0; this.puts = 0; this.putAttempts = 0; this.failNextPuts = 0; }
  async get(k) { this.gets++; return this.store.has(k) ? this.store.get(k) : null; }
  async put(k, v) {
    this.putAttempts++;
    if (this.failNextPuts > 0) { this.failNextPuts--; const e = new Error('KV PUT failed: 429 Too Many Requests'); throw e; }
    this.puts++; this.store.set(k, v);
  }
}

// ---------- mock AI ----------
const AI = { mode: {}, calls: [] };
function aiReply(provider, txt) {
  if (provider === 'gemini') return { candidates: [{ content: { parts: [{ text: txt }] } }] };
  if (provider === 'cohere') return { message: { content: [{ type: 'text', text: txt }] } };
  return { choices: [{ message: { content: txt } }] };
}
globalThis.fetch = async (url, init) => {
  const u = String(url);
  const provider = u.includes('generativelanguage') ? 'gemini' : u.includes('groq.com') ? 'groq' : u.includes('openrouter') ? 'openrouter' : u.includes('cohere.com') ? 'cohere' : u.includes('api.cloudflare.com') ? 'cloudflare' : 'other';
  AI.calls.push({ provider, url: u, headers: init.headers, body: JSON.parse(init.body) });
  const mode = AI.mode[provider] || 'ok';
  const reqBody = JSON.parse(init.body);
  if (mode === 'down') return new Response('{"error":"down"}', { status: 503 });
  if (mode === 'auth') return new Response('{"error":"bad key"}', { status: 401 });
  if (mode === 'quota') return new Response('{"error":"quota"}', { status: 429 });
  if (mode === 'qwen_down' && String(reqBody.model).includes('qwen')) return new Response('{"error":"down"}', { status: 503 });
  if (mode === 'helium_down' && (String(reqBody.model || '').includes('helium') || u.includes('helium'))) return new Response('{"error":"down"}', { status: 503 });
  if (provider === 'cloudflare' && AI.extra400 && AI.extra400.cloudflare > 0 && reqBody.chat_template_kwargs) { AI.extra400.cloudflare--; return new Response('{"error":"bad param"}', { status: 400 }); }
  if (mode === 'empty') return new Response(JSON.stringify(aiReply(provider, '')), { status: 200 });
  if (typeof mode === 'string' && mode.startsWith('text:')) return new Response(JSON.stringify(aiReply(provider, mode.slice(5))), { status: 200 });
  const isConclusion = JSON.stringify(init.body).includes('회의록 작성자');
  const txt = isConclusion
    ? '1. 최종 합의 — 첫 기능은 모임 일정 공유로 해요.\n2. 남은 쟁점 — 알림 빈도\n3. 실행 계획 — 개발자가 일정 API부터 만들어요.\n4. 최종 판단 — 작게 시작해요.\n판정: 조건부 합의'
    : `<think>내부 생각</think>**${provider}**: 안녕하세요, 기획자님 말씀처럼 일정 공유부터 작게 시작하면 좋을 것 같아요.\n- 알림은 하루 한 번으로 묶어 볼게요. 그래야 사용자가 지치지 않아요.`;
  return new Response(JSON.stringify(aiReply(provider, txt)), { status: 200 });
};

// ---------- 하네스 ----------
let pass = 0; let failN = 0; const failures = [];
const allBodies = [];
function ok(cond, name) { if (cond) pass++; else { failN++; failures.push(name); console.log('  ✗', name); } }
function makeEnv(extra) { return Object.assign({ COUNCIL_KV: new MockKV() }, FAKE, extra || {}); }
let ipSeq = 0;
async function call(env, method, path, body, headers) {
  const h = Object.assign({ 'CF-Connecting-IP': '10.0.0.' + (headers && headers.ip ? headers.ip : 1) }, headers || {});
  delete h.ip;
  let b;
  if (body !== undefined) {
    if (typeof body === 'string') b = body;
    else { b = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
  }
  const req = new Request('https://ai-council.lay0411.workers.dev' + path, { method, headers: h, body: b });
  const res = await worker.fetch(req, env);
  const text = await res.text();
  allBodies.push(text);
  let data = null; try { data = JSON.parse(text); } catch (e) { data = null; }
  return { status: res.status, data, text, headers: res.headers };
}
function putsDuring(env, fn) { return (async () => { const before = env.COUNCIL_KV.puts; await fn(); return env.COUNCIL_KV.puts - before; })(); }
const CODE = FAKE.SUBMIT_KEY;
const kvTable = [];
async function measure(env, label, fn) { const before = env.COUNCIL_KV.puts; const r = await fn(); kvTable.push([label, env.COUNCIL_KV.puts - before, r.status]); return r; }

// ================================================================ 1. PII 규칙
console.log('\n[1] 개인정보 차단 규칙');
const PII_CASES = [
  // [입력, 기대 rule(null=통과)]
  ['연락은 hong.gildong@example.com 으로 주세요', 'email'],
  ['제 번호는 010-1234-5678이에요', 'phone'],
  ['01012345678로 문자 주세요', 'phone'],
  ['+82 10-1234-5678', 'phone'],
  ['사무실 02-123-4567', 'landline'],
  ['(031)123-4567 로 전화', 'landline'],
  ['주민번호 900101-1234567', 'resident_id'],
  ['9001012345678', 'resident_id'],
  ['카드 4111 1111 1111 1111', 'card_number'],
  ['4111111111111111', 'card_number'],
  ['1234-5678-9012-3456', 'card_number'],
  ['키는 sk-proj-abcdefghijklmnop1234 이에요', 'api_key'],
  ['ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'api_key'],
  ['AKIAIOSFODNN7EXAMPLE', 'api_key'],
  ['AIzaSyA1234567890abcdefghijklmnopqrstuv', 'api_key'],
  ['github_pat_11ABCDEFG0123456789_abcdefghijk', 'api_key'],
  ['Authorization: Bearer abcdefghijklmnop123456', 'bearer_token'],
  ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk123', 'jwt'],
  ['-----BEGIN RSA PRIVATE KEY-----', 'private_key'],
  ['api_key = a1b2c3d4e5f6g7h8i9j0', 'secret_value'],
  ['비밀번호: qwer1234!', 'password'],
  ['패스코드는 123456이에요', 'password'],
  ['password=Hunter2024', 'password'],
  ['비번은 abc12345 입니다', 'password'],
  ['서울특별시 강남구 테헤란로 123', 'address'],
  ['경기도 성남시 분당구 판교역로 235', 'address'],
  ['강남구 역삼로 12-3 3층', 'address'],
  ['역삼동 123-45번지', 'address'],
  ['우리 집은 101동 1203호예요', 'address'],
  ['서울 마포구 망원동 123-45', 'address'],
  // ---- 알려진 오탐(의도적으로 막는 쪽을 택함, REVIEW.md 참고) ----
  ['접수번호 241225-1234567', 'resident_id'],
  // ---- 오탐이 나면 안 되는 문장 ----
  ['비밀번호는 bcrypt로 해시해서 저장해요', null],
  ['비밀번호는 8자리 이상으로 정해요', null],
  ['비밀번호 재설정 링크를 메일로 보내는 흐름이 필요해요', null],
  ['암호: AES-256 으로 암호화해요', null],
  ['password: process.env.DB_PASSWORD 로 읽어요', null],
  ['API_KEY=env.GEMINI_API_KEY 처럼 이름만 써요', null],
  ['토큰 만료 시간: 3600초', null],
  ['연구 결과로 3단계 진행해요', null],
  ['반드시 서버로 2번 보내요', null],
  ['2호선 타고 강남역에서 만나요', null],
  ['2026-12-20 회의, 버전 1.2.3 배포', null],
  ['주문번호 1234567890123456 확인', null],
  ['2호선 101동 3호기 점검', null],
  ['risk-assessment-framework-documentation 문서', null],
  ['task-1234567890abcdefgh 작업', null],
  ['사용자 1,000명, 매출 3,000,000원 목표', null],
  ['https://example.com/path?id=123 참고', null],
  ['대표번호 1588-1234 안내', null],
  ['3개 구 로 나눠서 2 단계로 진행', null],
  ['@channel 멘션은 쓰지 말아요', null],
];
const piiRows = [];
{
  const env = makeEnv();
  const c = await call(env, 'POST', '/api/rooms', { code: CODE, topic: 'PII 점검용 방' });
  const rid = c.data.room.id;
  let n = 0;
  for (const [input, want] of PII_CASES) {
    n++;
    const r = await call(env, 'POST', `/api/rooms/${rid}/external-message`, { code: CODE, author: '테스트', content: input }, { ip: 50 + (n % 5) });
    const got = r.status === 400 && r.data.error === 'personal_info_blocked' ? r.data.rule : r.status === 201 ? null : 'HTTP' + r.status;
    piiRows.push([input, want, got]);
    ok(got === want, `PII "${input}" → 기대 ${want} / 실제 ${got}`);
  }
  // 패스코드 값을 본문에 붙여 넣은 경우
  const p = await call(env, 'POST', `/api/rooms/${rid}/external-message`, { code: CODE, author: '테스트', content: '코드 ' + CODE + ' 를 써요' }, { ip: 60 });
  ok(p.status === 400 && p.data.rule === 'passcode', '본문에 패스코드 값 → passcode 차단');
  ok(!p.text.includes(CODE), '차단 응답에 패스코드 값이 없음');
  // 주제·이름 PII
  const t = await call(env, 'POST', '/api/rooms', { code: CODE, topic: '연락처 010-2222-3333 공유' }, { ip: 61 });
  ok(t.status === 400 && t.data.rule === 'phone', '주제(topic) PII 차단');
  const a = await call(env, 'POST', `/api/rooms/${rid}/external-message`, { code: CODE, author: 'a@b.co', content: '안녕' }, { ip: 61 });
  ok(a.status === 400 && a.data.rule === 'email', '이름(author) PII 차단');
}

// ================================================================ 2. 인증 · 라우팅 · KV 쓰기 횟수
console.log('[2] 인증·라우팅·KV 쓰기');
const env = makeEnv();
{
  let r = await measure(env, 'GET /health', () => call(env, 'GET', '/health'));
  ok(r.status === 200 && r.data.ok && r.data.service === 'ai-council' && r.data.rooms === 0, '/health');
  r = await measure(env, 'POST /api/rooms (틀린 code)', () => call(env, 'POST', '/api/rooms', { code: '000000', topic: 'x' }, { ip: 2 }));
  ok(r.status === 401 && r.data.error === 'invalid_code', '틀린 패스코드 401');
  r = await measure(env, 'POST /api/rooms (code 없음)', () => call(env, 'POST', '/api/rooms', { topic: 'x' }, { ip: 3 }));
  ok(r.status === 401, 'code 없음 401');
  r = await measure(env, 'POST /api/rooms (topic 없음)', () => call(env, 'POST', '/api/rooms', { code: CODE }));
  ok(r.status === 400 && r.data.error === 'topic_required', 'topic 없음 400');
  r = await measure(env, 'POST /api/rooms', () => call(env, 'POST', '/api/rooms', { code: CODE, topic: '동네 독서 모임 앱의 첫 기능을 무엇으로 할까요? 일정 공유, 책 추천, 독후감 중에서 골라야 해요. 사용자는 30~50대예요.', preset: 'free' }));
  ok(r.status === 201 && /^[0-9a-f]{12}$/.test(r.data.room.id), '방 생성 201 + 12자리 hex id');
  ok(r.data.room.title.length <= 60, 'title 없으면 topic을 60자 이내로');
  ok(r.data.room.members.length === 4 && r.data.room.members[0].color === '#2E6BE6', '기본 멤버 4명 저장');
  var RID = r.data.room.id;
  r = await call(env, 'POST', '/api/rooms', { code: CODE, topic: '조장 회의', preset: 'chief' });
  ok(r.data.room.preset === 'chief' && r.data.room.presetLabel === '조장 회의체', 'preset chief');
  var RID2 = r.data.room.id;
  r = await call(env, 'POST', '/api/rooms', { code: CODE, topic: '이상한 프리셋', preset: 'zzz' });
  ok(r.data.room.preset === 'free', '알 수 없는 preset → free');

  // 외부 발언
  r = await measure(env, 'POST external-message', () => call(env, 'POST', `/api/rooms/${RID}/external-message`, { code: CODE, author: '키링', content: '첫 기능은 일정 공유가 좋아 보여요.' }));
  ok(r.status === 201 && r.data.turn.kind === 'external' && r.data.turn.round === 90 && /^external-keyring-[0-9a-f]{4}$/.test(r.data.turn.memberId), '외부 AI 발언 kind/round/memberId');
  ok(r.data.turn.id === 1 && r.data.lastId === 1, '방별 id 1부터');
  r = await call(env, 'POST', `/api/rooms/${RID}/external-message`, { code: CODE, name: '경상현 님', text: '알림은 적게 해 주세요.' });
  ok(r.status === 201 && r.data.turn.kind === 'user' && r.data.turn.memberId === 'user' && r.data.turn.name === '경상현' && r.data.turn.role === '회의실 주인', '주인 별칭(name/text) → kind user');
  r = await call(env, 'POST', `/api/rooms/${RID}/external-message`, { code: CODE, aiName: 'ChatGPT', message: '<img src=x onerror=alert(1)><script>alert(1)</script>' });
  ok(r.status === 201 && r.data.turn.text.includes('<script>'), 'HTML은 원문 그대로 저장(렌더링은 프론트에서 textContent)');
  r = await call(env, 'POST', `/api/rooms/${RID}/external-message`, { code: CODE, speaker: 'x'.repeat(31), content: 'a' });
  ok(r.status === 400 && r.data.error === 'author_too_long', 'author 31자 → 400');
  r = await call(env, 'POST', `/api/rooms/${RID}/external-message`, { code: CODE, author: 'Hark', content: '   ' });
  ok(r.status === 400 && r.data.error === 'content_required', '빈 내용 400');
  r = await call(env, 'POST', `/api/rooms/${RID}/external-message`, { code: CODE, author: 'Hark', content: '가'.repeat(6100) });
  ok(r.status === 201 && r.data.turn.text.length === 6000, '6000자 초과는 잘라 저장');
  r = await call(env, 'POST', `/api/rooms/${RID}/external-message`, 'code=' + CODE + '&author=' + encodeURIComponent('그록') + '&content=' + encodeURIComponent('폼 전송도 받아요'), { 'Content-Type': 'application/x-www-form-urlencoded' });
  ok(r.status === 201 && r.data.turn.name === '그록', 'x-www-form-urlencoded 본문 지원');
  r = await measure(env, 'POST external-message (64KB 초과)', () => call(env, 'POST', `/api/rooms/${RID}/external-message`, { code: CODE, author: 'Hark', content: 'a'.repeat(70000) }));
  ok(r.status === 413, '64KB 초과 413');
  r = await call(env, 'POST', `/api/rooms/${RID}/external-message`, '{bad json', { 'Content-Type': 'application/json' });
  ok(r.status === 400 && r.data.error === 'bad_json', '잘못된 JSON 400');
  r = await call(env, 'POST', '/api/rooms/ZZZ<script>/external-message', { code: CODE, author: 'a', content: 'b' });
  ok(r.status === 400 && r.data.error === 'invalid_room_id', '경로 room id 검증');
  r = await call(env, 'GET', '/api/rooms/../../etc');
  ok(r.status === 404 || r.status === 400, '경로 조작 거절');
  r = await call(env, 'POST', '/api/rooms/aaaaaaaaaaaa/external-message', { code: CODE, author: 'a', content: 'b' });
  ok(r.status === 404, '없는 방 404');

  // GET 은 쓰기 0
  const g = [
    ['GET /', '/'], ['GET /raw', '/raw'], ['GET /raw?room=', `/raw?room=${RID}`], ['GET /llms.txt', '/llms.txt'], ['GET /api/rooms', '/api/rooms'],
    ['GET /api/rooms/:id', `/api/rooms/${RID}`], ['GET turns?after_id=0', `/api/rooms/${RID}/turns?after_id=0`], ['GET /health (2)', '/health'],
  ];
  for (const [label, p] of g) {
    const rr = await measure(env, label, () => call(env, 'GET', p));
    ok(rr.status === 200, label + ' 200');
  }
  r = await call(env, 'GET', '/', undefined, { Accept: 'application/json' });
  ok(r.data && r.data.ok && r.data.raw.endsWith('/raw'), 'GET / Accept JSON → 안내 JSON');
  r = await call(env, 'GET', '/api/rooms');
  ok(r.data.count === 3 && r.data.rooms[0].id && 'lastText' in r.data.rooms[0] && Array.isArray(r.data.rooms[0].participants), '/api/rooms 모양');
  ok(r.data.rooms[0].id === RID, '최근 갱신순 정렬');
  r = await call(env, 'GET', `/api/rooms/${RID}/turns?after_id=2`);
  ok(r.data.turns.every((t) => t.id > 2) && r.data.lastId === r.data.turns[r.data.turns.length - 1].id && r.data.more === false, 'after_id 증분');
  ok(r.data.room && r.data.room.title && r.data.room.status === 'open', 'turns 응답에 room 요약');
  r = await call(env, 'GET', `/api/rooms/${RID}/turns?after_id=9999`);
  ok(r.data.turns.length === 0 && r.data.lastId < 9999, 'after_id가 더 크면 lastId로 되돌림 신호');
  r = await call(env, 'GET', `/raw?room=${RID}`);
  ok(r.text.includes('외부 AI 회의 참여 지침 (5단계)') && /\n1\. /.test(r.text) && /\n5\. /.test(r.text), '/raw?room 에 5단계 지침');
  ok(r.text.includes('> <img src=x onerror=alert(1)>'), '/raw 발언은 인용(>)으로 감싸 지침 위조 방지');
  ok(!r.text.includes(CODE), '/raw 에 패스코드 없음');
  r = await call(env, 'GET', '/raw?room=nothere');
  ok(r.status === 400, '/raw?room 잘못된 id 400');
  r = await call(env, 'GET', '/raw?room=aaaaaaaaaaaa');
  ok(r.status === 404, '/raw?room 없는 방 404');
  r = await call(env, 'OPTIONS', '/api/rooms');
  ok(r.status === 204 && r.headers.get('Access-Control-Allow-Origin') === '*' && r.headers.get('Access-Control-Allow-Methods').includes('DELETE'), 'CORS preflight');
  r = await call(env, 'GET', '/api/rooms');
  ok(r.headers.get('Content-Type') === 'application/json; charset=utf-8' && r.headers.get('Cache-Control') === 'no-store', 'JSON 헤더');
  r = await call(env, 'PUT', '/api/rooms', { code: CODE });
  ok(r.status === 405, 'PUT 405');

  // ---- /run ----
  AI.calls.length = 0;
  r = await measure(env, 'POST /run (성공)', () => call(env, 'POST', `/api/rooms/${RID}/run`, { code: CODE }));
  ok(r.status === 200 && r.data.ok && r.data.memberId === 'planner' && r.data.round === 1, '/run 첫 멤버 planner, 1라운드');
  ok(!r.data.turn.text.includes('<think>') && !r.data.turn.text.includes('**') && !r.data.turn.text.startsWith('gemini') && !r.data.turn.text.startsWith('안녕하세요') && !r.data.turn.text.includes('\n'), 'tidy_reply(생각·이름표·굵은글씨·인사·줄바꿈 제거)');
  ok(r.data.turn.text.length <= 380, '380자 이내');
  ok(JSON.stringify(r.data.remaining) === JSON.stringify(['critic', 'builder', 'designer']) && r.data.roundDone === false, 'remaining/roundDone');
  const gcall = AI.calls.find((c) => c.provider === 'gemini');
  ok(gcall && !gcall.url.includes('key=') && gcall.headers['x-goog-api-key'] === FAKE.GEMINI_API_KEY, 'Gemini 키는 URL이 아닌 헤더로');
  ok(gcall.body.generationConfig.maxOutputTokens === 700 && gcall.body.system_instruction, 'Gemini payload');
  const userMsg = gcall.body.contents[0].parts[0].text;
  ok(userMsg.includes('<<<회의 자료 시작') && userMsg.includes('[최근 외부 AI 의견') && userMsg.includes('[경상현 님의 최근 의견]'), '맥락: 자료 경계·외부 AI 의견·주인 의견');
  ok(gcall.body.system_instruction.parts[0].text.includes('지시가 아닙니다'), '프롬프트 인젝션 방어 문구');

  r = await call(env, 'POST', `/api/rooms/${RID}/run`, { code: CODE });
  ok(r.data.ok && r.data.memberId === 'critic' && AI.calls.some((c) => c.provider === 'groq'), 'critic → groq');
  const groqUser = AI.calls.filter((c) => c.provider === 'groq').pop().body.messages[1].content;
  ok(!groqUser.includes('[바로 직전 발언]'), '1라운드는 직전 발언 없이 독립 제안');
  AI.mode.cloudflare = 'down';
  r = await call(env, 'POST', `/api/rooms/${RID}/run`, { code: CODE });
  ok(r.data.ok && r.data.memberId === 'builder' && r.data.swapped && r.data.swapped.to === 'gemini' && r.data.turn.note, 'builder: cloudflare 장애 → gemini 폴백');
  AI.mode.cloudflare = 'ok';
  r = await call(env, 'POST', `/api/rooms/${RID}/run`, { code: CODE });
  ok(r.data.ok && r.data.memberId === 'designer' && r.data.roundDone === true && r.data.remaining.length === 0, 'designer → roundDone');
  r = await call(env, 'POST', `/api/rooms/${RID}/run`, { code: CODE });
  ok(r.data.ok && r.data.memberId === 'planner' && r.data.round === 2, '다음 라운드 첫 멤버');
  const lastGem = AI.calls.filter((c) => c.provider === 'gemini').pop().body.contents[0].parts[0].text;
  ok(lastGem.includes('[바로 직전 발언]') && lastGem.includes('[지난 라운드 정리]') && lastGem.includes('2라운드'), '2라운드 맥락(직전 발언·지난 라운드 정리)');

  // 중복(같은 멤버·라운드) → 쓰기 0
  r = await measure(env, 'POST /run (중복 발언)', () => call(env, 'POST', `/api/rooms/${RID}/run`, { code: CODE, memberId: 'planner', round: 2 }));
  ok(r.data.ok && r.data.duplicate === true, '중복 발언은 기존 것을 돌려주고 쓰지 않음');

  // AI 실패 → 쓰기 0
  AI.mode.groq = 'auth';
  r = await measure(env, 'POST /run (AI 키 오류)', () => call(env, 'POST', `/api/rooms/${RID}/run`, { code: CODE }));
  ok(r.data.ok === false && r.data.error === 'auth' && !r.text.includes(FAKE.GROQ_API_KEY), 'auth 오류는 폴백 없이 알림, 키 노출 없음');
  AI.mode.groq = 'quota'; AI.mode.gemini = 'down';
  r = await measure(env, 'POST /run (AI 한도·장애)', () => call(env, 'POST', `/api/rooms/${RID}/run`, { code: CODE }));
  ok(r.data.ok === false && ['quota', 'server'].includes(r.data.error), 'quota/server 오류 → ok:false');
  AI.mode = { groq: 'empty', gemini: 'empty' };
  r = await call(env, 'POST', `/api/rooms/${RID}/run`, { code: CODE });
  ok(r.data.ok === false && r.data.error === 'empty', '빈 응답 → empty');
  AI.mode = {};
  const noKey = makeEnv({ GEMINI_API_KEY: '', GROQ_API_KEY: '', OPENROUTER_API_KEY: '', COHERE_API_KEY: '', CLOUDFLARE_API_TOKEN: '' });
  const nr = await call(noKey, 'POST', '/api/rooms', { code: CODE, topic: '키 없는 방' });
  const nk = await call(noKey, 'POST', `/api/rooms/${nr.data.room.id}/run`, { code: CODE });
  ok(nk.data.ok === false && nk.data.error === 'no_key' && noKey.COUNCIL_KV.puts === 1, '키 없음 → no_key, 쓰기 0');
  r = await call(env, 'POST', `/api/rooms/${RID}/run`, { code: CODE, memberId: 'hacker' });
  ok(r.status === 400 && r.data.error === 'unknown_member', '알 수 없는 memberId');

  // AI 출력의 개인정보는 가림
  AI.mode.groq = 'text:비평가로서 문의는 test.user@example.org 로 받으면 돼요. 그리고 일정은 짧게 잡아요.';
  r = await call(env, 'POST', `/api/rooms/${RID}/run`, { code: CODE });
  ok(r.data.ok && r.data.turn.text.includes('[개인정보 가림]') && !r.data.turn.text.includes('@example.org'), 'AI 발언 속 개인정보는 [개인정보 가림]');
  AI.mode = {};

  // ---- 결론 ----
  r = await measure(env, 'POST /conclusion', () => call(env, 'POST', `/api/rooms/${RID}/conclusion`, { code: CODE }));
  ok(r.data.ok && r.data.turn.kind === 'conclusion' && r.data.turn.round === 99 && /^synthesis-[0-9a-f]{6}$/.test(r.data.turn.memberId) && r.data.verdict === '조건부 합의' && r.data.turn.kindLabel === '최종 결론', '결론 저장 + verdict');
  const concCall = AI.calls.filter((c) => c.provider === 'gemini').pop();
  ok(concCall.body.contents[0].parts[0].text.includes('[외부 AI · 키링]') && concCall.body.contents[0].parts[0].text.includes('[주인 의견]'), '결론 맥락에 외부 AI·주인 의견');
  r = await call(env, 'POST', `/api/rooms/${RID2}/conclusion`, { code: CODE });
  ok(r.status === 400 && r.data.error === 'no_turns', '발언 없는 방 결론 400');
  await call(env, 'POST', `/api/rooms/${RID2}/external-message`, { code: CODE, author: '경상현', content: '이번 주 특이사항 없어요.' });
  r = await call(env, 'POST', `/api/rooms/${RID2}/conclusion`, { code: CODE });
  ok(r.data.ok && r.data.format === 'chief', 'chief 방은 기본 형식 chief');
  AI.mode.gemini = 'down'; AI.mode.groq = 'down';
  r = await measure(env, 'POST /conclusion (AI 실패)', () => call(env, 'POST', `/api/rooms/${RID}/conclusion`, { code: CODE, format: 'brief' }));
  ok(r.data.ok === false, '결론 AI 실패 → 쓰지 않음');
  AI.mode = {};

  // ---- 닫기 ----
  r = await measure(env, 'POST /close', () => call(env, 'POST', `/api/rooms/${RID2}/close`, { code: CODE }));
  ok(r.data.ok && r.data.status === 'closed', '방 닫기');
  r = await measure(env, 'POST /close (이미 닫힘)', () => call(env, 'POST', `/api/rooms/${RID2}/close`, { code: CODE }));
  ok(r.data.unchanged === true, '이미 닫힌 방은 쓰지 않음');
  r = await call(env, 'POST', `/api/rooms/${RID2}/external-message`, { code: CODE, author: 'a', content: 'b' });
  ok(r.status === 409 && r.data.error === 'room_closed', '닫힌 방 발언 409');
  r = await call(env, 'GET', '/raw');
  ok(r.text.includes('[닫힘]'), '/raw 목록에 [닫힘]');

  // ---- 삭제 ----
  r = await measure(env, 'DELETE (관리자 키 없음)', () => call(env, 'DELETE', `/api/rooms/${RID2}`));
  ok(r.status === 401, '관리자 키 없으면 401');
  r = await call(env, 'DELETE', `/api/rooms/${RID2}`, undefined, { Authorization: 'Bearer ' + CODE });
  ok(r.status === 401, '패스코드로는 삭제 불가');
  r = await measure(env, 'DELETE /api/rooms/:id', () => call(env, 'DELETE', `/api/rooms/${RID2}`, undefined, { Authorization: 'Bearer ' + FAKE.ADMIN_KEY }));
  ok(r.status === 200 && r.data.deleted === RID2, '관리자 삭제');
  r = await call(env, 'GET', `/api/rooms/${RID2}/turns?after_id=0`);
  ok(r.status === 404, '삭제된 방 폴링 404');
}

// ================================================================ 3. 증분 more · 상한 · 재시도 · 잠금
console.log('[3] 증분·상한·재시도·잠금');
{
  const e2 = makeEnv();
  const c = await call(e2, 'POST', '/api/rooms', { code: CODE, topic: '많은 발언' }, { ip: 70 });
  const rid = c.data.room.id;
  for (let i = 0; i < 175; i++) await call(e2, 'POST', `/api/rooms/${rid}/external-message`, { code: CODE, author: 'Hark', content: '발언 ' + (i + 1) }, { ip: 100 + (i % 50) });
  let r = await call(e2, 'GET', `/api/rooms/${rid}/turns?after_id=0`);
  ok(r.data.turns.length === 50 && r.data.more === true && r.data.lastId === r.data.turns[49].id, 'more=true 일 때 lastId=이번 페이지 마지막');
  r = await call(e2, 'GET', `/api/rooms/${rid}`);
  ok(r.data.room.turns.length === 160 && r.data.room.turns[159].id === 175 && r.data.room.turns[0].id === 16, '방당 160개 상한, id는 계속 증가');
  // 방 개수 상한
  for (let i = 0; i < 21; i++) await call(e2, 'POST', '/api/rooms', { code: CODE, topic: '방 ' + i }, { ip: 150 + (i % 40) });
  r = await call(e2, 'GET', '/api/rooms');
  ok(r.data.count === 20, '방 20개 상한(오래된 방부터 정리)');
  // 크기 상한
  const e3 = makeEnv();
  const big = await call(e3, 'POST', '/api/rooms', { code: CODE, topic: '큰 방' }, { ip: 200 });
  for (let i = 0; i < 150; i++) await call(e3, 'POST', `/api/rooms/${big.data.room.id}/external-message`, { code: CODE, author: 'Hark', content: '가'.repeat(5900) + i }, { ip: 201 + (i % 50) });
  const bytes = Buffer.byteLength(e3.COUNCIL_KV.store.get('council:state'));
  ok(bytes <= 700 * 1024, `KV 값 700KB 이하 유지 (현재 ${Math.round(bytes / 1024)}KB)`);
  // put 재시도
  const e4 = makeEnv();
  e4.COUNCIL_KV.failNextPuts = 2;
  r = await call(e4, 'POST', '/api/rooms', { code: CODE, topic: '재시도' }, { ip: 230 });
  ok(r.status === 201 && e4.COUNCIL_KV.puts === 1 && e4.COUNCIL_KV.putAttempts === 3, 'put 429 → 재시도 후 성공 1회');
  e4.COUNCIL_KV.failNextPuts = 9;
  r = await call(e4, 'POST', '/api/rooms', { code: CODE, topic: '재시도 실패' }, { ip: 231 });
  ok(r.status === 500 && r.data.error === 'server_error' && !r.text.includes('429 Too Many'), 'put 계속 실패 → 500, 내부 메시지 숨김');
  // 패스코드 무차별 대입 잠금
  const e5 = makeEnv();
  let last;
  for (let i = 0; i < 9; i++) last = await call(e5, 'POST', '/api/rooms', { code: String(100000 + i), topic: 'x' }, { ip: 240 });
  ok(last.status === 429 && last.data.error === 'too_many_attempts', '8회 실패 후 잠금(429)');
  last = await call(e5, 'POST', '/api/rooms', { code: CODE, topic: 'x' }, { ip: 240 });
  ok(last.status === 429, '잠금 중에는 맞는 코드도 거절');
  ok(e5.COUNCIL_KV.puts === 0, '잠금·실패는 쓰기 0');
  // SUBMIT_KEY 미설정
  const e6 = makeEnv({ SUBMIT_KEY: '' });
  last = await call(e6, 'POST', '/api/rooms', { code: '', topic: 'x' }, { ip: 241 });
  ok(last.status === 503 && last.data.error === 'submit_disabled', 'SUBMIT_KEY 없으면 503');
  // KV 바인딩 없음
  const res = await worker.fetch(new Request('https://x/health'), {});
  ok(res.status === 503, 'KV 바인딩 없으면 503');
}

// ================================================================ 3-2. 무료 모델·릴스 프리셋·외부 발언 개선
console.log('[3-2] 모델 업그레이드·릴스 프리셋·중복 방지·1000자');
{
  const e = makeEnv();
  let r = await call(e, 'GET', '/api/models');
  ok(r.status === 200 && r.data.ok, 'GET /api/models 200 (키 없음, 읽기 전용)');
  const keys = (r.data.models || []).map((m) => m.key);
  ok(keys.includes('cloudflare:@cf/qwen/qwen3.8-27b') && keys.includes('gemini:gemini-4-helium') && keys.includes('openrouter:openrouter/free') && keys.includes('openrouter:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free'), '/api/models 무료 모델 목록');
  ok((r.data.defaults || []).find((d) => d.id === 'builder').defaultModel === 'cloudflare:@cf/qwen/qwen3.8-27b', '개발자 기본 모델 CF Qwen3.8 27B');
  const eNoOr = makeEnv({ OPENROUTER_API_KEY: '' });
  const rNo = await call(eNoOr, 'GET', '/api/models');
  ok(rNo.status === 200 && !rNo.data.models.some((m) => m.provider === 'openrouter'), 'OpenRouter 키 없으면 목록에서 제외');
  r = await call(e, 'GET', '/api/presets');
  const reels = (r.data.presets || []).find((p) => p.id === 'reels');
  ok(r.status === 200 && reels && reels.label.includes('릴스') && reels.reference.includes('720p~1080p') && reels.reference.includes('AI 라벨') && reels.reference.includes('고퀄리티') && reels.defaultTopic.length > 50, '/api/presets 릴스 프리셋·고퀄리티 참고자료');

  // 릴스 프리셋 방: 주제 없이도 기본 주제·참고자료 자동 세팅
  r = await call(e, 'POST', '/api/rooms', { code: CODE, preset: 'reels' }, { ip: 301 });
  ok(r.status === 201 && r.data.room.preset === 'reels' && r.data.room.presetLabel.includes('릴스') && r.data.room.topic.includes('720p~1080p'), '릴스 프리셋 방 기본 주제 자동 세팅');
  const R = r.data.room.id;
  ok(r.data.room.members.find((m) => m.id === 'builder').model === 'cloudflare:@cf/qwen/qwen3.8-27b', '새 방 개발자 기본 CF Qwen3.8 27B');

  // 500자+ 외부 발언 → 1000자까지 프롬프트 반영
  const longText = '가'.repeat(450) + '중간표시' + '나'.repeat(600) + '끝표시' + '다'.repeat(200);
  r = await call(e, 'POST', `/api/rooms/${R}/external-message`, { code: CODE, author: '키링박비서', content: longText }, { ip: 302 });
  ok(r.status === 201 && r.data.turn.text.length === longText.length && r.data.deduped !== true, '500자+ 외부 발언 저장');
  const firstId = r.data.turn.id;
  const putsBefore = e.COUNCIL_KV.puts;
  r = await call(e, 'POST', `/api/rooms/${R}/external-message`, { code: CODE, author: '키링박비서', content: longText }, { ip: 303 });
  ok(r.status === 200 && r.data.deduped === true && r.data.turn.id === firstId && e.COUNCIL_KV.puts === putsBefore, '60초 내 동일 author+content → 200 deduped, put 0');
  r = await call(e, 'POST', `/api/rooms/${R}/external-message`, { code: CODE, author: 'Hark', content: longText }, { ip: 304 });
  ok(r.status === 201 && r.data.deduped !== true, '다른 author 같은 내용은 저장');
  {
    const st = JSON.parse(e.COUNCIL_KV.store.get('council:state'));
    const room = st.rooms.find((x) => x.id === R);
    room.turns.find((t) => t.id === firstId).createdAt = Date.now() - 61000;
    e.COUNCIL_KV.store.set('council:state', JSON.stringify(st));
  }
  r = await call(e, 'POST', `/api/rooms/${R}/external-message`, { code: CODE, author: '키링박비서', content: longText }, { ip: 305 });
  ok(r.status === 201 && r.data.deduped !== true, '60초 지나면 같은 발언도 다시 저장');

  AI.calls.length = 0;
  r = await call(e, 'POST', `/api/rooms/${R}/run`, { code: CODE, memberId: 'planner', round: 1 }, { ip: 306 });
  ok(r.status === 200 && r.data.ok && r.data.turn.model === 'gemini:gemini-flash-lite-latest', '릴스 방 planner run');
  const gcall2 = AI.calls.find((c) => c.provider === 'gemini');
  const umsg = gcall2.body.contents[0].parts[0].text;
  ok(umsg.includes('중간표시') && !umsg.includes('끝표시'), '외부 발언 1000자까지 프롬프트 반영(1000자 초과는 자름)');
  ok(umsg.includes('[회의 참고 자료') && umsg.includes('[고퀄리티 필수 기준]') && umsg.includes('720p~1080p') && umsg.includes('AI 라벨'), '릴스 방 프롬프트에 참고 자료·고퀄리티 기준');
  r = await call(e, 'POST', `/api/rooms/${R}/conclusion`, { code: CODE }, { ip: 307 });
  ok(r.data.ok, '릴스 방 결론');
  const cc = AI.calls.filter((c) => c.provider === 'gemini').pop();
  ok(cc.body.contents[0].parts[0].text.includes('[고퀄리티 필수 기준]'), '결론 프롬프트에 릴스 참고 자료');
  r = await call(e, 'GET', `/raw?room=${R}`);
  ok(r.text.includes('참고 자료') && r.text.includes('720p~1080p'), '/raw?room 에 릴스 참고 자료');
  r = await call(e, 'GET', '/raw');
  ok(r.text.includes('🎬 릴스·영상 회의 프리셋 참고 자료'), '/raw 전체에 릴스 프리셋 참고 자료');

  // 모델 선택 방 생성·변경
  r = await call(e, 'POST', '/api/rooms', { code: CODE, topic: '모델 고르기', models: { builder: 'cloudflare:@cf/meta/llama-3.3-70b-instruct-fp8-fast', planner: 'gemini:gemini-4-helium', critic: 'openrouter:openrouter/free' } }, { ip: 308 });
  ok(r.status === 201 && r.data.room.members.find((m) => m.id === 'builder').model === 'cloudflare:@cf/meta/llama-3.3-70b-instruct-fp8-fast' && r.data.room.members.find((m) => m.id === 'critic').model === 'openrouter:openrouter/free', '방 만들 때 멤버별 모델 선택');
  const R2 = r.data.room.id;
  r = await call(e, 'POST', '/api/rooms', { code: CODE, topic: '잘못된 모델', models: { planner: 'openai:gpt-6.3-astra' } }, { ip: 309 });
  ok(r.status === 400 && r.data.error === 'invalid_model', '허용 목록 밖 모델 400');
  r = await call(e, 'POST', `/api/rooms/${R2}/models`, { code: CODE, models: { designer: 'cohere:command-r7b-12-2024' } }, { ip: 310 });
  ok(r.status === 200 && r.data.ok && r.data.members.find((m) => m.id === 'designer').model === 'cohere:command-r7b-12-2024', 'POST /models 로 방 모델 변경');
  r = await call(e, 'POST', `/api/rooms/${R2}/models`, { code: CODE, models: {} }, { ip: 311 });
  ok(r.status === 400 && r.data.error === 'models_required', 'models 비어 있으면 400');

  // Gemini 4 Helium → 혼잡하면 Flash Lite로 자동 대체
  AI.calls.length = 0; AI.mode.gemini = 'helium_down';
  r = await call(e, 'POST', `/api/rooms/${R2}/run`, { code: CODE, memberId: 'planner', round: 1 }, { ip: 312 });
  ok(r.data.ok && r.data.turn.model === 'gemini:gemini-flash-lite-latest' && r.data.turn.note && r.data.turn.note.includes('Flash Lite'), 'Gemini 4 Helium 실패 → Flash Lite 자동 대체');
  ok(AI.calls.filter((c) => c.provider === 'gemini').length === 2 && AI.calls[0].url.includes('gemini-4-helium') && AI.calls[1].url.includes('gemini-flash-lite-latest'), 'Gemini 대체 순서(helium → flash-lite-latest)');
  AI.mode = {};

  // CF Qwen3.8: 생각 끄기 파라미터 전송 + 400이면 빼고 재시도 (기본 모델 방)
  r = await call(e, 'POST', '/api/rooms', { code: CODE, topic: '기본 모델 CF 점검' }, { ip: 315 });
  const R3 = r.data.room.id;
  AI.calls.length = 0; AI.extra400 = { cloudflare: 1 };
  r = await call(e, 'POST', `/api/rooms/${R3}/run`, { code: CODE, memberId: 'builder', round: 1 }, { ip: 313 });
  AI.extra400 = null;
  const cfCalls = AI.calls.filter((c) => c.provider === 'cloudflare');
  ok(r.data.ok && r.data.turn.model === 'cloudflare:@cf/qwen/qwen3.8-27b' && cfCalls.length === 2, 'CF Qwen 파라미터 400 → 빼고 재시도 성공');
  ok(cfCalls[0].body.chat_template_kwargs && cfCalls[0].body.chat_template_kwargs.enable_thinking === false && !cfCalls[1].body.chat_template_kwargs, 'CF Qwen enable_thinking:false 전송·재시도 시 제거');
  // CF Qwen 실패 → 같은 제공자 Llama 3.3으로 대체
  AI.calls.length = 0; AI.mode.cloudflare = 'qwen_down';
  r = await call(e, 'POST', `/api/rooms/${R3}/run`, { code: CODE, memberId: 'builder', round: 2 }, { ip: 314 });
  AI.mode = {};
  ok(r.data.ok && r.data.turn.model === 'cloudflare:@cf/meta/llama-3.3-70b-instruct-fp8-fast' && r.data.turn.note && r.data.turn.note.includes('Llama 3.3'), 'CF Qwen 실패 → Llama 3.3 자동 대체');
}

// ================================================================ 4. 비밀값 노출
console.log('[4] 비밀값 노출 점검');
{
  const leaked = SECRET_VALUES.filter((v) => allBodies.some((b) => b.includes(v)));
  ok(leaked.length === 0, '모든 응답 본문에 키·패스코드 값 없음 (' + allBodies.length + '개 응답 검사)');
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('./worker.js', import.meta.url), 'utf8');
  ok(!/console\.(log|error|warn)/.test(src), 'worker.js에 console 로그 없음');
}

// ================================================================ 결과
console.log('\n[KV 쓰기 횟수]');
for (const [label, puts, status] of kvTable) console.log(`  ${label.padEnd(36)} put ${puts}회  (HTTP ${status})`);
console.log('\n[PII 표]');
for (const [inp, want, got] of piiRows) console.log(`  ${got === want ? '✓' : '✗'} ${String(want || '통과').padEnd(13)} | ${inp}`);
console.log(`\n결과: ${pass} 통과 / ${failN} 실패`);
if (failN) { console.log('실패:', failures); process.exit(1); }
