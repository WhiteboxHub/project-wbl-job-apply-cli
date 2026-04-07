import type { Locator, Page, Frame } from "playwright";

export interface JobCardSnapshot {
  locator: Locator;
  title: string;
  description: string;
  applyButton: Locator;
  url?: string;
}

export interface FieldSnapshot {
  locator: Locator;
  tagName: string;
  type: string;
  name: string;
  label: string;
  normalizedLabel: string;
  options: string[];
}

const JOB_CARD_SELECTORS = [
  '[data-job-card]',
  ".ag-row",
  ".job-card",
  ".job_listing",
  ".job-listing",
  ".list-group-item",
  ".panel",
  ".card",
  "article"
];

const APPLY_BUTTON_SELECTORS = [
  'button:has-text("Apply")',
  'button:has-text("Quick Apply")',
  'button:has-text("Easy Apply")',
  'button:has-text("Apply Now")',
  'button:has-text("Submit Application")',
  'a:has-text("Apply")',
  'a:has-text("Apply Now")',
  'a:has-text("Easy Apply")',
  '[role="button"]:has-text("Apply")',
  '[role="button"]:has-text("Apply Now")',
  '[role="button"]:has-text("Easy Apply")',
  '[data-automation-id*="apply" i]',
  '[data-automation-id*="Apply"]',
  '[data-automation-id*="manual" i]',
  '.ag-cell a[href*="apply"]',
  '.ag-cell a:has-text("Apply")',
  'a.ag-link'
];

const FORM_ROOT_SELECTORS = [
  '[role="dialog"]',
  ".modal.show",
  ".modal-dialog",
  "form",
  ".application-form",
  ".job-application",
  ".ashby-job-body",
  "#job-application-form"
];

const FIELD_SELECTORS = [
  "textarea",
  "select",
  "input[type='text']",
  "input[type='email']",
  "input[type='tel']",
  "input[type='number']",
  "input[type='url']",
  "input:not([type])",
  "input[type='file']",
  "input[type='radio']",
  "input[type='checkbox']"
].join(", ");

export class Scraper {
  public constructor(private readonly page: Page) { }

  public async getJobCards(): Promise<JobCardSnapshot[]> {
    for (const selector of JOB_CARD_SELECTORS) {
      // Wait for the selector to be at least present on the page (with a short timeout)
      const isPresent = await this.page.waitForSelector(selector, { timeout: 5000 }).catch(() => null);
      if (!isPresent) {
        continue;
      }

      const cards = this.page.locator(selector);
      const count = await cards.count();
      if (count === 0) {
        continue;
      }

      const snapshots: JobCardSnapshot[] = [];
      for (let index = 0; index < count; index += 1) {
        const locator = cards.nth(index);

        // Ensure the card is actually visible and has content before processing
        if (!(await locator.isVisible().catch(() => false))) {
          continue;
        }

        const applyButton = await this.findApplyButton(locator);
        if (!applyButton) {
          continue;
        }

        const url = await this.getJobUrl(applyButton);
        if (!url) continue;

        snapshots.push({
          locator,
          title: await this.getJobTitle(locator),
          description: await this.getJobDescription(locator),
          applyButton,
          url
        });
      }

      if (snapshots.length > 0) {
        return snapshots;
      }
    }

    return [];
  }

  public async getActiveFormRoot(): Promise<Locator> {
    const frames = await this.getSortedFrames();

    for (const frame of frames) {
      for (const selector of FORM_ROOT_SELECTORS) {
        try {
          const roots = frame.locator(selector);
          const count = await roots.count().catch(() => 0);
          for (let index = 0; index < count; index += 1) {
            const root = roots.nth(index);
            if (await root.isVisible().catch(() => false)) {
              // Ensure it's not a newsletter/signup container
              const text = (await root.textContent().catch(() => ""))?.toLowerCase() || "";
              const noise = ["newsletter", "updates", "job alert", "sign up for", "stay in touch", "marketing"];
              if (noise.some(p => text.includes(p)) && !text.includes("application") && !text.includes("apply")) {
                continue;
              }
              return root;
            }
          }
        } catch {
          continue;
        }
      }
    }

    return this.page.locator("body");
  }

  public async getFormFields(root?: Locator): Promise<FieldSnapshot[]> {
    const snapshots: FieldSnapshot[] = [];
    const visitedParents = new Set<string>();

    const frames = await this.getSortedFrames();

    for (const frame of frames) {
      try {
        const frameScope = frame.locator("body");
        const fields = frameScope.locator(FIELD_SELECTORS);
        const count = await fields.count();

        for (let index = 0; index < count; index += 1) {
          const locator = fields.nth(index);
          if (!(await locator.isVisible().catch(() => false))) {
            continue;
          }

          // RECURSIVE NOISE FILTER: Check up to 5 levels of parents for marketing/newsletter text
          const isNoise = await locator.evaluate((el: HTMLElement) => {
            let current: HTMLElement | null = el.parentElement;
            const noise = ["newsletter", "job alert", "sign up for", "email updates", "marketing", "subscribe to", "stay in touch"];
            for (let i = 0; i < 5 && current; i++) {
              const text = current.textContent?.toLowerCase() || "";
              if (noise.some(p => text.includes(p)) && !text.includes("application") && !text.includes("apply")) return true;
              current = current.parentElement;
            }
            return false;
          }).catch(() => false);

          if (isNoise) continue;

          const tagName = await locator.evaluate((element: HTMLElement) => element.tagName.toLowerCase());
          const type = (await locator.getAttribute("type"))?.toLowerCase() ?? "";

          // 1. Grouping: Detect "Yes/No" button groups
          if (tagName === "button" || type === "button") {
            const btnText = (await locator.textContent().catch(() => ""))?.toLowerCase().trim() || "";

            // Skip obvious navigation
            const navTexts = ["submit", "next", "continue", "apply", "cancel", "back", "save", "finish", "complete", "search"];
            if (navTexts.some(t => btnText.includes(t)) && !btnText.includes("yes") && !btnText.includes("no")) {
              continue;
            }

            if (btnText === "yes" || btnText === "no") {
              const parent = locator.locator("xpath=..").first();
              const parentId = await parent.evaluate(el => {
                if (!el.id) el.id = "gen-" + Math.random().toString(36).substr(2, 9);
                return el.id;
              }).catch(() => null);

              if (parentId && visitedParents.has(parentId)) continue;
              if (parentId) visitedParents.add(parentId);

              const label = await this.extractAccurateLabel(locator);
              snapshots.push({
                locator: parent,
                tagName: "button-group",
                type: "binary",
                name: parentId || "binary-group",
                label,
                normalizedLabel: normalizeText(label),
                options: ["Yes", "No"]
              });
              continue;
            }
          }

          // 2. Standard field handling
          const name =
            (await locator.getAttribute("name")) ??
            (await locator.getAttribute("id")) ??
            (await locator.getAttribute("data-field-name")) ??
            "";
          const label = await this.extractAccurateLabel(locator);
          const options = tagName === "select" ? await this.getSelectOptions(locator) : [];

          snapshots.push({
            locator,
            tagName,
            type,
            name,
            label,
            normalizedLabel: normalizeText(label || name),
            options
          });
        }

        // If we found significant fields in this frame, we might have found the form
        if (snapshots.length > 2) break;
      } catch (err) {
        // Continue to next frame on error
      }
    }

    return snapshots;
  }

  public async getJobTitle(jobCard: Locator): Promise<string> {
    const titleSelectors = [
      "[data-job-title]",
      ".ag-cell[col-id='title']",
      ".ag-cell-value",
      ".job-card",
      ".job-listing",
      "[role='listitem']",
      ".ag-row",
      "[role='row']",
      "tr"
    ];

    for (const selector of titleSelectors) {
      const locator = jobCard.locator(selector).first();
      if (await locator.count()) {
        const text = (await locator.textContent())?.trim();
        if (text && text.length > 3) { // Avoid tiny icon strings
          return text;
        }
      }
    }

    const fallback = (await jobCard.textContent())?.trim() ?? "Untitled Job";
    return fallback.split("\n")[0]?.trim() || "Untitled Job";
  }

  public async getJobUrl(applyButton: Locator): Promise<string | undefined> {
    const tagName = await applyButton.evaluate((el) => el.tagName.toLowerCase()).catch(() => "");
    if (tagName === "a") {
      const href = await applyButton.getAttribute("href").catch(() => null);
      if (href && !href.startsWith("javascript:")) {
        const lowerHref = href.toLowerCase();
        // Ignore obviously non-job URLs
        const noise = ["/reviews", "/cmp/", "/about", "/life-at", "/career-advice", "not-a-job"];
        if (noise.some(n => lowerHref.includes(n)) && !lowerHref.includes("apply")) {
          return undefined;
        }
        return href;
      }
    }
    return undefined;
  }

  public async getJobDescription(jobCard: Locator): Promise<string> {
    const descriptionSelectors = [
      ".job-description",
      ".card-text",
      ".description",
      ".job-summary",
      "[data-job-description]"
    ];

    for (const selector of descriptionSelectors) {
      // Try specific AG Grid title column first if it's an ag-row
      let titleElement = jobCard.locator('[col-id="title"] a, [col-id="jobTitle"] a').first();
      if (await titleElement.count() === 0) {
        titleElement = jobCard.locator('a[href*="job"], a[href*="career"], .title a, h2 a, h3 a').first();
      }

      // If still no link, look for ANY link in the card
      if (await titleElement.count() === 0) {
        titleElement = jobCard.locator("a").first();
      }

      const url = await titleElement.getAttribute("href").catch(() => null);
      const title = (await titleElement.textContent())?.trim() || "Unknown Position";
      const locator = jobCard.locator(selector).first();
      if (await locator.count()) {
        const text = (await locator.textContent())?.trim();
        if (text) {
          return text;
        }
      }
    }

    return ((await jobCard.textContent()) ?? "").replace(/\s+/g, " ").trim();
  }

  public async extractAccurateLabel(field: Locator): Promise<string> {
    const direct = await this.extractDirectLabel(field);
    if (direct) {
      return direct;
    }

    const surrounding = await field.evaluate((element) => {
      const input = element as HTMLElement;
      const container =
        input.closest(".form-group, .form-field, .field, .question, .input-group, .modal-body") ??
        input.parentElement;
      if (!container) {
        return null;
      }

      const labelCandidates = Array.from(
        container.querySelectorAll("label, legend, .form-label, .control-label, .field-label, .question-label")
      )
        .map((node) => node.textContent?.trim() || "")
        .filter(Boolean);

      if (labelCandidates.length > 0) {
        return labelCandidates[0];
      }

      const textNodes = Array.from(container.childNodes)
        .map((node) => node.textContent?.trim() || "")
        .filter(Boolean);

      return textNodes[0] || null;
    });

    if (surrounding) {
      return cleanLabel(surrounding);
    }

    const aria = await field.getAttribute("aria-label");
    if (aria?.trim()) {
      return cleanLabel(aria);
    }

    const placeholder = await field.getAttribute("placeholder");
    if (placeholder?.trim()) {
      return cleanLabel(placeholder);
    }

    const name =
      (await field.getAttribute("name")) ??
      (await field.getAttribute("id")) ??
      (await field.getAttribute("data-field-name")) ??
      "Unknown field";
    return cleanLabel(name);
  }

  public async findApplyButton(scope: Locator): Promise<Locator | null> {
    const frames = await this.getSortedFrames();

    for (const frame of frames) {
      const frameScope = frame.locator("body");
      const button = await this.findApplyButtonInScope(frameScope);
      if (button) return button;
    }
    return null;
  }

  private async getSortedFrames(): Promise<Frame[]> {
    const frames = this.page.frames();
    const scored = await Promise.all(frames.map(async (f) => {
      let score = 0;
      const url = f.url().toLowerCase();
      const title = (await f.title().catch(() => "")).toLowerCase();

      // High priority for known ATS domains
      if (url.includes("ashby") || url.includes("greenhouse") || url.includes("lever") || url.includes("workday") || url.includes("apply")) score += 20;
      if (title.includes("apply") || title.includes("application")) score += 10;

      // Main frame is usually a wrapper, give it lower priority than targeted iframes
      if (f === this.page.mainFrame()) score -= 5;

      return { frame: f, score };
    }));

    return scored.sort((a, b) => b.score - a.score).map(s => s.frame);
  }

  private async findApplyButtonInScope(scope: Locator): Promise<Locator | null> {
    const applyPatterns = [
      "apply",
      "apply now",
      "quick apply",
      "easy apply",
      "submit application",
      "apply manually",
      "fill manually",
      "enter manually",
      "start application"
    ];

    // Priority 1: Clear specific text/role matches from selectors
    for (const selector of APPLY_BUTTON_SELECTORS) {
      const locator = scope.locator(selector).first();
      try {
        if (await locator.count() > 0 && await locator.isVisible()) {
          return locator;
        }
      } catch {
        continue;
      }
    }

    // Priority 2: Generic text-based fallback across all clickable elements
    const candidates = scope.locator(
      "button, a, [role='button'], input[type='submit'], input[type='button']"
    );
    const count = await candidates.count().catch(() => 0);
    const negativePatterns = ["alert", "notify", "subscribe", "newsletter", "sign up", "get job updates"];

    for (let index = 0; index < count; index += 1) {
      const candidate = candidates.nth(index);
      try {
        if (!(await candidate.isVisible().catch(() => false))) {
          continue;
        }

        const text = (
          (await candidate.textContent().catch(() => "")) ||
          (await candidate.getAttribute("value").catch(() => "")) ||
          (await candidate.getAttribute("aria-label").catch(() => "")) ||
          ""
        ).toLowerCase();

        // 1. Skip if text matches negative patterns (Job Alerts, Newsletters)
        if (negativePatterns.some(p => text.includes(p))) {
          continue;
        }

        if (applyPatterns.some((pattern) => text.includes(pattern))) {
          return candidate;
        }
      } catch {
        continue;
      }
    }

    return null;
  }

  public async findNavigationButton(root: Locator, labels: string[]): Promise<Locator | null> {
    const normalizedLabels = labels.map((label) => normalizeText(label));
    const buttons = root.locator(
      "button, input[type='button'], input[type='submit'], a[role='button']"
    );
    const count = await buttons.count();

    for (let index = 0; index < count; index += 1) {
      const button = buttons.nth(index);
      if (!(await button.isVisible().catch(() => false))) {
        continue;
      }

      const text = normalizeText(
        (await button.textContent()) ||
        (await button.getAttribute("value")) ||
        (await button.getAttribute("aria-label")) ||
        ""
      );

      if (normalizedLabels.some((label) => text.includes(label))) {
        return button;
      }
    }

    return null;
  }

  private async extractDirectLabel(field: Locator): Promise<string | null> {
    const id = await field.getAttribute("id");
    if (id) {
      const byId = await field.evaluate((_, inputId) => {
        const label = document.querySelector(`label[for="${inputId}"]`);
        return label?.textContent?.trim() || null;
      }, id);
      if (byId) {
        return cleanLabel(byId);
      }
    }

    const parentLabel = field.locator("xpath=ancestor::label[1]").first();
    if (await parentLabel.count()) {
      const text = (await parentLabel.textContent())?.trim();
      if (text) {
        return cleanLabel(text);
      }
    }

    const describedBy = await field.getAttribute("aria-describedby");
    if (describedBy) {
      const ids = describedBy.split(/\s+/).filter(Boolean);
      for (const descriptionId of ids) {
        const text = await field.evaluate((_, targetId) => {
          return document.getElementById(targetId)?.textContent?.trim() || null;
        }, descriptionId);
        if (text) {
          return cleanLabel(text);
        }
      }
    }

    return null;
  }

  private async getSelectOptions(field: Locator): Promise<string[]> {
    const options = field.locator("option");
    const count = await options.count();
    const values: string[] = [];

    for (let index = 0; index < count; index += 1) {
      const option = options.nth(index);
      const text = (await option.textContent())?.trim();
      if (text) {
        values.push(text);
      }
    }

    return values;
  }

  public async hasApplicationFields(): Promise<boolean> {
    const fields = await this.getFormFields();

    // 1. Basic count check
    if (fields.length < 2) return false;

    let hasHighSignalField = false;
    let hasSearchSignal = false;
    let hasLoginSignal = false;

    for (const field of fields) {
      const label = (field.label || field.name || "").toLowerCase();

      // Check for high-signal application fields
      if (label.includes("resume") || label.includes("cv") ||
        label.includes("first name") || label.includes("last name") ||
        (label.includes("email") && fields.length > 3)) {
        hasHighSignalField = true;
      }

      // Check for search-only signals
      if (label.includes("keyword") || label.includes("search") ||
        label.includes("location") || label.includes("postal code") ||
        label.includes("zip code")) {
        hasSearchSignal = true;
      }

      // Check for login signals (password fields are the ultimate reveal)
      if (field.type === "password" || label.includes("password") || label.includes("sign up") || label.includes("join linkedin")) {
        hasLoginSignal = true;
      }
    }

    // Only consider it a direct application form if it has at least one high-signal field
    // and DOES NOT look like a search form or a login wall.
    return hasHighSignalField && !hasSearchSignal && !hasLoginSignal;
  }

  public async findApplicationTab(): Promise<Locator | null> {
    const tabSelectors = [
      'button:has-text("Application")',
      'span:has-text("Application")',
      'a:has-text("Application")',
      'div:has-text("Application")',
      'li:has-text("Application")',
      'button:has-text("Apply")',
      'span:has-text("Apply")',
      '[role="tab"]:has-text("Application")',
      '[role="tab"]:has-text("Apply")',
      '.tab:has-text("Application")',
      '.tab:has-text("Apply")'
    ];

    for (const selector of tabSelectors) {
      const tab = this.page.locator(selector).first();
      try {
        if (await tab.isVisible()) {
          const isActive = await tab.evaluate((node) => {
            return node.getAttribute('aria-selected') === 'true' ||
              node.classList.contains('active') ||
              node.classList.contains('selected') ||
              node.getAttribute('data-active') === 'true';
          }).catch(() => false);

          if (!isActive) return tab;
        }
      } catch { }
    }
    return null;
  }
}

function cleanLabel(value: string): string {
  return value.replace(/\s+/g, " ").replace(/[*:]+$/g, "").trim();
}

export function normalizeText(value: string): string {
  return value.toLowerCase().replace(/[_\W]+/g, " ").replace(/\s+/g, " ").trim();
}
