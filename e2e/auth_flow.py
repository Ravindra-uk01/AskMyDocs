"""
End-to-end check of the auth flow through a real browser.

  pip install playwright && playwright install chromium
  # start the API (:4000) and the web app (:3000), then:
  python e2e/auth_flow.py

Env: BASE_URL (default http://localhost:3000), SHOTS_DIR (screenshots, default e2e/screenshots),
CHROME_PATH (optional, use an installed Chrome instead of Playwright's Chromium).
Note: run it at most twice per hour against one API process (the signup rate limit is 20/hour),
or start the API with RATE_LIMIT_ENABLED=false.
"""
import os, re, uuid
from playwright.sync_api import sync_playwright, expect

BASE = os.environ.get("BASE_URL", "http://localhost:3000")
SHOTS = os.environ.get("SHOTS_DIR", os.path.join(os.path.dirname(__file__), "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
email = f"ravi-{uuid.uuid4().hex[:6]}@test.local"
pw = "correct-horse-battery"
ok = lambda m: print("✓", m)

with sync_playwright() as p:
    chrome = os.environ.get("CHROME_PATH")
    b = p.chromium.launch(executable_path=chrome) if chrome else p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1200, "height": 800})
    page = ctx.new_page()
    errors = []
    page.on("console", lambda m: m.type == "error" and errors.append(m.text))

    page.goto(BASE)
    expect(page.get_by_test_id("system-status")).to_contain_text(re.compile(r"database ok · pgvector \d"))
    page.screenshot(path=f"{SHOTS}/1-landing.png"); ok("landing page shows API + DB + pgvector status")

    page.goto(f"{BASE}/dashboard")
    expect(page).to_have_url(f"{BASE}/login?next=%2Fdashboard"); ok("logged-out /dashboard redirects to /login")

    page.goto(f"{BASE}/signup")
    page.fill("#name", "Ravindra Singh"); page.fill("#email", email)
    page.fill("#password", pw); page.fill("#confirmPassword", "different-pass")
    page.click("button[type=submit]")
    expect(page.locator("#confirmPassword-error")).to_have_text("Passwords don't match"); ok("mismatched passwords caught")

    page.fill("#password", "short"); page.fill("#confirmPassword", "short")
    page.click("button[type=submit]")
    expect(page.locator("#password-error")).to_contain_text("at least 8"); 
    page.screenshot(path=f"{SHOTS}/2-signup-validation.png"); ok("server-side validation error shown on the field")

    page.fill("#password", pw); page.fill("#confirmPassword", pw)
    page.click("button[type=submit]")
    expect(page).to_have_url(f"{BASE}/dashboard")
    expect(page.get_by_role("heading", name="Hi Ravindra")).to_be_visible()
    expect(page.get_by_test_id("current-user")).to_contain_text(email)
    page.screenshot(path=f"{SHOTS}/3-dashboard.png"); ok("signup logs in and shows the dashboard")

    cookies = {c["name"]: c for c in ctx.cookies()}
    c = cookies["amd_session"]
    assert c["httpOnly"] and c["sameSite"] == "Lax", c
    assert page.evaluate("document.cookie").find("amd_session") == -1
    ok("session cookie is httpOnly + SameSite=Lax and invisible to JavaScript")

    page.reload(); expect(page.get_by_role("heading", name="Hi Ravindra")).to_be_visible(); ok("session survives reload")
    page.goto(f"{BASE}/login"); expect(page).to_have_url(f"{BASE}/dashboard"); ok("logged-in user visiting /login goes to dashboard")

    page.get_by_role("button", name="Log out").click()
    expect(page).to_have_url(f"{BASE}/login")
    page.goto(f"{BASE}/dashboard"); expect(page).to_have_url(f"{BASE}/login?next=%2Fdashboard"); ok("logout clears the session")

    page.fill("#email", email); page.fill("#password", "wrong-password-1")
    page.click("button[type=submit]")
    expect(page.locator("form [role=alert]")).to_have_text("Invalid email or password")
    page.screenshot(path=f"{SHOTS}/4-login-error.png"); ok("wrong password shows a generic error")

    page.fill("#password", pw); page.click("button[type=submit]")
    expect(page).to_have_url(f"{BASE}/dashboard"); ok("login works and returns to ?next=/dashboard")
    # Regression: log out and back in WITHOUT a page reload (client-side navigation, like a real user).
    # The hidden dashboard used to keep the "logging out" spinner and the previous user.
    page.get_by_role("button", name="Log out").click()
    expect(page).to_have_url(re.compile(r"/login"))
    page.fill("#email", email); page.fill("#password", pw); page.click("button[type=submit]")
    expect(page).to_have_url(f"{BASE}/dashboard")
    logout_btn = page.get_by_role("button", name="Log out")
    expect(page.get_by_test_id("current-user")).to_contain_text(email)
    expect(logout_btn).to_be_enabled(); expect(logout_btn.locator("span.animate-spin")).to_have_count(0)
    page.wait_for_timeout(1500)
    expect(logout_btn).to_be_enabled(); expect(logout_btn.locator("span.animate-spin")).to_have_count(0)
    ok("logout + login again without reload: Log out button idle (no stuck spinner), right user shown")

    # Duplicate signup from a fresh browser
    ctx2 = b.new_context(); p2 = ctx2.new_page()
    p2.goto(f"{BASE}/signup")
    p2.fill("#name", "Someone"); p2.fill("#email", email.upper()); p2.fill("#password", pw); p2.fill("#confirmPassword", pw)
    p2.click("button[type=submit]")
    expect(p2.locator("form [role=alert]")).to_contain_text("already exists"); ok("duplicate email (different case) rejected")

    # Garbage/expired cookie: must land on /login without a redirect loop, cookie cleared
    ctx3 = b.new_context(); ctx3.add_cookies([{"name": "amd_session", "value": "garbage.token.here", "url": BASE}])
    p3 = ctx3.new_page(); p3.goto(f"{BASE}/dashboard")
    expect(p3).to_have_url(f"{BASE}/login")
    assert "amd_session" not in {c["name"] for c in ctx3.cookies()}
    p3.reload(); expect(p3).to_have_url(f"{BASE}/login"); ok("invalid session cookie is cleared, no redirect loop")

    # Open redirect protection
    ctx4 = b.new_context(); p4 = ctx4.new_page()
    p4.goto(f"{BASE}/login?next=//evil.example.com")
    p4.fill("#email", email); p4.fill("#password", pw); p4.click("button[type=submit]")
    expect(p4).to_have_url(f"{BASE}/dashboard"); ok("?next=//evil.example.com is ignored (no open redirect)")

    # 400 (validation test) and 401 (wrong-password test) are expected responses.
    real_errors = [e for e in errors if "status of 400" not in e and "status of 401" not in e]
    assert not real_errors, real_errors
    ok("no unexpected console errors")
    b.close()
print("\nALL E2E CHECKS PASSED")
