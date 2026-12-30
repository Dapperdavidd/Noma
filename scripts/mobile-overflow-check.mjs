// Checks each public page for horizontal overflow at phone width. A page that
// scrolls sideways on a phone is unusable in the market NOMA is built for.
import { chromium } from "@playwright/test";

const base = process.argv[2] || "http://localhost:5174";
const paths = process.argv.slice(3);
const browser = await chromium.launch();
let failures = 0;
for (const path of paths) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  // The search pages open only for members and guests.
  await page.addInitScript(() => localStorage.setItem("noma-guest", "1"));
  await page.goto(base + path, { waitUntil: "networkidle" }).catch(() => {});
  const report = await page.evaluate(() => {
    const limit = document.documentElement.clientWidth;
    const offenders = [];
    for (const element of document.querySelectorAll("*")) {
      const box = element.getBoundingClientRect();
      // Ignore anything inside a deliberately scrollable strip.
      let node = element, scrollable = false;
      while (node && node !== document.documentElement) {
        const style = getComputedStyle(node);
        if (style.overflowX === "auto" || style.overflowX === "scroll") { scrollable = true; break; }
        node = node.parentElement;
      }
      if (!scrollable && box.right > limit + 1) {
        offenders.push(`${element.tagName.toLowerCase()}.${element.className?.toString().slice(0, 40)} right=${Math.round(box.right)}`);
      }
    }
    return { scrollWidth: document.documentElement.scrollWidth, limit, offenders: offenders.slice(0, 4) };
  });
  const ok = report.scrollWidth <= report.limit + 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "  ok  " : " FAIL "} ${path}  scrollWidth=${report.scrollWidth}`);
  for (const offender of report.offenders) console.log(`         ${offender}`);
  await page.close();
}
await browser.close();
process.exit(failures ? 1 : 0);
