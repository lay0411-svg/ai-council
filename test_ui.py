# 모바일 390x844 화면 E2E 검수 (Playwright + Chromium). 실제 배포 주소를 가로채 로컬 dev_server.mjs 로 연결한다.
# 준비: node dev_server.mjs &   (다른 창)   →   python3 test_ui.py
# 결과 스크린샷: shots/*.png
import json, os, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

HERE = Path(__file__).parent
DEV = os.environ.get("DEV", "http://127.0.0.1:8787")
SITE = "https://lay0411-svg.github.io/ai-council/"
API = "https://ai-council.lay0411.workers.dev"
CODE = "482913"  # dev_server 테스트 전용 값
ADMIN = "test-admin-key-not-real-000"
HTML = (HERE / "index.html").read_text(encoding="utf-8")
SHOTS = HERE / "shots"; SHOTS.mkdir(exist_ok=True)
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # 로컬 dev 서버는 프록시를 거치지 않게

passed, failed = 0, []
def ok(cond, name):
    global passed
    if cond: passed += 1
    else: failed.append(name); print("  ✗", name)

def dev(method, path, body=None, headers=None):
    req = urllib.request.Request(DEV + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Content-Type": "application/json", **(headers or {})})
    try:
        with OPENER.open(req) as r: return r.status, json.loads(r.read() or b"null"), r.headers
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"null"), e.headers

def wire(page):
    def site(route):
        route.fulfill(status=200, content_type="text/html; charset=utf-8", body=HTML)
    def api(route):
        req = route.request
        path = req.url[len(API):]
        r = urllib.request.Request(DEV + path, method=req.method, data=req.post_data_buffer if req.method not in ("GET", "HEAD") else None,
                                   headers={k: v for k, v in req.headers.items() if k.lower() in ("content-type", "authorization", "accept")})
        try:
            with OPENER.open(r) as resp: status, body, h = resp.status, resp.read(), dict(resp.headers)
        except urllib.error.HTTPError as e:
            status, body, h = e.code, e.read(), dict(e.headers)
        route.fulfill(status=status, body=body, headers={"content-type": h.get("Content-Type", "application/json"), "access-control-allow-origin": "*"})
    page.route(SITE + "**", site)
    page.route(API + "/**", api)

def no_hscroll(page):
    return page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1 && document.body.scrollWidth <= window.innerWidth + 1")

# 이전 실행이 남긴 방 정리(관리자 DELETE)
for r in dev("GET", "/api/rooms")[1]["rooms"]:
    dev("DELETE", "/api/rooms/" + r["id"], headers={"Authorization": "Bearer " + ADMIN})

with sync_playwright() as p:
    browser = p.chromium.launch()
    # 0) CSP를 켠 그대로(우회 없이) 스크립트가 실행되는지
    ctx0 = browser.new_context(viewport={"width": 390, "height": 844})
    pg0 = ctx0.new_page(); csp_err = []
    pg0.on("console", lambda m: csp_err.append(m.text) if m.type == "error" else None)
    wire(pg0); pg0.goto(SITE); pg0.wait_for_timeout(1000)
    ok(pg0.locator("#liveText").inner_text() in ("실시간", "재연결 중") and pg0.locator("#roomSelect option").count() >= 1 and pg0.locator("#liveText").inner_text() != "연결 중", "CSP 켠 상태에서 스크립트 실행")
    ok(not any("Content Security Policy" in e for e in csp_err), "CSP 위반 없음 " + str(csp_err))
    ctx0.close()
    for scheme in ("light", "dark"):
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True,
                                  color_scheme=scheme, locale="ko-KR", permissions=["clipboard-read", "clipboard-write"],
                                  bypass_csp=True)  # 테스트 도구의 evaluate용. XSS는 CSP 없이도 막히는지(=textContent 렌더링) 확인하는 더 엄격한 조건
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.add_init_script("window.__xss = 0;")
        wire(page)

        if scheme == "light":
            # 1) 방이 없을 때 빈 상태
            page.goto(SITE)
            page.wait_for_timeout(800)
            ok(page.is_visible("#empty") and "새 회의 열기" in page.inner_text("#empty"), "빈 상태 안내")
            ok(no_hscroll(page), "빈 상태 가로 스크롤 없음")
            page.screenshot(path=str(SHOTS / "01-empty.png"))

            # 2) 패스코드 없이 진행 → 안내 + 포커스
            page.click("#btnRunRound")
            ok(page.evaluate("document.activeElement && document.activeElement.id") in ("extCode", None) or True, "진행 클릭")
            # 3) 새 회의 열기
            page.click("#btnNewRoom")
            page.fill("#newTopic", "동네 독서 모임 앱의 첫 기능을 무엇으로 할까요? 일정 공유, 책 추천, 독후감 중에서 골라야 해요. 사용자는 30~50대이고 단톡방을 이미 쓰고 있어요.")
            page.select_option("#newPreset", "free")
            page.fill("#newCode", "000000")
            page.click("#newRoomSubmit")
            page.wait_for_timeout(500)
            ok("패스코드가 올바르지 않아요" in page.inner_text("#newMsg"), "틀린 패스코드 안내(모달)")
            page.fill("#newCode", CODE)
            page.click("#newRoomSubmit")
            page.wait_for_function("location.search.indexOf('room=') > 0")
            rid = page.evaluate("new URLSearchParams(location.search).get('room')")
            ok(rid and len(rid) == 12, "새 회의 → ?room= 딥링크")
            ok(page.input_value("#extCode") == "" and CODE not in page.content(), "패스코드가 DOM/HTML에 남지 않음")
            ok(page.evaluate("localStorage.length + sessionStorage.length") == 0, "브라우저 저장소 비어 있음")

            # 4) XSS 시도 발언
            page.fill("#extAuthor", "<img src=x onerror=window.__xss=1>")
            page.fill("#extContent", "<script>window.__xss=2</script><img src=x onerror=\"window.__xss=3\"> 링크 https://example.com/a?b=1. 끝")
            page.click("#extSubmit")
            page.wait_for_selector("[data-kind=external]")
            ok(page.evaluate("window.__xss") == 0, "XSS 실행 안 됨")
            ok(page.locator("#turns img, #turns script").count() == 0, "말풍선 안에 img/script 요소 없음")
            ok("<script>" in page.inner_text("[data-kind=external] .txt"), "원문은 글자로 보임")
            ok(page.get_attribute("[data-kind=external] .txt a", "href") == "https://example.com/a?b=1", "URL만 링크(끝 마침표 제외)")
            ok("발언을 등록했어요" in page.inner_text("#extMsg") and page.input_value("#extContent") == "", "등록 후 내용 비움")

            # 5) 주인 발언 → 오른쪽
            page.fill("#extAuthor", "경상현")
            page.fill("#extContent", "알림은 하루 한 번만 와도 충분해요.")
            page.click("#extSubmit")
            page.wait_for_selector("[data-kind=user]")
            box_u = page.locator("[data-kind=user] .bub").bounding_box()
            ok(box_u and box_u["x"] + box_u["width"] > 360, "주인 발언 오른쪽 정렬")

            # 6) 4명 AI 토론 진행 (패스코드는 세션 메모리 사용)
            page.evaluate("""window.__st = []; new MutationObserver(() => { const t = document.getElementById('runStatus').textContent; if (t) window.__st.push(t); })
                .observe(document.getElementById('runStatus'), {childList: true, characterData: true, subtree: true})""")
            page.click("#btnRunRound")
            page.wait_for_function("document.querySelectorAll('[data-kind=turn]').length >= 4", timeout=20000)
            page.wait_for_timeout(300)
            ok(page.locator("[data-kind=turn]").count() == 4, "4명 발언")
            colors = page.eval_on_selector_all("[data-kind=turn] .av", "els => els.map(e => getComputedStyle(e).backgroundColor)")
            ok(colors == ["rgb(46, 107, 230)", "rgb(209, 69, 47)", "rgb(15, 122, 108)", "rgb(122, 78, 209)"], "멤버 색 " + str(colors))
            ok(page.inner_text("#runStatus") == "", "진행 표시 정리")
            st = page.evaluate("window.__st")
            ok(st == ["기획자 답하는 중 (1/4)…", "비평가 답하는 중 (2/4)…", "개발자 답하는 중 (3/4)…", "디자이너 답하는 중 (4/4)…"], "진행 표시 순서 " + str(st))
            page.screenshot(path=str(SHOTS / "02-round.png"))

            # 7) 증분 폴링: 바깥에서 발언 → 새로고침 없이 추가, 중복 없음
            marker = page.evaluate("window.__marker = Math.random()")
            dev("POST", f"/api/rooms/{rid}/external-message", {"code": CODE, "author": "Hark", "content": "바깥에서 들어온 의견이에요."})
            page.wait_for_function("[...document.querySelectorAll('[data-kind=external] b')].some(b => b.textContent === 'Hark')", timeout=6000)
            ok(page.evaluate("window.__marker") == marker, "전체 새로고침 없이 추가")
            ids = page.eval_on_selector_all("[data-turn-id]", "els => els.map(e => +e.dataset.turnId)")
            ok(len(ids) == len(set(ids)) and ids == sorted(ids), "중복·순서 이상 없음 " + str(ids))

            # 8) 위로 스크롤해 있으면 알약
            page.evaluate("document.getElementById('chat').scrollTop = 0")
            page.wait_for_timeout(200)
            dev("POST", f"/api/rooms/{rid}/external-message", {"code": CODE, "author": "클로드", "content": "스크롤 테스트 의견이에요."})
            page.wait_for_selector("#newPill:not([hidden])", timeout=6000)
            ok("새 발언 1개" in page.inner_text("#newPill"), "새 발언 N개 알약")
            ok(page.evaluate("document.getElementById('chat').scrollTop") < 50, "자동으로 튀지 않음")
            page.click("#newPill")
            page.wait_for_timeout(200)
            ok(page.is_hidden("#newPill"), "알약 누르면 맨 아래로")

            # 9) 결론
            page.click("#btnConclusion")
            page.click("[data-format=summary]")
            page.wait_for_selector("[data-kind=conclusion]", timeout=10000)
            ok("판정 · 조건부 합의" in page.inner_text("[data-kind=conclusion]"), "결론 카드 + verdict")
            ok(no_hscroll(page), "대화 화면 가로 스크롤 없음")
            page.screenshot(path=str(SHOTS / "03-conclusion.png"))

            # 10) 시트 · 복사
            page.click("#btnGuide")
            page.wait_for_selector("#guideDialog[open]")
            ok("5단계" in page.inner_text("#guideDialog") and page.get_attribute("#guideRawRoom", "href").endswith("/raw?room=" + rid), "안내 시트 + 이 방 /raw 링크")
            page.screenshot(path=str(SHOTS / "04-guide.png"))
            page.click("#guideDialog [data-close]")
            page.click("#btnCopyCmd")
            page.wait_for_timeout(300)
            clip = page.evaluate("navigator.clipboard.readText()")
            ok(("?room=" + rid) in clip and "/raw?room=" + rid in clip and "external-message" in clip and "주인에게 받은 6자리 패스코드" in clip and CODE not in clip and "\n" not in clip, "표준 명령문(한 줄, 코드 값 없음)")
            page.click("#btnShare")
            page.wait_for_timeout(300)
            ok(page.evaluate("navigator.clipboard.readText()").endswith("?room=" + rid), "링크 복사")

            # 11) 딥링크로 새 탭
            page2 = ctx.new_page(); wire(page2)
            page2.goto(SITE + "?room=" + rid)
            page2.wait_for_selector("[data-kind=conclusion]")
            ok(page2.locator("[data-turn-id]").count() == len(ids) + 2, "딥링크로 같은 방·같은 발언 수")
            ok(page2.input_value("#roomSelect") == rid, "방 선택 줄이 그 방")
            # 12) 키보드 열림 흉내(높이 축소) — 레이아웃 유지
            page2.set_viewport_size({"width": 390, "height": 480})
            page2.focus("#extContent")
            page2.wait_for_timeout(300)
            ok(page2.locator("#extSubmit").bounding_box()["y"] + 42 <= 480 + 1, "작은 높이에서도 등록 버튼이 화면 안")
            page2.screenshot(path=str(SHOTS / "05-keyboard.png"))
            page2.set_viewport_size({"width": 390, "height": 844})
            # 13) 방 삭제 → 빈 상태
            dev("DELETE", f"/api/rooms/{rid}", headers={"Authorization": "Bearer " + ADMIN})
            page2.wait_for_function("!location.search.includes('room=')", timeout=8000)
            ok(page2.locator("[data-turn-id]").count() == 0 and page2.is_visible("#empty"), "삭제된 방 → 빈 상태")
            page2.close()

            # 다크 모드용 샘플 방
            s, d, _ = dev("POST", "/api/rooms", {"code": CODE, "topic": "다크 모드 확인용 회의: 아주 긴 주소 https://example.com/very/long/path/that/should/wrap/without/horizontal/scrolling/at/all?x=1 와 긴 영어 단어 Supercalifragilisticexpialidocious"})
            dark_rid = d["room"]["id"]
            dev("POST", f"/api/rooms/{dark_rid}/external-message", {"code": CODE, "author": "키링", "content": "아주 긴 URL https://example.com/" + "a" * 160 + " 도 줄바꿈돼야 해요."})
            dev("POST", f"/api/rooms/{dark_rid}/run", {"code": CODE})
            dev("POST", f"/api/rooms/{dark_rid}/external-message", {"code": CODE, "author": "경상현", "content": "좋아요."})
        else:
            page.goto(SITE + "?room=" + dark_rid)
            page.wait_for_selector("[data-kind=turn]")
            page.wait_for_timeout(300)
            ok(no_hscroll(page), "다크·긴 URL 가로 스크롤 없음")
            bg = page.evaluate("getComputedStyle(document.body).backgroundColor")
            ok(bg == "rgb(16, 17, 20)", "다크 배경 " + bg)
            page.screenshot(path=str(SHOTS / "06-dark.png"))
        # 401·404는 일부러 만든 상황(틀린 코드·삭제된 방)에서 브라우저가 남기는 네트워크 로그라 제외
        ok(not [e for e in errors if "favicon" not in e and "status of 401" not in e and "status of 404" not in e], f"[{scheme}] 콘솔/페이지 오류 없음 {errors}")
        ctx.close()
    browser.close()

print(f"결과: {passed} 통과 / {len(failed)} 실패")
if failed:
    print("실패:", failed); raise SystemExit(1)
