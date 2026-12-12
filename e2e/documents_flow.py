"""
End-to-end check of the documents flow through a real browser and the Next.js /api proxy.

  pip install playwright && playwright install chromium
  # start the API (:4000, with the worker on) and the web app (:3000), then:
  python e2e/documents_flow.py

Needs a working embedding provider on the API (OPENAI_API_KEY, or EMBEDDING_PROVIDER=fake for
an offline run in development). Env: BASE_URL, SHOTS_DIR, CHROME_PATH (see auth_flow.py).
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
    email = f"{label}-{uuid.uuid4().hex[:6]}@test.local"
    page.goto(f"{BASE}/signup")
    page.fill("#name", label.title()); page.fill("#email", email)
    page.fill("#password", PW); page.fill("#confirmPassword", PW)
    page.click("button[type=submit]")
    expect(page).to_have_url(f"{BASE}/dashboard")
    return email


def toast(page, text, tone=None):
    t = page.get_by_test_id("toast").filter(has_text=text)
    return t.and_(page.locator(f'[data-tone="{tone}"]')) if tone else t


def close_error_toasts(page):
    """Error pop-ups stay until closed; close them so they don't cover buttons later in the test."""
    for b in page.locator('[data-testid="toast"][data-tone="error"] button[aria-label="Dismiss"]').all():
        b.click()
    expect(page.locator('[data-testid="toast"][data-tone="error"]')).to_have_count(0)


def row(page, title):
    return page.locator(f'[data-testid="document-row"][data-title="{title}"]')


with sync_playwright() as p:
    chrome = os.environ.get("CHROME_PATH")
    b = p.chromium.launch(executable_path=chrome) if chrome else p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1200, "height": 900})
    page = ctx.new_page()
    errors = []
    page.on("console", lambda m: m.type == "error" and errors.append(m.text))

    signup(page, "docs")
    expect(page.get_by_test_id("empty-state")).to_be_visible(); ok("new account starts with an empty list")

    # Upload two PDFs plus one non-PDF in a single batch.
    with open(os.path.join(HERE, "notes.txt"), "w") as f:
        f.write("not a pdf")
    page.get_by_test_id("file-input").set_input_files(
        [os.path.join(FIX, "fees.pdf"), os.path.join(FIX, "policy-v1.pdf"), os.path.join(HERE, "notes.txt")]
    )
    os.remove(os.path.join(HERE, "notes.txt"))
    rejected = toast(page, "1 file not uploaded", "error")
    expect(rejected).to_contain_text("notes.txt: Only PDF files are supported.")
    ok("non-PDF rejected (red pop-up with the reason), PDFs still uploaded")

    # Success disappears by itself; the error pop-up stays until it's closed.
    uploaded = toast(page, "2 files uploaded.", "success")
    expect(uploaded).to_be_visible()
    box, vw = uploaded.bounding_box(), page.viewport_size["width"]
    header = page.locator("header").bounding_box()
    assert box["y"] >= header["y"] + header["height"] and box["y"] < 260, box  # top, below the header
    assert vw - (box["x"] + box["width"]) < 40, box  # right edge
    page.screenshot(path=f"{SHOTS}/12-toast.png")
    expect(uploaded).to_have_count(0, timeout=6_000)
    expect(rejected).to_be_visible()
    close_error_toasts(page)
    ok("upload confirmation disappears after a few seconds; the error pop-up stays until closed")

    fees = row(page, "fees.pdf")
    expect(fees.get_by_test_id("status")).to_have_text("Ready", timeout=30_000)
    expect(fees.get_by_test_id("version-info")).to_contain_text("Version 1 · 2 pages")
    expect(row(page, "policy-v1.pdf").get_by_test_id("status")).to_have_text("Ready", timeout=30_000)
    expect(page.get_by_test_id("doc-count")).to_have_text("2 of 2 ready")
    # policy-v1.pdf's page 3 is just "Terms apply." Short pages must be indexed, not treated as scans.
    expect(row(page, "policy-v1.pdf")).not_to_contain_text("No text found")
    page.screenshot(path=f"{SHOTS}/5-documents.png"); ok("both PDFs indexed (status polled until Ready)")
    expect(toast(page, '"fees.pdf" is ready', "success")).to_have_count(1)
    expect(toast(page, '"policy-v1.pdf" is ready', "success")).to_have_count(1)
    ok('a "ready" pop-up announces each document once it is indexed')

    # Live upload status: slow the browser's upload (like DevTools throttling) so progress is visible.
    cdp = ctx.new_cdp_session(page)
    cdp.send("Network.enable")
    cdp.send("Network.emulateNetworkConditions",
             {"offline": False, "latency": 0, "downloadThroughput": -1, "uploadThroughput": 512 * 1024})
    page.get_by_test_id("file-input").set_input_files(
        {"name": "slow.pdf", "mimeType": "application/pdf", "buffer": b"%PDF-1.7\n" + os.urandom(2 * 1024 * 1024)})
    progress = toast(page, "Uploading 1 file…", "loading")
    expect(progress).to_contain_text("%")
    page.screenshot(path=f"{SHOTS}/15-toast-uploading.png")
    cdp.send("Network.emulateNetworkConditions",
             {"offline": False, "latency": 0, "downloadThroughput": -1, "uploadThroughput": -1})
    expect(toast(page, "1 file uploaded.", "success")).to_be_visible(timeout=20_000)
    expect(progress).to_have_count(0)  # the same pop-up turned into the result
    expect(toast(page, '"slow.pdf" couldn\'t be indexed', "error")).to_contain_text("could not be read", timeout=30_000)
    close_error_toasts(page)

    # A scanned PDF uploads fine but can't be indexed: the pop-up says why.
    page.get_by_test_id("file-input").set_input_files(os.path.join(HERE, "..", "sample-docs", "scanned-receipt.pdf"))
    failed = toast(page, '"scanned-receipt.pdf" couldn\'t be indexed', "error")
    expect(failed).to_contain_text("scanned", timeout=30_000)
    page.screenshot(path=f"{SHOTS}/16-toast-failed.png")
    close_error_toasts(page)
    for name in ["scanned-receipt.pdf", "slow.pdf"]:
        row(page, name).get_by_role("button", name="Delete").click()
        row(page, name).get_by_role("button", name="Delete").click()
        expect(row(page, name)).to_have_count(0)
    ok("upload shows a live 'Uploading…' pop-up that becomes the result; a scanned PDF reports it couldn't be indexed")

    href = fees.get_by_role("link", name="fees.pdf").get_attribute("href")
    pdf = page.request.get(BASE + href)
    assert pdf.status == 200 and pdf.headers["content-type"] == "application/pdf"
    assert pdf.body() == open(os.path.join(FIX, "fees.pdf"), "rb").read()
    ok("opening a document returns the original PDF, byte for byte")

    # Same file again → duplicate.
    page.get_by_test_id("file-input").set_input_files(os.path.join(FIX, "fees.pdf"))
    expect(toast(page, "1 file not uploaded", "error")).to_contain_text('fees.pdf: This file is identical to "fees.pdf"')
    close_error_toasts(page)
    ok("duplicate upload rejected")

    # New version of the policy.
    row(page, "policy-v1.pdf").get_by_test_id("version-input").set_input_files(os.path.join(FIX, "policy-v2.pdf"))
    expect(toast(page, "New version uploaded (policy-v2.pdf)", "success")).to_be_visible()
    expect(toast(page, 'Version 2 of "policy-v2.pdf" is ready', "success")).to_be_visible(timeout=30_000)
    # Once v2 is indexed, the document is shown under the new file's name.
    policy = row(page, "policy-v2.pdf")
    expect(policy.get_by_test_id("version-info")).to_contain_text("Version 2", timeout=30_000)
    expect(policy.get_by_test_id("status")).to_have_text("Ready")
    expect(row(page, "policy-v1.pdf")).to_have_count(0)
    policy.get_by_role("button", name="Versions").click()
    versions = policy.get_by_test_id("versions")
    expect(versions.locator("li").nth(0)).to_contain_text("v2")
    expect(versions.locator("li").nth(0).get_by_test_id("version-file-name")).to_have_text("policy-v2.pdf")
    expect(versions.locator("li").nth(0)).to_contain_text("used for answers")
    expect(versions.locator("li").nth(1).get_by_test_id("version-file-name")).to_have_text("policy-v1.pdf")
    expect(versions.locator("li").nth(1)).to_contain_text("Replaced")
    page.screenshot(path=f"{SHOTS}/6-versions.png")
    ok("new version replaces the old one; the document now shows the new file name; history lists both files")

    policy.get_by_test_id("version-input").set_input_files(os.path.join(FIX, "policy-v2.pdf"))
    expect(toast(page, "New version not uploaded", "error")).to_contain_text("identical to version 2")
    close_error_toasts(page)
    ok("identical new version rejected (red pop-up)")

    # Another user sees nothing and can't open the file.
    ctx2 = b.new_context(); p2 = ctx2.new_page()
    signup(p2, "intruder")
    expect(p2.get_by_test_id("empty-state")).to_be_visible()
    assert p2.request.get(BASE + href).status == 404
    ok("another user can't see or open the documents")

    # Delete with confirmation.
    fees.get_by_role("button", name="Delete").click()
    expect(fees.locator("text=Delete permanently?")).to_be_visible()
    fees.get_by_role("button", name="Delete").click()
    expect(fees).to_have_count(0)
    expect(page.get_by_test_id("toast").filter(has_text='"fees.pdf" and everything derived from it was deleted.')).to_be_visible()
    assert page.request.get(BASE + href).status == 404
    page.reload()
    expect(row(page, "fees.pdf")).to_have_count(0)
    expect(page.get_by_test_id("doc-count")).to_have_text("1 of 1 ready"); ok("delete removes the document and its file")

    # Large upload through the Next.js /api proxy (regression: bodies over 10 MB were truncated).
    big = b"%PDF-1.7\n" + os.urandom(15 * 1024 * 1024)
    r = page.request.post(f"{BASE}/api/documents", multipart={
        "files": {"name": "big.pdf", "mimeType": "application/pdf", "buffer": big}})
    assert r.status == 202, r.status
    assert r.json()["documents"][0]["latestVersion"]["sizeBytes"] == len(big)
    too_big = page.request.post(f"{BASE}/api/documents", multipart={
        "files": {"name": "huge.pdf", "mimeType": "application/pdf", "buffer": b"%PDF-1.7\n" + bytes(21 * 1024 * 1024)}})
    assert too_big.status == 413, too_big.status
    ok("15 MB upload passes the proxy intact; 21 MB gets a clear 413")

    # Many documents: the list scrolls inside its box (about 4 rows visible), the page stays short,
    # and a new upload scrolls the list back to the top, where new documents appear.
    samples = os.path.join(HERE, "..", "sample-docs")
    evald = os.path.join(HERE, "..", "eval", "docs")
    page.get_by_test_id("file-input").set_input_files([
        os.path.join(samples, "lease-agreement-v1.pdf"), os.path.join(samples, "acme-cloud-price-list.pdf"),
        os.path.join(samples, "clinic-patient-guide.pdf"), os.path.join(evald, "northwind-handbook.pdf"),
    ])
    expect(row(page, "northwind-handbook.pdf").get_by_test_id("status")).to_have_text("Ready", timeout=60_000)
    doc_list = page.get_by_test_id("document-list")
    rows_total = doc_list.locator('[data-testid="document-row"]').count()

    def layout(width, height):
        page.set_viewport_size({"width": width, "height": height})
        page.wait_for_timeout(300)
        return page.evaluate("""() => {
            const list = document.querySelector('[data-testid="document-list"]').getBoundingClientRect();
            const el = document.querySelector('[data-testid="document-list"]');
            const drop = document.querySelector('[data-testid="dropzone"]').getBoundingClientRect();
            const box = el.getBoundingClientRect();
            const visible = [...el.querySelectorAll('[data-testid="document-row"]')].filter(r => {
                const b = r.getBoundingClientRect(); return b.bottom > box.top + 4 && b.top < box.bottom - 4; }).length;
            return { pageScrolls: document.scrollingElement.scrollHeight > window.innerHeight + 1,
                     listScrolls: el.scrollHeight > el.clientHeight, listBottom: Math.round(list.bottom),
                     dropVisible: drop.top >= 0 && drop.bottom <= window.innerHeight,
                     innerHeight: window.innerHeight, visible };
        }""")

    big = layout(1200, 900)  # tall screen: these 6 documents fit, so nothing needs to scroll
    assert not big["pageScrolls"] and big["dropVisible"] and big["listBottom"] <= big["innerHeight"], big
    for (w, h) in [(390, 800), (1366, 768)]:  # smaller screens: the list scrolls, the page still doesn't
        st = layout(w, h)
        assert not st["pageScrolls"] and st["listScrolls"] and st["dropVisible"], (w, h, st)
        assert st["listBottom"] <= st["innerHeight"] and st["visible"] >= 2, (w, h, st)
    page.screenshot(path=f"{SHOTS}/14-documents-one-screen-laptop.png")
    visible = st["visible"]  # at 1366x768, which the scroll checks below use
    doc_list.evaluate("el => el.scrollTo(0, el.scrollHeight)")
    page.wait_for_timeout(300)
    assert doc_list.evaluate("el => el.scrollTop") > 0
    page.get_by_test_id("file-input").set_input_files(os.path.join(evald, "vendor-contract.pdf"))
    newest = row(page, "vendor-contract.pdf")
    expect(newest).to_be_visible()
    page.wait_for_timeout(800)
    assert doc_list.evaluate("el => el.scrollTop") < 5, "list should scroll back to the top after an upload"
    expect(newest).to_be_in_viewport()
    page.screenshot(path=f"{SHOTS}/11-documents-scroll.png")
    page.set_viewport_size({"width": 1200, "height": 900})
    ok(f"{rows_total + 1} documents on one screen: the page never scrolls, the list does (~{visible} rows visible on a 1366x768 laptop), on desktop, laptop and phone sizes; new uploads scroll it to the top")

    expected = re.compile(r"status of (400|401|404|409)")  # deliberate failures above
    unexpected = [e for e in errors if not expected.search(e)]
    assert not unexpected, unexpected
    ok("no unexpected console errors")
    b.close()
print("\nALL DOCUMENT E2E CHECKS PASSED")
