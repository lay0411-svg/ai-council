// 로컬 확인용 개발 서버: 실제 worker.js 를 메모리 KV + 가짜 AI 응답으로 돌린다(배포와 무관, 외부 호출 없음).
// 실행: node dev_server.mjs  → http://127.0.0.1:8787/raw
// 테스트 전용 값: 패스코드 482913, 관리자 키 test-admin-key-not-real-000 (실제 비밀값 아님)
import http from 'node:http';
import worker from './worker.js';

const PORT = Number(process.env.PORT || 8787);
const kv = new Map();
const env = {
  COUNCIL_KV: { get: async (k) => (kv.has(k) ? kv.get(k) : null), put: async (k, v) => { kv.set(k, v); env.__puts++; } },
  __puts: 0,
  SUBMIT_KEY: '482913',
  ADMIN_KEY: 'test-admin-key-not-real-000',
  GEMINI_API_KEY: 'fake', GROQ_API_KEY: 'fake', COHERE_API_KEY: 'fake', CLOUDFLARE_API_TOKEN: 'fake', OPENROUTER_API_KEY: 'fake',
};

const LINES = {
  gemini: '경상현 님 말씀처럼 첫 기능은 하나로 좁히면 좋을 것 같아요. 저는 모임 일정 공유를 먼저 열고, 반응을 보고 책 추천을 붙이는 순서를 제안해요.',
  groq: '기획자님 방향은 좋은데, 일정 공유만 있으면 단톡방과 차이가 없어 보일 수 있어요. 참석 확인 버튼 하나만 더해서 이 앱을 열 이유를 만들어 주시면 좋겠어요.',
  cloudflare: '참석 확인은 모임별 일정 표 하나에 상태 칸만 두면 돼서 구현은 가벼워요. 알림은 하루 한 번 묶어서 보내면 서버 비용도 거의 들지 않아요. 참고 https://developers.cloudflare.com/workers/ 문서가 도움이 돼요.',
  cohere: '화면은 첫 화면에 다음 모임 카드 하나만 크게 두고, 참석 버튼을 엄지 닿는 아래쪽에 두면 좋겠어요. 30~50대 분들이 글씨를 키우지 않아도 읽히게 16px 이상으로 가요.',
  openrouter: '저도 동의해요. 작게 시작해요.',
};
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const u = String(url);
  const p = u.includes('generativelanguage') ? 'gemini' : u.includes('groq.com') ? 'groq' : u.includes('openrouter') ? 'openrouter' : u.includes('cohere.com') ? 'cohere' : u.includes('api.cloudflare.com') ? 'cloudflare' : '';
  if (!p) return realFetch(url, init);
  await new Promise((r) => setTimeout(r, 300));
  const isConc = String(init.body).includes('회의록 작성자');
  const t = isConc ? '1. 최종 합의 — 첫 기능은 모임 일정 공유 + 참석 확인이에요.\n2. 남은 쟁점 — 알림 빈도\n3. 실행 계획 — 개발자: 일정 API, 디자이너: 첫 화면 카드\n4. 최종 판단 — 2주 안에 작게 출시해요.\n판정: 조건부 합의' : LINES[p];
  const body = p === 'gemini' ? { candidates: [{ content: { parts: [{ text: t }] } }] } : p === 'cohere' ? { message: { content: [{ type: 'text', text: t }] } } : { choices: [{ message: { content: t } }] };
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
};

http
  .createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const request = new Request('https://ai-council.lay0411.workers.dev' + req.url, {
      method: req.method,
      headers: Object.assign({}, req.headers, { 'CF-Connecting-IP': req.socket.remoteAddress || '127.0.0.1' }),
      body: ['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? undefined : body,
    });
    const r = await worker.fetch(request, env);
    const h = {};
    r.headers.forEach((v, k) => { h[k] = v; });
    h['x-kv-puts'] = String(env.__puts);
    res.writeHead(r.status, h);
    res.end(Buffer.from(await r.arrayBuffer()));
  })
  .listen(PORT, '127.0.0.1', () => console.log(`dev server http://127.0.0.1:${PORT}  (패스코드 482913, 테스트 전용)`));
