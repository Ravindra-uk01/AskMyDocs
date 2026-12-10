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
    expect(page.locator("text=notes.txt: Only PDF files are supported.")).to_be_visible()
    ok("non-PDF rejected in the browser, PDFs still uploaded")

    fees = row(page, "fees.pdf")
    expect(fees.get_by_test_id("status")).to_have_text("Ready", timeout=30_000)
    expect(fees.get_by_test_id("version-info")).to_contain_text("Version 1 · 2 pages")
    expect(row(page, "policy-v1.pdf").get_by_test_id("status")).to_have_text("Ready", timeout=30_000)
    expect(page.get_by_test_id("doc-count")).to_have_text("2 of 2 ready")
    # policy-v1.pdf's page 3 is just "Terms apply." Short pages must be indexed, not treated as scans.
    expect(row(page, "policy-v1.pdf")).not_to_contain_text("No text found")
    page.screenshot(path=f"{SHOTS}/5-documents.png"); ok("both PDFs indexed (status polled until Ready)")

    href = fees.get_by_role("link", name="fees.pdf").get_attribute("href")
    pdf = page.request.get(BASE + href)
    assert pdf.status == 200 and pdf.headers["content-type"] == "application/pdf"
    assert pdf.body() == open(os.path.join(FIX, "fees.pdf"), "rb").read()
    ok("opening a document returns the original PDF, byte for byte")

    # Same file again → duplicate.
    page.get_by_test_id("file-input").set_input_files(os.path.join(FIX, "fees.pdf"))
    expect(page.locator('text=fees.pdf: This file is identical to "fees.pdf"')).to_be_visible()
    ok("duplicate upload rejected")

    # New version of the policy.
    policy = row(page, "policy-v1.pdf")
    policy.get_by_test_id("version-input").set_input_files(os.path.join(FIX, "policy-v2.pdf"))
    expect(policy.get_by_test_id("version-info")).to_contain_text("Version 2", timeout=30_000)
    expect(policy.get_by_test_id("status")).to_have_text("Ready")
    policy.get_by_role("button", name="Versions").click()
    versions = policy.get_by_test_id("versions")
    expect(versions.locator("li").nth(0)).to_contain_text("v2")
    expect(versions.locator("li").nth(0)).to_contain_text("used for answers")
    expect(versions.locator("li").nth(1)).to_contain_text("Replaced")
    page.screenshot(path=f"{SHOTS}/6-versions.png"); ok("new version replaces the old one; history shows v1 as Replaced")

    policy.get_by_test_id("version-input").set_input_files(os.path.join(FIX, "policy-v2.pdf"))
    expect(policy.get_by_role("alert")).to_contain_text("identical to version 2"); ok("identical new version rejected")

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

    expected = re.compile(r"status of (400|401|404|409)")  # deliberate failures above
    unexpected = [e for e in errors if not expected.search(e)]
    assert not unexpected, unexpected
    ok("no unexpected console errors")
    b.close()
print("\nALL DOCUMENT E2E CHECKS PASSED")
