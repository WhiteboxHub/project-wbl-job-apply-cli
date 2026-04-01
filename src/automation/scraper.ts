import type { Locator, Page } from "playwright";

export interface JobCardSnapshot {
  locator: Locator;
  title: string;
  description: string;
  applyButton: Locator;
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
  'a:has-text("Apply")',
  '[role="button"]:has-text("Apply")'
];

const FORM_ROOT_SELECTORS = [
  '[role="dialog"]',
  ".modal.show",
  ".modal-dialog",
  "form",
  ".application-form",
  ".job-application"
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
  "input[type='file']"
].join(", ");

export class Scraper {
  public constructor(private readonly page: Page) {}

  public async getJobCards(): Promise<JobCardSnapshot[]> {
    for (const selector of JOB_CARD_SELECTORS) {
      const cards = this.page.locator(selector);
      const count = await cards.count();
      if (count === 0) {
        continue;
      }

      const snapshots: JobCardSnapshot[] = [];
      for (let index = 0; index < count; index += 1) {
        const locator = cards.nth(index);
        const applyButton = await this.findApplyButton(locator);
        if (!applyButton) {
          continue;
        }

        snapshots.push({
          locator,
          title: await this.getJobTitle(locator),
          description: await this.getJobDescription(locator),
          applyButton
        });
      }

      if (snapshots.length > 0) {
        return snapshots;
      }
    }

    return [];
  }

  public async getActiveFormRoot(): Promise<Locator> {
    for (const selector of FORM_ROOT_SELECTORS) {
      const roots = this.page.locator(selector);
      const count = await roots.count();
      for (let index = 0; index < count; index += 1) {
        const root = roots.nth(index);
        if (await root.isVisible().catch(() => false)) {
          return root;
        }
      }
    }

    return this.page.locator("body");
  }

  public async getFormFields(root?: Locator): Promise<FieldSnapshot[]> {
    const scope = root ?? (await this.getActiveFormRoot());
    const fields = scope.locator(FIELD_SELECTORS);
    const count = await fields.count();
    const snapshots: FieldSnapshot[] = [];

    for (let index = 0; index < count; index += 1) {
      const locator = fields.nth(index);
      if (!(await locator.isVisible().catch(() => false))) {
        continue;
      }

      const tagName = await locator.evaluate((element) => element.tagName.toLowerCase());
      const type = (await locator.getAttribute("type"))?.toLowerCase() ?? "";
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

    return snapshots;
  }

  public async getJobTitle(jobCard: Locator): Promise<string> {
    const titleSelectors = [
      "[data-job-title]",
      ".job-title",
      ".card-title",
      "h1",
      "h2",
      "h3"
    ];

    for (const selector of titleSelectors) {
      const locator = jobCard.locator(selector).first();
      if (await locator.count()) {
        const text = (await locator.textContent())?.trim();
        if (text) {
          return text;
        }
      }
    }

    const fallback = (await jobCard.textContent())?.trim() ?? "Untitled Job";
    return fallback.split("\n")[0]?.trim() || "Untitled Job";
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
    for (const selector of APPLY_BUTTON_SELECTORS) {
      const locator = scope.locator(selector).first();
      if (await locator.count()) {
        return locator;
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
}

function cleanLabel(value: string): string {
  return value.replace(/\s+/g, " ").replace(/[*:]+$/g, "").trim();
}

export function normalizeText(value: string): string {
  return value.toLowerCase().replace(/[_\W]+/g, " ").replace(/\s+/g, " ").trim();
}
