import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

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
