"""
End-to-end check of chat: grounded answers with citations, refusals, conversations,
document filter, redaction after deleting a document, and privacy between users.

  # start the API (:4000, worker on) and the web app (:3000), then:
  python e2e/chat_flow.py

With real OpenAI keys the answer wording differs, but every check here still applies.
For an offline run in development: EMBEDDING_PROVIDER=fake LLM_PROVIDER=fake
RETRIEVAL_MIN_SIMILARITY=0.08 on the API. Env: BASE_URL, SHOTS_DIR, CHROME_PATH.
"""
import os, re, uuid
from playwright.sync_api import sync_playwright, expect

BASE = os.environ.get("BASE_URL", "http://localhost:3000")
HERE = os.path.dirname(os.path.abspath(__file__))
FIX = os.path.join(HERE, "fixtures")
SHOTS = os.environ.get("SHOTS_DIR", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
PW = "correct-horse-battery"
ok = lambda m: print("✓", m)


def signup(page, label):
    page.goto(f"{BASE}/signup")
    page.fill("#name", label.title()); page.fill("#email", f"{label}-{uuid.uuid4().hex[:6]}@test.local")
    page.fill("#password", PW); page.fill("#confirmPassword", PW)
    page.click("button[type=submit]")
    expect(page).to_have_url(f"{BASE}/dashboard")


def ask(page, question):
    before = page.get_by_test_id("assistant-message").count()
    page.get_by_label("Your question").fill(question)
    page.get_by_label("Your question").press("Enter")
    expect(page.get_by_test_id("assistant-message")).to_have_count(before + 1, timeout=60_000)
    return page.get_by_test_id("assistant-message").nth(before)


with sync_playwright() as p:
    chrome = os.environ.get("CHROME_PATH")
    b = p.chromium.launch(executable_path=chrome) if chrome else p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1280, "height": 900})
    page = ctx.new_page()
    errors = []
    page.on("console", lambda m: m.type == "error" and errors.append(m.text))

    signup(page, "chatter")
    page.get_by_test_id("file-input").set_input_files([os.path.join(FIX, "fees.pdf"), os.path.join(FIX, "policy-v1.pdf")])
    for title in ["fees.pdf", "policy-v1.pdf"]:
        row = page.locator(f'[data-testid="document-row"][data-title="{title}"]')
        expect(row.get_by_test_id("status")).to_have_text("Ready", timeout=30_000)

    page.get_by_role("link", name="Chat", exact=True).click()
    expect(page).to_have_url(f"{BASE}/dashboard/chat")
    expect(page.get_by_test_id("scope")).to_have_text("All documents (2)"); ok("chat page lists ready documents")

    # 1. Grounded answer with a citation that opens the PDF at the cited page.
    answer = ask(page, "What is the late fee for the Premium plan?")
    expect(answer).to_have_attribute("data-refused", "false")
    sources = answer.get_by_test_id("source")
    expect(sources.first).to_be_visible()
    expect(answer.locator('a[href^="#src-"]').first).to_be_visible()  # [n] marker in the text
    link = sources.first.get_by_test_id("source-link")
    href = link.get_attribute("href")
    page_no = sources.first.get_by_test_id("source-page").inner_text().split()[-1]
    assert re.search(rf"/api/documents/[0-9a-f-]+/file#page={page_no}$", href), href
    pdf = page.request.get(BASE + href.split("#")[0])
    assert pdf.status == 200 and pdf.headers["content-type"] == "application/pdf"
    page.screenshot(path=f"{SHOTS}/7-chat-answer.png")
    ok(f"answer has a citation; its source opens the PDF at page {page_no}")

    # 2. Out-of-scope question is refused.
    refusal = ask(page, "Who won the football world cup in 1983?")
    expect(refusal).to_have_attribute("data-refused", "true")
    expect(refusal).to_contain_text("couldn't find this in your documents")
    expect(refusal.get_by_test_id("source")).to_have_count(0)
    ok("question not covered by the documents is refused, with no sources")

    # 3. Conversation saved; reopening shows the whole exchange.
    convos = page.get_by_test_id("conversation-list").locator("li button:not([aria-label])")
    expect(convos).to_have_count(1)
    expect(convos.first).to_have_text("What is the late fee for the Premium plan?")
    page.get_by_role("button", name="New chat").click()
    expect(page.get_by_test_id("assistant-message")).to_have_count(0)
    convos.first.click()
    expect(page.get_by_test_id("user-message")).to_have_count(2)
    expect(page.get_by_test_id("assistant-message")).to_have_count(2)
    ok("conversation is saved and can be reopened")

    # 4. Document filter: only the selected document is searched.
    page.get_by_role("button", name="New chat").click()
    page.get_by_test_id("scope").click()
    page.get_by_test_id("doc-filter").get_by_text("policy-v1.pdf").click()
    expect(page.get_by_test_id("scope")).to_have_text("1 selected document")
    filtered = ask(page, "How many days do refunds take?")
    titles = filtered.get_by_test_id("source-link").all_inner_texts()
    assert titles and all(t == "policy-v1.pdf" for t in titles), titles
    ok("document filter limits the answer to the selected document")

    # 5. Another user sees none of this.
    ctx2 = b.new_context(); p2 = ctx2.new_page()
    signup(p2, "outsider")
    p2.goto(f"{BASE}/dashboard/chat")
    expect(p2.get_by_text("No conversations yet.")).to_be_visible()
    expect(p2.get_by_text("No documents are ready yet.")).to_be_visible()
    ok("another user has no access to the conversations or documents")

    # 6. Deleting a cited document redacts the answer in history.
    page.get_by_role("link", name="Documents", exact=True).click()
    fees = page.locator('[data-testid="document-row"][data-title="fees.pdf"]')
    fees.get_by_role("button", name="Delete").click()
    fees.get_by_role("button", name="Delete").click()
    expect(fees).to_have_count(0)
    page.get_by_role("link", name="Chat", exact=True).click()
    page.get_by_test_id("conversation-list").get_by_text("What is the late fee for the Premium plan?").click()
    first_answer = page.get_by_test_id("assistant-message").first
    expect(first_answer).to_have_attribute("data-redacted", "true")
    expect(first_answer).to_contain_text("removed because a document it was based on was deleted")
    expect(page.get_by_test_id("user-message").first).to_have_text("What is the late fee for the Premium plan?")
    page.screenshot(path=f"{SHOTS}/8-chat-redacted.png")
    ok("after deleting the document, the answer that cited it is redacted")

    # 7. Long conversations: only the message list scrolls; the question box stays on screen.
    page.get_by_role("button", name="New chat").click()
    for i in range(12):
        ask(page, f"How many days do refunds take? (follow-up {i + 1})")

    def layout_state():
        return page.evaluate("""() => {
            const list = document.querySelector('[data-testid="messages"]');
            const box = document.querySelector('[data-testid="composer"]').getBoundingClientRect();
            return {
                pageScrolls: document.scrollingElement.scrollHeight > window.innerHeight + 1,
                listOverflows: list.scrollHeight > list.clientHeight,
                atBottom: list.scrollHeight - list.scrollTop - list.clientHeight < 40,
                composerVisible: box.top >= 0 && box.bottom <= window.innerHeight,
                composerTop: Math.round(box.top),
            };
        }""")

    page.wait_for_timeout(800)  # smooth scroll settles
    st = layout_state()
    assert st["listOverflows"], st
    assert not st["pageScrolls"], st
    assert st["composerVisible"], st
    assert st["atBottom"], st
    before_top = st["composerTop"]
    ask(page, "How many days do refunds take? (one more)")
    page.wait_for_timeout(800)
    st = layout_state()
    assert st["composerTop"] == before_top and st["atBottom"] and not st["pageScrolls"], st
    page.screenshot(path=f"{SHOTS}/9-chat-long.png")

    page.set_viewport_size({"width": 390, "height": 800})  # phone-sized
    page.wait_for_timeout(500)
    st = layout_state()
    assert st["composerVisible"] and not st["pageScrolls"], st
    page.screenshot(path=f"{SHOTS}/10-chat-long-mobile.png")
    page.set_viewport_size({"width": 1280, "height": 900})
    ok("long chat: only the messages scroll, the question box stays fixed (desktop and phone)")

    expected = re.compile(r"status of (400|401|404|409)")
    unexpected = [e for e in errors if not expected.search(e)]
    assert not unexpected, unexpected
    ok("no unexpected console errors")
    b.close()
print("\nALL CHAT E2E CHECKS PASSED")
