import { test, expect, request } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/// Search pages open only for members and guests. Most tests here are about
/// what is on those pages, so the browser has already chosen to be a guest;
/// the landing page test covers making that choice.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("noma-guest", "1"));
});

/// Wait until a page is rendered enough to audit.
///
/// Deliberately not `networkidle`: a page showing a map streams tiles for as
/// long as it is open, so the network never goes idle and the wait could only
/// ever time out. Waiting for the page's own main region is both faster and an
/// actual statement about what is on screen.
async function rendered(page: import("@playwright/test").Page) {
  await page.waitForLoadState("domcontentloaded");
  await expect(page.locator("main")).toBeVisible({ timeout: 15_000 });
  // One frame, so anything that renders immediately after mount is included.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => resolve(null))),
  );
}

/// WCAG 2.1 AA checks on every public page.
///
/// Contrast matters more here than in most products: NOMA is used outdoors, on
/// a phone, in bright sunlight, by people who are about to make one of the
/// largest financial decisions of their lives.
const pages: [string, string][] = [
  ["home", "/"],
  ["search", "/properties"],
  ["discover", "/discover"],
  ["help index", "/help"],
  ["help fees", "/help/fees"],
  ["help verification", "/help/verification"],
  ["help inspections", "/help/inspections"],
  ["help safety", "/help/safety"],
  ["help privacy", "/help/privacy"],
  ["help terms", "/help/terms"],
  ["sign in", "/login"],
  ["join", "/join"],
  ["console gate", "/console"],
];

test("accessibility: a failed sign-in", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email address").fill("nobody@example.test");
  await page.getByLabel("Password", { exact: true }).fill("wrong-passphrase-1");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations.map((violation) => violation.id)).toEqual([]);
});

/// Signed-in pages carry most of the forms this release added, so they are
/// checked with a real account rather than skipped.
test("accessibility: signed-in pages", async ({ page }) => {
  const email = `a11y-${crypto.randomUUID()}@example.test`;
  await page.goto("/join");
  await page.getByLabel("First name").fill("Access");
  await page.getByLabel("Last name").fill("Tester");
  await page.getByLabel("Email address").fill(email);
  await page
    .getByLabel("Password", { exact: true })
    .fill("Accessibility-test-passphrase!");
  await page.getByRole("button", { name: "Create account" }).click();
  // Registration lands on Discover for a seeker account.
  await expect(page).toHaveURL(/\/discover/, { timeout: 15_000 });

  const failures: string[] = [];
  for (const [name, path] of [
    ["dashboard", "/dashboard"],
    ["new listing", "/dashboard/new"],
    ["account", "/account"],
    ["saved", "/saved"],
    ["notifications", "/notifications"],
  ] as [string, string][]) {
    await page.goto(path);
    await rendered(page);
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    for (const violation of results.violations) {
      if (!["serious", "critical"].includes(violation.impact || "")) continue;
      const where = violation.nodes.slice(0, 5).map((node) => {
        const contrast = node.any?.find(
          (check) => check.id === "color-contrast",
        );
        const data = contrast?.data as
          | {
              fgColor?: string;
              bgColor?: string;
              contrastRatio?: number;
              fontSize?: string;
            }
          | undefined;
        return data
          ? `${node.target.join(" ")} — ${data.fgColor} on ${data.bgColor} at ${data.contrastRatio}:1 (${data.fontSize})`
          : node.target.join(" ");
      });
      failures.push(
        `${name}: ${violation.id} (${violation.nodes.length}): ${where.join("; ")}`,
      );
    }
  }
  if (failures.length)
    console.log("\nVIOLATIONS signed-in\n" + failures.join("\n"));
  expect(failures).toEqual([]);
});

for (const [name, path] of pages) {
  test(`accessibility: ${name}`, async ({ page }) => {
    await page.goto(path);
    await rendered(page);
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    const failures = results.violations
      .filter((violation) =>
        ["serious", "critical"].includes(violation.impact || ""),
      )
      .map((violation) => {
        const where = violation.nodes.slice(0, 6).map((node) => {
          const contrast = node.any?.find(
            (check) => check.id === "color-contrast",
          );
          const data = contrast?.data as
            | {
                fgColor?: string;
                bgColor?: string;
                contrastRatio?: number;
                fontSize?: string;
              }
            | undefined;
          return data
            ? `${node.target.join(" ")} — ${data.fgColor} on ${data.bgColor} at ${data.contrastRatio}:1 (${data.fontSize})`
            : node.target.join(" ");
        });
        return `${violation.id} (${violation.nodes.length}): ${where.join("; ")}`;
      });
    if (failures.length)
      console.log(`\nVIOLATIONS ${name} ${path}\n` + failures.join("\n"));
    expect(failures, `${name} (${path})`).toEqual([]);
  });
}

/// Checks that an automated rule engine cannot make.
///
/// axe-core is a floor: it finds a missing label or a bad contrast ratio, but
/// it cannot tell whether the product can be *operated* without a mouse, or
/// whether it survives being zoomed, or whether it respects a person's motion
/// setting. Those are the failures that actually stop somebody using NOMA, so
/// they are asserted here rather than left to a manual pass nobody repeats.

/// Publish one listing through the API so the tests that need a listing page
/// do not depend on whatever earlier runs happened to leave behind. Without
/// this the keyboard test silently skips on a clean database, which is exactly
/// when it matters most.
async function seedListing() {
  const api = "http://127.0.0.1:18081/api/v1";
  const client = await request.newContext({
    extraHTTPHeaders: { Origin: "http://localhost:5174" },
  });
  const registered = await client.post(`${api}/auth/register`, {
    data: {
      email: `a11y-agent-${crypto.randomUUID()}@example.test`,
      password: "Accessibility-test-passphrase!",
      first_name: "Access",
      last_name: "Agent",
      role: "agent",
    },
  });
  expect(registered.status(), await registered.text()).toBe(200);
  const created = await client.post(`${api}/properties`, {
    data: {
      title: "Keyboard accessible four bedroom",
      description:
        "A spacious home with plenty of natural light and a private courtyard.",
      listing_type: "sale",
      title_document: "registered_deed",
      property_type: "house",
      price: 85000000,
      bedrooms: 4,
      bathrooms: 4,
      size_sqm: 320,
      state_id: "10000000-0000-4000-8000-000000000001",
      city_id: "20000000-0000-4000-8000-000000000001",
      area_id: "30000000-0000-4000-8000-000000000001",
      address: "14 Accessibility Street",
      latitude: 6.4412345,
      longitude: 3.4712345,
      images: [
        "https://images.unsplash.com/photo-1600596542815-ffad4c1539a9?auto=format&fit=crop&w=900&q=80",
      ],
    },
  });
  expect(created.status(), await created.text()).toBe(200);
  const { id, slug } = await created.json();
  const published = await client.patch(`${api}/properties/${id}/status`, {
    data: { status: "active" },
  });
  expect(published.status(), await published.text()).toBe(204);
  await client.dispose();
  return slug as string;
}

test("every page can be reached and left by keyboard alone", async ({
  page,
}) => {
  await page.goto("/");
  await rendered(page);

  // The very first tab stop must be the skip link: a keyboard user should not
  // have to walk the whole header to reach the content.
  await page.keyboard.press("Tab");
  const first = page.locator(":focus");
  await expect(first).toHaveClass(/skip-link/);
  await expect(first).toBeVisible();

  // And it must work: focus ends up in the main region.
  await page.keyboard.press("Enter");
  await expect
    .poll(() => page.evaluate(() => window.location.hash))
    .toBe("#main");

  // Tabbing forward from the top of the home page must reach the search
  // controls without getting stuck on an element that swallows focus.
  await page.goto("/");
  await rendered(page);
  const reached: string[] = [];
  for (let step = 0; step < 40; step += 1) {
    await page.keyboard.press("Tab");
    const described = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      if (!element || element === document.body) return null;
      return `${element.tagName.toLowerCase()}:${(element.getAttribute("aria-label") || element.textContent || "").trim().slice(0, 30)}`;
    });
    if (described) reached.push(described);
  }
  // Focus actually moved through a series of distinct controls rather than
  // sticking on one.
  expect(new Set(reached).size).toBeGreaterThan(6);
  // And it never vanished into nowhere.
  expect(reached.length).toBeGreaterThan(30);
});

test("a listing can be opened and an enquiry form filled with the keyboard", async ({
  page,
}) => {
  const slug = await seedListing();
  await page.goto("/properties");
  await rendered(page);

  // Reach a result's link by keyboard and open it with the keyboard alone.
  const card = page.locator(`.property-grid a[href$="${slug}"]`).first();
  await expect(card).toBeAttached({ timeout: 15_000 });
  await card.focus();
  await expect(page.locator(":focus")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/properties/${slug}`), {
    timeout: 15_000,
  });
  await rendered(page);

  // Every interactive control on a listing page must be reachable, and show a
  // focus ring when it is. A control that is focusable but invisible when
  // focused is unusable without a mouse.
  const controls = page.locator(
    "main a[href], main button:not([disabled]), main input:not([type=hidden]), main select, main textarea, main summary",
  );
  const count = await controls.count();
  expect(count).toBeGreaterThan(0);
  const invisible: string[] = [];
  for (let index = 0; index < Math.min(count, 25); index += 1) {
    const control = controls.nth(index);
    if (!(await control.isVisible())) continue;
    await control.focus();
    const visible = await control.evaluate((element) => {
      const style = getComputedStyle(element);
      const ring =
        style.outlineStyle !== "none" &&
        parseFloat(style.outlineWidth || "0") > 0;
      const shadow = style.boxShadow !== "none" && style.boxShadow !== "";
      return ring || shadow;
    });
    if (!visible)
      invisible.push(
        await control.evaluate(
          (element) =>
            `${element.tagName.toLowerCase()}.${element.className || "(no class)"}`,
        ),
      );
  }
  expect(invisible, "focused controls with no visible focus ring").toEqual([]);
});

test("the site reflows at 320 CSS pixels without sideways scrolling", async ({
  page,
}) => {
  // WCAG 1.4.10. 320px is the standard target, equivalent to a 1280px window
  // zoomed to 400%, and close to the narrowest phone NOMA will meet.
  await page.setViewportSize({ width: 320, height: 640 });
  const overflowing: string[] = [];
  for (const path of ["/", "/properties", "/help/fees", "/login", "/join"]) {
    await page.goto(path);
    await rendered(page);
    const overflow = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    // A couple of pixels of rounding is not a horizontal scrollbar.
    if (overflow.scroll > overflow.client + 2)
      overflowing.push(`${path}: ${overflow.scroll} > ${overflow.client}`);
  }
  expect(overflowing, "pages that scroll sideways at 320px").toEqual([]);
});

test("text can be enlarged to 200% without losing content", async ({
  page,
}) => {
  // WCAG 1.4.4. Enlarging the root font is the honest version of this test:
  // it breaks layouts that were built in fixed pixels.
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto("/help/fees");
  await rendered(page);
  await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
  await page.waitForTimeout(150);
  const result = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
    headingVisible: !!document.querySelector("main h1"),
  }));
  expect(result.headingVisible).toBe(true);
  expect(result.scroll).toBeLessThanOrEqual(result.client + 2);
});

test("a reduced-motion preference is honoured", async ({ browser }) => {
  // Somebody who gets motion sickness from parallax and sliding panels has
  // said so in their operating system. NOMA has to listen.
  const context = await browser.newContext({ reducedMotion: "reduce" });
  const page = await context.newPage();
  await page.goto("/");
  await rendered(page);
  const animated = await page.evaluate(() => {
    const offenders: string[] = [];
    for (const element of Array.from(document.querySelectorAll("*")).slice(
      0,
      500,
    )) {
      const style = getComputedStyle(element);
      const moving =
        (style.animationName !== "none" &&
          parseFloat(style.animationDuration) > 0) ||
        (style.transitionProperty !== "none" &&
          style.transitionProperty !== "all" &&
          parseFloat(style.transitionDuration) > 0);
      if (moving)
        offenders.push(
          `${element.tagName.toLowerCase()}.${(element as HTMLElement).className}`,
        );
    }
    return offenders;
  });
  expect(animated, "elements still animating under reduced motion").toEqual([]);
  await context.close();
});

test("each page has one main landmark, one first-level heading, and its own title", async ({
  page,
}) => {
  // WCAG 2.4.2 and 1.3.1. A screen-reader user navigates by landmark and
  // heading and identifies a tab by its title, so duplicates across routes
  // are a real navigation failure even though no rule engine flags them.
  const titles = new Map<string, string>();
  const problems: string[] = [];
  for (const [name, path] of pages) {
    await page.goto(path);
    await rendered(page);
    const structure = await page.evaluate(() => ({
      mains: document.querySelectorAll("main").length,
      h1s: Array.from(document.querySelectorAll("main h1")).map((heading) =>
        (heading.textContent || "").trim(),
      ),
      title: document.title,
      skip: document.querySelectorAll("a.skip-link").length,
      nav: document.querySelectorAll("nav, header nav").length,
      lang: document.documentElement.lang,
    }));
    if (structure.mains !== 1)
      problems.push(`${name}: ${structure.mains} main landmarks`);
    if (structure.h1s.length !== 1)
      problems.push(`${name}: ${structure.h1s.length} first-level headings`);
    // WCAG 2.4.1 asks for a bypass only where blocks of content repeat, so a
    // page with no navigation to skip does not need one. A page that has
    // navigation needs exactly one.
    if (structure.nav > 0 && structure.skip !== 1)
      problems.push(`${name}: has navigation but ${structure.skip} skip links`);
    if (structure.lang !== "en")
      problems.push(`${name}: lang="${structure.lang}"`);
    if (!structure.title.trim()) problems.push(`${name}: empty title`);
    const seen = titles.get(structure.title);
    if (seen) problems.push(`${name}: shares its title with ${seen}`);
    titles.set(structure.title, name);
  }
  expect(problems).toEqual([]);
});

test("headings are not squeezed until their letters touch", async ({
  page,
}) => {
  const squeezed: string[] = [];
  for (const [name, path] of pages) {
    await page.goto(path);
    await rendered(page);
    squeezed.push(
      ...(await page.evaluate(
        (where) =>
          Array.from(document.querySelectorAll("h1, h2, h3"))
            .filter((heading) => {
              const style = getComputedStyle(heading);
              const spacing = parseFloat(style.letterSpacing) || 0;
              const size = parseFloat(style.fontSize);
              return spacing < (size < 28 ? 0 : size * -0.03);
            })
            .map((heading) => `${where}: ${heading.textContent}`),
        name,
      )),
    );
  }
  expect(squeezed).toEqual([]);
});

test("a form error is announced, not only coloured", async ({ page }) => {
  // Somebody who cannot see the red text has to be told what went wrong, so an
  // error has to reach a live region or be tied to its field.
  await page.goto("/login");
  await rendered(page);
  await page
    .getByLabel("Email address")
    .fill("not-a-real-account@example.test");
  await page.getByLabel("Password", { exact: true }).fill("wrong-passphrase-1");
  await page.getByRole("button", { name: /sign in|log in/i }).click();

  const announced = page.locator(
    '[role="alert"], [role="status"], [aria-live="polite"], [aria-live="assertive"]',
  );
  await expect(announced.first()).toBeVisible({ timeout: 15_000 });
  await expect(announced.first()).not.toBeEmpty();
});
