import type { Page } from "playwright";

const INTERACTIVE_SELECTOR =
  'a[href], button, [role="button"], input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])';

const MAX_ELEMENTS = 80;
const MAX_LABEL = 120;

export interface PageSnapshot {
  url: string;
  title: string;
  /** Plain text excerpt so grid/virtualized UIs still expose “Apply” wording. */
  bodyExcerpt: string;
  /** Apply-like controls found anywhere in the DOM (hints only — actions still use element indices). */
  applyHints: string;
  lines: string[];
}

export async function capturePageSnapshot(page: Page): Promise<PageSnapshot> {
  const url = page.url();
  const title = await page.title();

  const { bodyExcerpt, applyHints } = await page
    .evaluate(() => {
      const raw = document.body?.innerText || "";
      const bodyExcerpt = raw.replace(/\s+/g, " ").trim().slice(0, 3200);

      const hints: string[] = [];
      const nodes = document.querySelectorAll(
        "a, button, [role='button'], [role='link'], [role='gridcell']"
      );
      nodes.forEach((el) => {
        const text = (el.textContent || "").replace(/\s+/g, " ").trim();
        if (
          text.length > 0 &&
          text.length < 160 &&
          /apply|easy apply|quick apply|submit application|apply now/i.test(text)
        ) {
          hints.push(`${el.tagName.toLowerCase()}: "${text.slice(0, 120)}"`);
        }
      });

      const uniq = [...new Set(hints)];
      const applyHints = uniq.slice(0, 30).join("\n");

      return { bodyExcerpt, applyHints };
    })
    .catch(() => ({ bodyExcerpt: "", applyHints: "" }));

  const loc = page.locator(INTERACTIVE_SELECTOR);
  const count = await loc.count();
  const n = Math.min(count, MAX_ELEMENTS);
  const lines: string[] = [];

  for (let i = 0; i < n; i += 1) {
    const el = loc.nth(i);
    const visible = await el.isVisible().catch(() => false);
    if (!visible) continue;

    const meta = await el
      .evaluate((node) => {
        const tag = node.tagName.toLowerCase();
        const input = node as HTMLInputElement;
        const type = input.type || "";
        const name = node.getAttribute("name") || "";
        const id = node.getAttribute("id") || "";
        const ph = node.getAttribute("placeholder") || "";
        const aria = node.getAttribute("aria-label") || "";
        const text = (node.textContent || "").replace(/\s+/g, " ").trim();
        return { tag, type, name, id, ph, aria, text };
      })
      .catch(() => null);

    if (!meta) continue;

    const parts = [
      `${i}: <${meta.tag}${meta.type ? ` type="${meta.type}"` : ""}>`,
      meta.name && `name=${meta.name}`,
      meta.id && `id=${meta.id}`,
      meta.ph && `placeholder="${meta.ph}"`,
      meta.aria && `aria="${meta.aria}"`,
      meta.text && `"${meta.text.slice(0, MAX_LABEL)}"`
    ].filter(Boolean);

    lines.push(parts.join(" "));
  }

  return { url, title, bodyExcerpt, applyHints, lines };
}

export function formatSnapshot(snapshot: PageSnapshot): string {
  const parts = [
    `URL: ${snapshot.url}`,
    `Title: ${snapshot.title}`,
    "",
    "Page text (excerpt — use to find what to do; actions MUST use indices from Elements):",
    snapshot.bodyExcerpt || "(empty)",
    ""
  ];

  if (snapshot.applyHints.trim()) {
    parts.push(
      "Apply-like controls seen on page (hints — match text to an index in Elements, or scroll and refresh):",
      snapshot.applyHints,
      ""
    );
  }

  parts.push("Elements (index = first number before colon; only these indices are valid for click/fill/select):");
  parts.push(...snapshot.lines);
  if (snapshot.lines.length === 0) {
    parts.push("(no visible controls in the first 50 matches — try scroll_down)");
  }

  return parts.join("\n");
}
