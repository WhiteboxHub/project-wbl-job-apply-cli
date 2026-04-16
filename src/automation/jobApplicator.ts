import type { BrowserContext, Frame, Locator, Page } from "playwright";
import inquirer from "inquirer";
import type { AnalyticsClient } from "../api/analyticsClient";
import type { CandidateAssets, JobCliConfig, QAPair, SecretsConfig } from "../config/types";
import { ContextBuilder } from "../llm/contextBuilder";
import type { LLMProvider } from "../llm/interface";
import type { Logger } from "../utils/logger";
import { runTask } from "../utils/spinner";
import { typeHumanLike, waitHumanPause } from "./humanLike";
import {
  flattenResumeJson,
  pickBestSelectOption,
  resolveFieldValue,
  shouldCheckRadio,
  type FieldDescriptor
} from "./resumeFieldResolver";
import { normalizeText, Scraper, type FieldSnapshot } from "./scraper";

/** Short settle after deterministic bulk fill (avoid multi-second waits per step). */
const SHORT_SETTLE_MS = 600;
/** Bound visibility checks so we never spend seconds per candidate (SPA / many frames). */
const VIS_QUICK_MS = 500;
const INVALID_LLM_ACTIONS = ["save", "why", "talent", "careers", "network", "menu", "home"];

async function isApplicationScreenInScope(scope: Page | Frame): Promise<boolean> {
  const formFields = scope.locator("input:not([type='hidden']), textarea, select");
  const count = await formFields.count().catch(() => 0);
  for (let i = 0; i < Math.min(count, 120); i++) {
    if (await formFields.nth(i).isVisible({ timeout: VIS_QUICK_MS }).catch(() => false)) return true;
  }

  const entryOptions = scope.locator(`
    text=Autofill with Resume,
    text=Apply Manually,
    text=Use My Last Application
  `);
  const entryCount = await entryOptions.count().catch(() => 0);
  for (let i = 0; i < Math.min(entryCount, 20); i++) {
    if (await entryOptions.nth(i).isVisible({ timeout: VIS_QUICK_MS }).catch(() => false)) return true;
  }
  return false;
}

/** Greenhouse / hosted boards often render the application in an iframe — check every frame. */
async function isApplicationScreen(page: Page): Promise<boolean> {
  if (await isApplicationScreenInScope(page)) return true;
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    if (await isApplicationScreenInScope(frame).catch(() => false)) return true;
  }
  return false;
}

function isInvalidLLMClick(action: Action): boolean {
  const text = `${action.target?.text || ""} ${action.target?.label || ""}`.toLowerCase();
  return INVALID_LLM_ACTIONS.some((word) => text.includes(word));
}

async function detectSkipReason(page: Page, jobUrl: string): Promise<string | null> {
  const url = page.url().toLowerCase();

  // User asked to ignore LinkedIn applications that require sign-in.
  if (jobUrl.includes("linkedin.com") || url.includes("linkedin.com")) {
    const linkedInSignIn = await page
      .locator('input[name="session_key"], #username, text=Sign in, text=Join LinkedIn')
      .first()
      .isVisible()
      .catch(() => false);
    if (linkedInSignIn || url.includes("/login") || url.includes("/signup")) {
      return "Skipped: LinkedIn sign-in required";
    }
  }

  const verificationVisible = await page
    .locator(`
      input[name*="otp" i], input[id*="otp" i], input[name*="verification" i], input[id*="verification" i],
      text=Verification code, text=Enter code, text=One-time code, text=2-step verification, text=Two-factor
    `)
    .first()
    .isVisible()
    .catch(() => false);
  if (verificationVisible) {
    return "Skipped: verification code challenge";
  }

  const body = await page.evaluate(() => document.body?.innerText?.toLowerCase() || "").catch(() => "");
  if (
    body.includes("verification code") ||
    body.includes("one-time code") ||
    body.includes("2-step verification") ||
    body.includes("two-factor authentication")
  ) {
    return "Skipped: verification code challenge";
  }

  return null;
}

export interface JobApplicationResult {
  jobTitle: string;
  status: "success" | "failure";
  details: string;
}

interface ApplicationContext {
  browserContext: BrowserContext;
  config: JobCliConfig;
  secrets: SecretsConfig;
  candidate: CandidateAssets;
  llmProvider: LLMProvider;
  analyticsClient: AnalyticsClient;
  logger: Logger;
  discoveryPage?: Page;
}

interface Action {
  action: "click" | "fill" | "select" | "submit" | "skip";
  target?: {
    text?: string;
    label?: string;
    placeholder?: string;
    role?: string;
  };
  value?: string;
  reason?: string;
}

/** Cached application password for confirm-password fields (mirrors globalThis.password pattern). */
let applicationPasswordCache: string | undefined;

async function askUser(message: string): Promise<string> {
  const { answer } = await inquirer.prompt<{ answer: string }>([
    { type: "input", name: "answer", message }
  ]);
  return (answer ?? "").trim();
}

function isConfirmPasswordField(name: string | null): boolean {
  return Boolean(name?.toLowerCase().includes("confirm"));
}

function getGlobalPassword(): string | undefined {
  const g = globalThis as { password?: string };
  return g.password ?? applicationPasswordCache;
}

function setGlobalPassword(value: string): void {
  (globalThis as { password?: string }).password = value;
  applicationPasswordCache = value;
}

/** Attach configured resume PDF to visible file inputs (name/label suggests resume/CV). */
async function attachResumeFromConfig(page: Page, context: ApplicationContext): Promise<void> {
  const pdfPath = context.candidate.resumePdfPath;
  if (!pdfPath) return;
  const logger = context.logger;
  const fileName = pdfPath.split("/").pop()?.toLowerCase() || "";

  for (const frame of page.frames()) {
    try {
      if (frame.isDetached()) continue;

      // Many portals hide the file input until this CTA is clicked.
      const revealSelectors = [
        'text=Attach resume',
        'button:has-text("Attach resume")',
        'a:has-text("Attach resume")',
        'button:has-text("Upload resume")',
        'a:has-text("Upload resume")'
      ];
      for (const selector of revealSelectors) {
        const cta = frame.locator(selector).first();
        if (await cta.isVisible().catch(() => false)) {
          await cta.click({ force: true }).catch(() => undefined);
          await frame.waitForTimeout(300).catch(() => undefined);
        }
      }

      const inputs = frame.locator('input[type="file"]');
      const n = await inputs.count().catch(() => 0);
      if (n === 0) continue;
      let visibleCount = 0;
      for (let i = 0; i < n; i++) {
        if (await inputs.nth(i).isVisible().catch(() => false)) visibleCount += 1;
      }

      let attached = false;
      for (let i = 0; i < n; i++) {
        const inp = inputs.nth(i);
        const meta = await inp
          .evaluate((el: HTMLInputElement) => ({
            name: el.name || "",
            id: el.id || "",
            accept: (el.accept || "").toLowerCase(),
            aria: (el.getAttribute("aria-label") || "").toLowerCase(),
            dataTestId: (el.getAttribute("data-testid") || "").toLowerCase(),
            labelText: (el.labels?.[0]?.innerText || "").toLowerCase()
          }))
          .catch(() => null);
        if (!meta) continue;

        const hint = `${meta.name} ${meta.id} ${meta.aria} ${meta.dataTestId} ${meta.labelText}`;
        const resumeLike =
          /resume|cv|curriculum|vitae|attach|upload.*doc|document|pdf|cover\s*letter/i.test(hint);
        const acceptsPdf =
          !meta.accept || meta.accept.includes("pdf") || meta.accept.includes("*") || meta.accept.includes("doc");

        if ((resumeLike && acceptsPdf) || (n === 1 && acceptsPdf) || (visibleCount === 1 && acceptsPdf)) {
          await inp.setInputFiles(pdfPath).catch((err) => {
            logger.verbose(`Resume file input attach failed: ${(err as Error).message}`);
          });
          logger.info(`Attached resume from config: ${pdfPath}`);
          attached = true;
        }
      }

      if (!attached && n > 0) {
        // Last resort: try first input directly; some portals use generic metadata.
        await inputs.first().setInputFiles(pdfPath).then(() => {
          logger.info(`Attached resume from config (fallback): ${fileName}`);
        }).catch(() => undefined);
      }
    } catch {
      // cross-origin frame
    }
  }
}

async function fillFormDirectly(page: Page, context: ApplicationContext): Promise<void> {
  const { candidate, secrets, config, logger } = context;
  const flat = flattenResumeJson(candidate.resumeJson as Record<string, unknown>);
  const selector = "input:not([type='hidden']), textarea, select";

  for (const frame of page.frames()) {
    try {
      if (frame.isDetached()) continue;

      const descriptors = (await frame.evaluate(() => {
        const sel = "input:not([type='hidden']), textarea, select";
        const elements = Array.from(document.querySelectorAll(sel));
        const results: Array<{
          index: number;
          tag: string;
          type: string;
          name: string;
          id: string;
          ariaLabel: string;
          placeholder: string;
          label: string;
          options?: string[];
          groupContext?: string;
        }> = [];

        for (let index = 0; index < elements.length; index++) {
          const el = elements[index] as HTMLElement;
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          const isVisible =
            rect.width > 0 &&
            rect.height > 0 &&
            style.visibility !== "hidden" &&
            style.display !== "none";
          if (!isVisible) continue;

          let label = "";
          if (el instanceof HTMLInputElement && el.labels && el.labels.length > 0) {
            label = el.labels[0].innerText;
          } else {
            const parentLabel = el.closest("label");
            if (parentLabel) {
              label = parentLabel.innerText;
            } else {
              const container = el.closest(
                ".form-group, .form-field, .field, .field-wrapper, .wd-Field, .question"
              );
              label =
                (
                  container?.querySelector(
                    "label, .label, .field-label, .control-label, [data-automation-id='formLabel']"
                  ) as HTMLElement | null
                )?.innerText || "";
              if (!label && container) {
                label =
                  Array.from(container.childNodes)
                    .find((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())
                    ?.textContent?.trim() || "";
              }
            }
          }

          const tag = el.tagName;
          const type =
            el instanceof HTMLInputElement ? (el.type || "").toLowerCase() : "";
          const name =
            el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
              ? el.name || ""
              : "";
          const id = el.id || "";
          const ariaLabel = el.getAttribute("aria-label") || "";
          const placeholder =
            el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
              ? el.placeholder || ""
              : "";

          let groupContext = "";
          if (type === "radio") {
            const fieldset = el.closest("fieldset");
            const legend = fieldset?.querySelector("legend") as HTMLElement | null;
            if (legend?.innerText?.trim()) {
              groupContext = legend.innerText.trim();
            } else {
              const rg = el.closest('[role="radiogroup"]');
              const lid = rg?.getAttribute("aria-labelledby");
              if (lid) {
                const node = document.getElementById(lid) as HTMLElement | null;
                if (node?.innerText?.trim()) groupContext = node.innerText.trim();
              }
            }
            if (!groupContext) {
              const wrap = el.closest(
                "fieldset, [role='radiogroup'], .form-group, .form-field, .field, .field-wrapper, .wd-Field, .question, [data-automation-id='compositeContainer'], [data-automation-id='multiSelectContainer']"
              ) as HTMLElement | null;
              if (wrap?.innerText) groupContext = wrap.innerText.trim().slice(0, 900);
            }
          }

          let options: string[] | undefined;
          if (el.tagName === "SELECT") {
            options = Array.from((el as HTMLSelectElement).options).map((o) => o.text);
          }

          results.push({
            index,
            tag,
            type,
            name,
            id,
            ariaLabel,
            placeholder,
            label: label.trim().slice(0, 200),
            options,
            groupContext: groupContext || undefined
          });
        }
        return results;
      })) as FieldDescriptor[];

      for (const d of descriptors) {
        const loc = frame.locator(selector).nth(d.index);
        const labelKey = d.name || d.ariaLabel || "";

        try {
          if (d.type === "file") {
            if (candidate.resumePdfPath) {
              await loc.setInputFiles(candidate.resumePdfPath).catch(() => undefined);
            }
            continue;
          }

          if (d.type === "hidden" || d.type === "submit" || d.type === "button") {
            continue;
          }

          if (d.type === "password") {
            if (isConfirmPasswordField(labelKey)) {
              const password =
                getGlobalPassword() || secrets.password || (await askUser("Enter password: "));
              setGlobalPassword(password);
              await loc.fill(password);
            } else {
              const password =
                secrets.password || getGlobalPassword() || (await askUser("Enter password: "));
              setGlobalPassword(password);
              await loc.fill(password);
            }
            continue;
          }

          if (isConfirmPasswordField(labelKey) && d.tag === "INPUT") {
            const password =
              getGlobalPassword() || secrets.password || (await askUser("Enter password: "));
            setGlobalPassword(password);
            await loc.fill(password);
            continue;
          }

          const resolved = resolveFieldValue(d, flat, config.qaPairs);

          if (d.type === "radio") {
            const should = shouldCheckRadio(d, flat, config.qaPairs);
            if (should === true) {
              await loc.check({ force: true }).catch(() => loc.click({ force: true }));
            }
            continue;
          }

          if (d.type === "checkbox") {
            if (resolved === "__check__") {
              await loc.check({ force: true }).catch(() => undefined);
            }
            continue;
          }

          if (d.tag === "SELECT" && d.options && d.options.length > 0) {
            let pick = resolved;
            if (pick) {
              const exact = pickBestSelectOption(d.options, pick);
              if (exact) pick = exact;
            }
            if (pick) {
              await loc.selectOption({ label: pick }).catch(async () => {
                await loc.selectOption({ value: pick! }).catch(async () => {
                  const idx = d.options!.findIndex((o) => o === pick);
                  if (idx >= 0) await loc.selectOption({ index: idx }).catch(() => undefined);
                });
              });
            } else if (d.options.length > 1) {
              await loc.selectOption({ index: 1 }).catch(() => undefined);
            }
            continue;
          }

          if (!resolved) {
            continue;
          }

          if (d.tag === "TEXTAREA" || d.tag === "INPUT") {
            await loc.fill(resolved);
          }
        } catch {
          logger.info("Field fill failed, skipping...");
        }
      }
    } catch {
      // cross-origin or detached frame
    }
  }

  await attachResumeFromConfig(page, context);
}

async function countInteractableFormFields(page: Page): Promise<number> {
  let visible = 0;
  for (const frame of page.frames()) {
    try {
      if (frame.isDetached()) continue;
      const loc = frame.locator("input:not([type='hidden']), textarea, select");
      const n = await loc.count().catch(() => 0);
      for (let i = 0; i < Math.min(n, 200); i++) {
        const el = loc.nth(i);
        if (await el.isVisible({ timeout: VIS_QUICK_MS }).catch(() => false)) visible += 1;
      }
    } catch {
      // cross-origin frame
    }
  }
  return visible;
}

/** Deterministic apply click with DOM-change wait + force retry. */
function getApplyLocator(scope: Page | Frame): Locator {
  return scope
    .locator(`
      button:has-text("Apply"),
      button:has-text("Apply Now"),
      button:has-text("Apply for Job"),
      button:has-text("Apply for this job"),
      button:has-text("Start Application"),
      button:has-text("Easy Apply"),
      a:has-text("Apply"),
      [role="button"]:has-text("Apply")
    `)
    .filter({ hasNotText: "Save" });
}

const FIND_APPLY_BUDGET_MS = 10000;

async function findVisibleApplyButton(page: Page): Promise<{ locator: Locator; scope: Page | Frame } | null> {
  const deadline = Date.now() + FIND_APPLY_BUDGET_MS;
  const withinBudget = () => Date.now() < deadline;

  const tryRoleApply = async (scope: Page | Frame): Promise<Locator | null> => {
    const filt = { hasNotText: /saved|applied|filter/i };
    const links = scope.getByRole("link", { name: /^Apply$/i }).filter(filt);
    if (await links.first().isVisible({ timeout: VIS_QUICK_MS }).catch(() => false)) {
      const l = links.first();
      if (await l.isEnabled({ timeout: VIS_QUICK_MS }).catch(() => true)) return l;
    }
    const btns = scope.getByRole("button", { name: /^Apply$/i }).filter(filt);
    if (await btns.first().isVisible({ timeout: VIS_QUICK_MS }).catch(() => false)) {
      const b = btns.first();
      if (await b.isEnabled({ timeout: VIS_QUICK_MS }).catch(() => true)) return b;
    }
    return null;
  };

  const main = page.mainFrame();
  const scopes: Array<Page | Frame> = [main, ...page.frames().filter((f) => f !== main)].slice(
    0,
    16
  );

  for (const scope of scopes) {
    if (!withinBudget()) break;
    const roleHit = await tryRoleApply(scope).catch(() => null);
    if (roleHit) return { locator: roleHit, scope };
  }

  for (const scope of scopes) {
    if (!withinBudget()) break;
    try {
      const candidates = getApplyLocator(scope);
      const count = await candidates.count().catch(() => 0);
      for (let i = 0; i < Math.min(count, 15); i++) {
        if (!withinBudget()) break;
        const candidate = candidates.nth(i);
        const visible = await candidate.isVisible({ timeout: VIS_QUICK_MS }).catch(() => false);
        const enabled = await candidate.isEnabled({ timeout: VIS_QUICK_MS }).catch(() => true);
        if (visible && enabled) {
          return { locator: candidate, scope };
        }
      }
    } catch {
      // ignore cross-origin frame access
    }
  }
  return null;
}

async function hasVisibleApplyControl(page: Page): Promise<boolean> {
  return (await findVisibleApplyButton(page)) !== null;
}

async function tryApplyButton(page: Page, logger: Logger): Promise<boolean> {
  const resolved = await findVisibleApplyButton(page);
  if (!resolved) {
    return false;
  }
  const applyButton = resolved.locator;
  const applyScope = resolved.scope;

  logger.info("Deterministic: Apply button visible — clicking with DOM-change wait...");
  const previousHTML = await page.content();
  await applyButton.click();
  await page.waitForTimeout(2000);
  const newHTML = await page.content();

  if (previousHTML === newHTML) {
    logger.warn("Apply click did not change page, retrying with force...");
    await applyButton.click({ force: true });
    await page.waitForTimeout(2000);
  }

  await Promise.race([
    applyScope.waitForLoadState?.("domcontentloaded") ?? page.waitForLoadState("domcontentloaded"),
    page.waitForTimeout(2000)
  ]).catch(() => undefined);

  return true;
}

/**
 * Deterministic entry-step handling used by Workday-like flows (including Citi-hosted pages).
 * Prefer resume autofill first, then manual apply, then last application.
 */
async function handleApplicationEntryOptions(page: Page, logger: Logger): Promise<boolean> {
  const autofill = page.locator('text=Autofill with Resume, button:has-text("Autofill with Resume")').first();
  const manual = page.locator('text=Apply manually, button:has-text("Apply Manually")').first();
  const last = page.locator('text=Use My Last Application, button:has-text("Use My Last Application")').first();

  if (await autofill.isVisible().catch(() => false)) {
    logger.info('Entry options detected: selecting "Autofill with Resume"');
    await autofill.click({ force: true }).catch(() => undefined);
    await Promise.race([
      page.waitForLoadState("networkidle"),
      page.waitForTimeout(SHORT_SETTLE_MS)
    ]).catch(() => undefined);
    return true;
  }

  if (await manual.isVisible().catch(() => false)) {
    logger.info('Entry options detected: selecting "Apply Manually"');
    await manual.click({ force: true }).catch(() => undefined);
    await Promise.race([
      page.waitForLoadState("networkidle"),
      page.waitForTimeout(SHORT_SETTLE_MS)
    ]).catch(() => undefined);
    return true;
  }

  if (await last.isVisible().catch(() => false)) {
    logger.info('Entry options detected: selecting "Use My Last Application"');
    await last.click({ force: true }).catch(() => undefined);
    await Promise.race([
      page.waitForLoadState("networkidle"),
      page.waitForTimeout(SHORT_SETTLE_MS)
    ]).catch(() => undefined);
    return true;
  }

  return false;
}

/** Password + primary auth CTA — login is often inside an iframe (Capital One / Workday). */
async function isWorkdayLoginScreen(page: Page): Promise<boolean> {
  for (const frame of page.frames()) {
    try {
      if (frame.isDetached()) continue;
      const pwd = frame.locator('input[type="password"]').first();
      if (!(await pwd.isVisible({ timeout: VIS_QUICK_MS }).catch(() => false))) continue;
      const cta = frame
        .locator(
          'button:has-text("Sign In"), button:has-text("Sign in"), button:has-text("Log in"), ' +
            '[role="button"]:has-text("Sign In"), [role="button"]:has-text("Sign in"), ' +
            'input[type="submit"][value*="sign" i], input[type="submit"][value*="log" i]'
        )
        .first();
      if (await cta.isVisible({ timeout: VIS_QUICK_MS }).catch(() => false)) return true;
    } catch {
      // cross-origin
    }
  }
  return false;
}

/**
 * Workday portals may show a sign-in wall mid-flow (often in an iframe). Fill credentials
 * and submit deterministically so the LLM is not required to click "Sign In".
 */
async function handleWorkdaySignInIfPresent(page: Page, context: ApplicationContext): Promise<boolean> {
  const { logger, config, secrets } = context;
  const email = secrets.linkedInEmail || config.username || "";
  const password = secrets.password || secrets.linkedInPassword || getGlobalPassword() || "";

  for (const frame of page.frames()) {
    try {
      if (frame.isDetached()) continue;

      const passwordInput = frame.locator('input[type="password"]').first();
      if (!(await passwordInput.isVisible({ timeout: VIS_QUICK_MS }).catch(() => false))) continue;

      const namedUser = frame
        .locator(
          'input[type="email"], input[name*="email" i], input[id*="email" i], ' +
            'input[name*="user" i], input[id*="user" i], input[autocomplete="username"], ' +
            'input[autocomplete="email"]'
        )
        .first();

      let userField: Locator | null = null;
      if (await namedUser.isVisible({ timeout: VIS_QUICK_MS }).catch(() => false)) {
        userField = namedUser;
      } else {
        const texts = frame.locator('input[type="text"], input:not([type])');
        const n = await texts.count().catch(() => 0);
        for (let i = 0; i < Math.min(n, 8); i++) {
          const t = texts.nth(i);
          if (await t.isVisible({ timeout: VIS_QUICK_MS }).catch(() => false)) {
            userField = t;
            break;
          }
        }
      }

      if (userField && email) {
        await userField.click({ timeout: 2000 }).catch(() => undefined);
        await userField.fill(email).catch(() => undefined);
      }
      if (password) {
        setGlobalPassword(password);
        await passwordInput.click({ timeout: 2000 }).catch(() => undefined);
        await passwordInput.fill(password).catch(() => undefined);
      }

      const signInButton = frame
        .locator(
          'button:has-text("Sign In"), button:has-text("Sign in"), button:has-text("Log in"), ' +
            '[role="button"]:has-text("Sign In"), [role="button"]:has-text("Sign in"), ' +
            'input[type="submit"][value*="sign" i], input[type="submit"][value*="log" i]'
        )
        .first();

      if (await signInButton.isVisible({ timeout: VIS_QUICK_MS }).catch(() => false)) {
        logger.info("Workday sign-in detected → continuing through login");
        await signInButton.scrollIntoViewIfNeeded().catch(() => undefined);
        await signInButton.click({ force: true, timeout: 15000 }).catch(() => undefined);
        await Promise.race([
          page.waitForLoadState("domcontentloaded"),
          page.waitForTimeout(3000)
        ]).catch(() => undefined);
        await dismissOverlays(page, logger);
        await handleApplicationEntryOptions(page, logger);
        return true;
      }
    } catch {
      // cross-origin or detached
    }
  }

  return false;
}

/** Forced form fill when inputs are present; returns true if any fields were present and we attempted fill. */
async function tryFormFill(
  page: Page,
  context: ApplicationContext,
  didDirectFill: boolean
): Promise<boolean> {
  if (didDirectFill) return false;
  const n = await countInteractableFormFields(page);
  if (n === 0) return false;

  context.logger.info("Form detected → entering forced fill mode");
  await fillFormDirectly(page, context);
  return true;
}

export async function applyToJob(
  jobUrl: string,
  context: ApplicationContext,
  jobTitle = "Direct Application",
  jobDescription = "",
  applyButtonLocator?: Locator
): Promise<JobApplicationResult> {
  const page = await context.browserContext.newPage();
  const logger = context.logger;
  let activePage: Page = page;
  let applicationPage: Page | null = null;
  const onNewPage = async (newPage: Page) => {
    logger.info("New application tab detected");
    applicationPage = newPage;
    await newPage.waitForLoadState("domcontentloaded").catch(() => undefined);
  };
  context.browserContext.on("page", onNewPage);

  try {
    logger.info(`Opening job in new tab: ${jobUrl}`);
    if (jobUrl !== "dashboard_click") {
      let navigated = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await page.bringToFront();
          await page.goto(jobUrl, {
            waitUntil: "domcontentloaded",
            timeout: 45000
          });
          navigated = true;
          break;
        } catch (err) {
          logger.warn(`Navigation attempt ${attempt + 1} failed: ${(err as any).message}`);
          await page.waitForTimeout(2000);
        }
      }
      if (!navigated) throw new Error("Job navigation failed after 2 attempts.");
    }

    if (jobUrl.includes("linkedin.com")) {
      const linkedInSkip = await detectSkipReason(page, jobUrl);
      if (linkedInSkip) throw new Error(linkedInSkip);
      await handleLinkedInLogin(page, context);
      if (page.url().includes("linkedin.com/login") || page.url().includes("linkedin.com/signup")) {
        context.logger.info("Retrying LinkedIn detection...");
        await handleLinkedInLogin(page, context);
      }
    }

    await Promise.race([
      page.waitForLoadState("domcontentloaded"),
      page.waitForTimeout(2000)
    ]).catch(() => undefined);
    await dismissOverlays(page, context.logger);
    const earlySkip = await detectSkipReason(page, jobUrl);
    if (earlySkip) throw new Error(earlySkip);
    const platform = detectPlatform(jobUrl);
    logger.info(`Detected platform: ${platform.toUpperCase()}`);

    if (platform === "linkedin") {
      const easyApplyVisible = await page
        .locator('button:has-text("Easy Apply"), [role="button"]:has-text("Easy Apply")')
        .first()
        .isVisible()
        .catch(() => false);
      if (!easyApplyVisible) {
        throw new Error("Skipped: LinkedIn job without Easy Apply");
      }
    }

    // Stage 1: Platform Login Check
    if (platform === "linkedin") {
      await handleLinkedInLogin(page, context);
    }

    // Stage 2: Deterministic Apply Action (DOM-change wait + force retry)
    logger.info("Locating Apply control...");
    const resolvedApply = await findVisibleApplyButton(page);

    let stage2ApplyClicked = false;
    let alreadyInApplicationForm = false;
    if (resolvedApply) {
      const applyButton = resolvedApply.locator;
      logger.info("Apply button detected, clicking...");
      const previousHTML = await page.content();
      await applyButton.click({ timeout: 20000 });
      await page.waitForTimeout(2000);
      const tabDeadline = Date.now() + 8000;
      while (!applicationPage && Date.now() < tabDeadline) {
        await page.waitForTimeout(200);
      }
      if (applicationPage) {
        activePage = applicationPage as Page;
        await activePage.waitForLoadState("domcontentloaded").catch(() => undefined);
      }
      const newHTML = await page.content();

      if (previousHTML === newHTML) {
        logger.warn("Apply click did not change page, retrying with force...");
        await applyButton.click({ force: true, timeout: 20000 });
        await page.waitForTimeout(2000);
        const tabDeadline2 = Date.now() + 8000;
        while (!applicationPage && Date.now() < tabDeadline2) {
          await page.waitForTimeout(200);
        }
        if (applicationPage) {
          activePage = applicationPage as Page;
          await activePage.waitForLoadState("domcontentloaded").catch(() => undefined);
        }
      }

      await Promise.race([
        activePage.waitForLoadState("domcontentloaded"),
        activePage.waitForTimeout(2500)
      ]).catch(() => undefined);
      stage2ApplyClicked = true;
    } else {
      logger.warn("Apply not found → checking if already in application page");
      const formExists = await activePage.locator("input:not([type='hidden']), textarea, select").count().catch(() => 0);
      const hasKeyApplicationLabels = await activePage
        .locator("text=First Name, text=Last Name, text=Email, text=Resume, text=Phone")
        .first()
        .isVisible()
        .catch(() => false);
      if (formExists >= 3 && hasKeyApplicationLabels && platform !== "linkedin") {
        logger.info("Already inside application form → continue filling");
        alreadyInApplicationForm = true;
      } else {
        if (platform === "linkedin") {
          throw new Error("Skipped: LinkedIn application unavailable without sign-in/easy-apply");
        }
        throw new Error("Skipped: apply button not found");
      }
    }

    await dismissOverlays(activePage, context.logger);
    if (platform === "workday") {
      await handleWorkdaySignInIfPresent(activePage, context);
    }
    const activeSkip = await detectSkipReason(activePage, jobUrl);
    if (activeSkip) throw new Error(activeSkip);
    let appScreenReady = alreadyInApplicationForm || (await isApplicationScreen(activePage));
    let retries = 2;
    while (!appScreenReady && retries > 0 && !alreadyInApplicationForm) {
      logger.warn("Application screen not detected. Retrying Apply...");
      const retryApply = await findVisibleApplyButton(page);
      await retryApply?.locator.click({ force: true, timeout: 15000 }).catch(() => undefined);
      await page.waitForTimeout(2000).catch(() => undefined);
      const tabDeadline = Date.now() + 8000;
      while (!applicationPage && Date.now() < tabDeadline) {
        await page.waitForTimeout(200);
      }
      if (applicationPage) {
        activePage = applicationPage as Page;
        await activePage.waitForLoadState("domcontentloaded").catch(() => undefined);
      }
      await Promise.race([
        activePage.waitForLoadState("domcontentloaded"),
        activePage.waitForTimeout(2000)
      ]).catch(() => undefined);
      appScreenReady = await isApplicationScreen(activePage);
      retries -= 1;
    }
    if (!appScreenReady) {
      logger.warn(
        "Application screen not clearly detected after Apply — continuing (form may load slowly or use embedded frames)."
      );
    } else {
      logger.info("Application screen detected → switching to form mode");
    }

    // Stage 3: Platform Specific Determinisic Bypasses
    if (platform === "workday") {
      await handleWorkdayApplyOptions(activePage, logger);
    }
    await handleApplicationEntryOptions(activePage, logger);

    // Stage 4: Autonomous filling loop
    const appliedSuccessfully = await fillApplicationForm(activePage, context, jobDescription, jobUrl, stage2ApplyClicked);

    if (appliedSuccessfully) {
      logger.success(`Successfully applied to: ${jobTitle}`);
      await context.analyticsClient
        .sendApplicationEvent({
          userId: context.config.analytics.userId || context.config.username,
          jobTitle,
          status: "success",
          timestamp: new Date().toISOString()
        })
        .catch((err) => logger.verbose(`Analytics failed: ${err.message}`));

      return {
        jobTitle,
        status: "success",
        details: "Application submitted successfully."
      };
    } else {
      throw new Error("Application process completed without success confirmation.");
    }
  } catch (error) {
    const details = error instanceof Error ? error.message : "Unknown application error.";
    logger.error(`Failed to apply to ${jobTitle}: ${details}`);

    await context.analyticsClient
      .sendApplicationEvent({
        userId: context.config.analytics.userId || context.config.username,
        jobTitle,
        status: "failure",
        timestamp: new Date().toISOString()
      })
      .catch((err) => logger.verbose(`Analytics failed: ${err.message}`));

    return {
      jobTitle,
      status: "failure",
      details
    };
  } finally {
    context.browserContext.off("page", onNewPage);
    if (!activePage.isClosed()) {
      await activePage.close().catch(() => undefined);
    }
    if (!page.isClosed() && page !== activePage) {
      await page.close().catch(() => undefined);
    }
  }
}

export async function dryRunFirstJob(context: ApplicationContext): Promise<JobApplicationResult> {
  const page = await context.browserContext.newPage();
  const scraper = new Scraper(page);

  try {
    await page.goto("https://whitebox-learning.com/user_dashboard", { waitUntil: "networkidle" });
    await scrollPage(page);
    const jobs = await scraper.getJobCards();
    if (jobs.length === 0) {
      return {
        jobTitle: "Unknown",
        status: "failure",
        details: "No jobs found on the dashboard."
      };
    }

    const firstJob = jobs[0];
    await openApplicationForm(firstJob.applyButton, page);
    return {
      jobTitle: firstJob.title,
      status: "success",
      details: "Dry run succeeded. Application form or modal opened without submitting."
    };
  } catch (error) {
    return {
      jobTitle: "Unknown",
      status: "failure",
      details: error instanceof Error ? error.message : "Dry run failed."
    };
  } finally {
    await page.close().catch(() => undefined);
  }
}

export async function applyToJobs(context: ApplicationContext): Promise<JobApplicationResult[]> {
  let discoveryPage = context.discoveryPage;
  const results: JobApplicationResult[] = [];

  try {
    if (!discoveryPage) {
      discoveryPage = await context.browserContext.newPage();
      context.logger.info("Opening dashboard for job discovery...");
      await discoveryPage.goto("https://whitebox-learning.com/user_dashboard", {
        waitUntil: "networkidle",
        timeout: 60000
      });
    } else {
      context.logger.info("Using existing session page for job discovery.");
      if (!discoveryPage.url().includes("user_dashboard")) {
        await discoveryPage.goto("https://whitebox-learning.com/user_dashboard", {
          waitUntil: "networkidle",
          timeout: 45000
        });
      }
    }

    const scraper = new Scraper(discoveryPage);

    const discoveredJobsMD: Array<{ url: string, title: string, description: string }> = [];
    const seenUrls = new Set<string>();

    context.logger.info("Discovering jobs incrementally (scrolling table)...");

    for (let step = 0; step < 8; step++) {
      const currentJobs = await scraper.getJobCards().catch(() => []);
      for (const j of currentJobs) {
        if (j.url && j.url !== "dashboard_click" && !seenUrls.has(j.url)) {
          seenUrls.add(j.url);
          discoveredJobsMD.push({
            url: j.url,
            title: j.title || "Unknown Position",
            description: j.description || ""
          });
        }
      }

      if (discoveredJobsMD.length >= context.config.automation.maxJobs * 2) break;

      await scrollPage(discoveryPage, step * 600);
      await discoveryPage.waitForTimeout(1200);
    }

    if (discoveredJobsMD.length === 0) {
      context.logger.warn("No jobs found on the dashboard after scrolling.");
      return [];
    }

    const total = Math.min(discoveredJobsMD.length, context.config.automation.maxJobs);
    context.logger.info(`Discovered ${discoveredJobsMD.length} total jobs. Processing top ${total} cleanly.`);

    for (let index = 0; index < total; index += 1) {
      const job = discoveredJobsMD[index];
      context.logger.info(`--------------------------------------------------`);
      context.logger.info(`[Job ${index + 1}/${total}] Processing: ${job.title}`);

      let jobCompleted = false;
      let attempts = 0;
      while (!jobCompleted) {
        try {
          attempts += 1;
          const result = await applyToJob(
            job.url,
            context,
            job.title,
            job.description
          );
          results.push(result);
          jobCompleted = true;
        } catch (error) {
          const details = error instanceof Error ? error.message : "Handled loop error.";
          context.logger.error(`Error in flow for "${job.title}" → ${details}`);
          if (details.toLowerCase().includes("skipped:") || attempts >= 2) {
            results.push({ jobTitle: job.title, status: "failure", details });
            jobCompleted = true;
          } else {
            context.logger.warn(`Retrying job once due to transient error: ${job.title}`);
          }
        }
      }

      if (index < total - 1) {
        await waitHumanPause(discoveryPage, 3000, 6000);
      }
    }

    return results;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Fatal error in applyToJobs.";
    context.logger.error(`Fatal error in application loop: ${message}`);
    return [];
  } finally {
    if (discoveryPage && !context.discoveryPage) {
      await discoveryPage.close().catch(() => undefined);
    }
  }
}

async function dismissOverlays(page: Page, logger: Logger): Promise<void> {
  const overlaySelectors = [
    'button:has-text("Accept")',
    'button:has-text("Agree")',
    'button:has-text("Close")',
    'button:has-text("Dismiss")',
    'button:has-text("Allow All")',
    'button:has-text("I Agree")',
    '[aria-label*="close"]',
    '.gdpr-close',
    '.cookie-banner-close'
  ];

  for (const selector of overlaySelectors) {
    try {
      const btn = page.locator(selector).first();
      if (await btn.isVisible()) {
        await btn.click({ force: true, timeout: 2000 }).catch(() => undefined);
        logger.info(`Dismissed overlay using: ${selector}`);
        await page.waitForTimeout(500);
      }
    } catch { }
  }
}

async function scrollPage(page: Page, yOffset?: number): Promise<void> {
  await page.evaluate((offset) => {
    const viewport = document.querySelector('.ag-body-viewport') ||
      document.querySelector('.ag-center-cols-viewport') ||
      document.querySelector('[role="grid"]');

    if (viewport) {
      if (offset !== undefined) {
        viewport.scrollTo(0, offset);
      } else {
        viewport.scrollBy(0, 500);
      }
      return;
    }

    if (offset !== undefined) {
      window.scrollTo(0, offset);
    } else {
      window.scrollBy(0, 800);
    }
  }, yOffset);
  await page.waitForTimeout(800);
}

async function openApplicationForm(applyButton: Locator, page: Page): Promise<void> {
  const scraper = new Scraper(page);

  try {
    const manualSelectors = [
      'button:has-text("Apply Manually")',
      'a:has-text("Apply Manually")',
      'span:has-text("Apply Manually")',
      'div:has-text("Apply Manually")'
    ];
    for (const selector of manualSelectors) {
      const btn = page.locator(selector).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click({ force: true }).catch(() => undefined);
        await page.waitForTimeout(2000);
        break;
      }
    }

    const appTab = await scraper.findApplicationTab();
    if (appTab) {
      await appTab.click({ force: true });
      await page.waitForTimeout(2000);
    }

    await applyButton.click({ timeout: 10000 });
  } catch (error) {
    await applyButton.click({ force: true }).catch(() => undefined);
  }

  await Promise.race([
    page.waitForSelector("input, select, textarea, [role='dialog']", { state: "visible", timeout: 15000 }),
    page.waitForLoadState("domcontentloaded", { timeout: 15000 })
  ]).catch(() => undefined);

  const modalTab = await scraper.findApplicationTab();
  if (modalTab) {
    await modalTab.click({ force: true }).catch(() => undefined);
    await page.waitForTimeout(1000);
  }

  await page.waitForTimeout(2500);
}

async function verifyApplicationSubmitted(page: Page): Promise<boolean> {
  if (await page.locator("text=Application submitted").first().isVisible().catch(() => false)) {
    return true;
  }
  const body = await page.evaluate(() => document.body?.innerText?.toLowerCase() ?? "");
  return body.includes("application submitted");
}

async function fillApplicationForm(
  page: Page,
  context: ApplicationContext,
  jobDescription: string,
  jobUrl: string,
  applyAlreadyClicked = false
): Promise<boolean> {
  const { logger, llmProvider, candidate, config } = context;
  const history: string[] = [];
  const maxSteps = 30;
  let lastPageStateHash = "";
  let repeatedStateCount = 0;
  let didDirectFill = false;
  let applyDeterministicDone = applyAlreadyClicked;
  let loginStuckIterations = 0;

  for (let step = 0; step < maxSteps; step++) {
    if (page.isClosed()) return false;
    const skipReason = await detectSkipReason(page, jobUrl);
    if (skipReason) {
      throw new Error(skipReason);
    }
    await handleWorkdaySignInIfPresent(page, context);
    await attachResumeFromConfig(page, context);
    if (await handleApplicationEntryOptions(page, logger)) {
      await Promise.race([
        page.waitForLoadState("domcontentloaded"),
        page.waitForTimeout(2000)
      ]).catch(() => undefined);
      continue;
    }

    if (await isWorkdayLoginScreen(page)) {
      loginStuckIterations += 1;
      if (loginStuckIterations >= 8) {
        throw new Error(
          "Skipped: stuck on sign-in (check credentials in config, or complete login manually)."
        );
      }
      logger.info("Still on login wall — skipping application/resume fill until sign-in completes.");
      await Promise.race([
        page.waitForLoadState("domcontentloaded"),
        page.waitForTimeout(2500)
      ]).catch(() => undefined);
      continue;
    }
    loginStuckIterations = 0;

    const fields = await page.locator("input, textarea, select").count().catch(() => 0);
    if (fields > 0 && !didDirectFill) {
      logger.info("Form detected → start filling immediately");
      await fillFormDirectly(page, context);
      didDirectFill = true;
      await Promise.race([
        page.waitForLoadState("domcontentloaded"),
        page.waitForTimeout(2000)
      ]).catch(() => undefined);
      continue;
    }

    const pageState = await capturePageState(page);
    const stateStr = JSON.stringify(pageState);
    const stateHash = pageState.map((f) => f.label + (f.value || "")).join("|");

    if (await verifyApplicationSubmitted(page)) {
      logger.success("Application submitted (verified).");
      return true;
    }

    if (step > 0 && stateHash === lastPageStateHash) {
      repeatedStateCount += 1;
      logger.warn(`Repeated state detected (${repeatedStateCount}) — retrying autonomous fallbacks first.`);
      if (!applyDeterministicDone && (await tryApplyButton(page, logger))) {
        applyDeterministicDone = true;
      }
      if (await tryFormFill(page, context, didDirectFill)) {
        didDirectFill = true;
      }
      if (repeatedStateCount >= 3) {
        throw new Error("Skipped: automation stuck in repeated state");
      }
      lastPageStateHash = stateHash;
      await page.waitForTimeout(SHORT_SETTLE_MS);
      continue;
    }

    repeatedStateCount = 0;
    lastPageStateHash = stateHash;

    if (pageState.length === 0) {
      logger.warn("No interactive elements detected — trying deterministic fallbacks.");
      if (!applyDeterministicDone && (await tryApplyButton(page, logger))) {
        applyDeterministicDone = true;
      }
      if (await tryFormFill(page, context, didDirectFill)) {
        didDirectFill = true;
      }
      await Promise.race([
        page.waitForLoadState("domcontentloaded"),
        page.waitForTimeout(2000)
      ]).catch(() => undefined);
      continue;
    }

    if (!applyDeterministicDone && (await tryApplyButton(page, logger))) {
      applyDeterministicDone = true;
      await Promise.race([
        page.waitForLoadState("networkidle"),
        page.waitForTimeout(SHORT_SETTLE_MS)
      ]).catch(() => undefined);
      continue;
    }

    if (!didDirectFill && (await countInteractableFormFields(page)) > 0) {
      logger.info("Form detected → entering forced fill mode");
      await fillFormDirectly(page, context);
      didDirectFill = true;
      await Promise.race([
        page.waitForLoadState("networkidle"),
        page.waitForTimeout(SHORT_SETTLE_MS)
      ]).catch(() => undefined);
      continue;
    }

    const builder = new ContextBuilder(candidate.resumeJson, config.qaPairs);
    const prompt = builder.buildAutonomousPrompt(stateStr, jobDescription, history);

    const response = await llmProvider.generateAnswer(prompt);
    let decision: Action;

    try {
      const jsonMatch = response.match(/\{[\s\S]*\}/);
      decision = JSON.parse(jsonMatch ? jsonMatch[0] : response);
    } catch (err) {
      logger.error(`Decision parse error: ${response}`);
      logger.info("No LLM action → trying fallbacks");
      await tryApplyButton(page, logger);
      if (await tryFormFill(page, context, didDirectFill)) {
        didDirectFill = true;
      }
      await Promise.race([
        page.waitForLoadState("domcontentloaded"),
        page.waitForTimeout(2000)
      ]).catch(() => undefined);
      continue;
    }

    const decisionText = (decision.target?.text || decision.target?.label || "").toLowerCase();
    if (
      !applyDeterministicDone &&
      decision.action === "click" &&
      decisionText.includes("save") &&
      (await hasVisibleApplyControl(page))
    ) {
      logger.warn("LLM suggested Save while Apply is visible. Forcing Apply instead.");
      if (await tryApplyButton(page, logger)) {
        applyDeterministicDone = true;
        await page.waitForTimeout(SHORT_SETTLE_MS);
        continue;
      }
    }

    if (decision.action === "click" && isInvalidLLMClick(decision)) {
      logger.warn(`Blocked invalid action: ${decision.target?.text || decision.target?.label || "unknown"}`);
      history.push(`BLOCKED:${decision.action}:${decisionText || "unknown"}`);
      continue;
    }

    if (decision.action === "click") {
      const allowed = [
        "submit",
        "next",
        "continue",
        "review",
        "finish",
        "sign in",
        "sign-in",
        "log in",
        "login"
      ];
      const isAllowedClick = allowed.some((w) => decisionText.includes(w));
      if (!isAllowedClick) {
        logger.warn(`Blocked non-form LLM click: ${decision.target?.text || decision.target?.label || "unknown"}`);
        history.push(`BLOCKED:${decision.action}:${decisionText || "unknown"}`);
        continue;
      }
    }

    const validation = validateAction(decision, pageState, history);
    if (!validation.valid) {
      logger.warn(`Action Invalid: ${validation.reason}`);
      const targetStr = decision.target ? (decision.target.label || decision.target.text || "unknown") : "none";
      history.push(`INVALID:${decision.action}:${targetStr}`);
      logger.info("No valid LLM action → trying fallbacks");
      await tryApplyButton(page, logger);
      if (!didDirectFill && (await countInteractableFormFields(page)) > 0) {
        await fillFormDirectly(page, context);
        didDirectFill = true;
      }
      await Promise.race([
        page.waitForLoadState("domcontentloaded"),
        page.waitForTimeout(2000)
      ]).catch(() => undefined);
      continue;
    }

    if (decision.action === "skip") {
      logger.info(`Step ${step + 1}: SKIPPING - ${decision.reason}`);
      logger.info("Skip from LLM → trying fallbacks");
      await tryApplyButton(page, logger);
      if (!didDirectFill && (await countInteractableFormFields(page)) > 0) {
        await fillFormDirectly(page, context);
        didDirectFill = true;
      }
      await Promise.race([
        page.waitForLoadState("domcontentloaded"),
        page.waitForTimeout(2000)
      ]).catch(() => undefined);
      continue;
    }

    const logTarget = decision.target
      ? (decision.target.label || decision.target.text || decision.target.placeholder || "element")
      : "unknown";
    logger.info(`Step ${step + 1}: ${decision.action.toUpperCase()} on "${logTarget}" - ${decision.reason}`);

    let actionFound = true;
    try {
      await executeAction(page, decision, context, pageState);
      const actionSignature = `${decision.action}:${JSON.stringify(decision.target)}:${decision.value || ""}`;
      history.push(actionSignature);

      await Promise.race([
        page.waitForLoadState("domcontentloaded"),
        page.waitForTimeout(2000)
      ]).catch(() => undefined);
    } catch (err) {
      actionFound = false;
      logger.error(`Execution failed: ${(err as Error).message}`);
      const targetStr = decision.target ? (decision.target.label || decision.target.text || "unknown") : "none";
      history.push(`FAIL:${decision.action}:${targetStr}`);
      await Promise.race([
        page.waitForLoadState("domcontentloaded"),
        page.waitForTimeout(2000)
      ]).catch(() => undefined);
    }

    if (!actionFound) {
      logger.info("No LLM action → trying fallback");
      await tryApplyButton(page, logger);
      if (!didDirectFill && (await countInteractableFormFields(page)) > 0) {
        await fillFormDirectly(page, context);
        didDirectFill = true;
      }
    }

    if (decision.action === "submit") {
      await Promise.race([
        page.waitForLoadState("domcontentloaded"),
        page.waitForTimeout(2000)
      ]).catch(() => undefined);
      if (await verifyApplicationSubmitted(page)) {
        return true;
      }
    }
  }

  if (!(await verifyApplicationSubmitted(page))) {
    throw new Error("Application not completed");
  }
  return true;
}

async function capturePageState(page: Page) {
  const allElements: any[] = [];
  let globalIndex = 0;

  for (const frame of page.frames()) {
    try {
      if (frame.isDetached()) continue;

      const frameState = await frame.evaluate(() => {
        const selector = "input:not([type='hidden']), textarea, select, button, [role='button'], [role='checkbox'], [role='radio']";
        const elements = Array.from(document.querySelectorAll(selector));
        const results = [];

        for (let i = 0; i < elements.length; i++) {
          const el = elements[i] as HTMLElement;
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          const isVisible = rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";

          if (!isVisible) continue;

          let label = "";
          if (el instanceof HTMLInputElement && el.labels && el.labels.length > 0) {
            label = el.labels[0].innerText;
          } else {
            const parentLabel = el.closest("label");
            if (parentLabel) {
              label = parentLabel.innerText;
            } else {
              const container = el.closest(".form-group, .form-field, .field, .field-wrapper, .wd-Field, .question");
              label = (container?.querySelector("label, .label, .field-label, .control-label, [data-automation-id='formLabel']") as HTMLElement)?.innerText || "";
              if (!label && container) {
                label = Array.from(container.childNodes)
                  .find(n => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())?.textContent?.trim() || "";
              }
            }
          }

          // 4. Capture key attributes
          results.push({
            tag: el.tagName,
            type: (el as HTMLInputElement).type || "",
            label: label.trim().slice(0, 100),
            name: (el as HTMLInputElement).name || "",
            placeholder: (el as HTMLInputElement).placeholder || "",
            value: (el as HTMLInputElement).value || (el as HTMLSelectElement).selectedOptions?.[0]?.text || "",
            required:
              (el as HTMLInputElement).required ||
              el.getAttribute("required") !== null ||
              el.getAttribute("aria-required") === "true" ||
              el.getAttribute("data-required") === "true",
            ariaLabel: el.getAttribute("aria-label") || "",
            textContent: el.textContent?.trim().slice(0, 50) || "",
            visible: true,
            enabled: !(el as HTMLButtonElement).disabled,
            options: el.tagName === "SELECT" ? Array.from((el as HTMLSelectElement).options).map(o => o.text) : []
          });
        }
        return results;
      });

      for (const item of frameState) {
        allElements.push({
          ...item,
          index: globalIndex++,
          frameUrl: frame.url()
        });
      }
    } catch {
      // Silently ignore cross-origin frame access issues
    }
  }
  return allElements;
}

async function executeAction(page: Page, action: Action, context: ApplicationContext, pageState: any[]) {
  let target: Locator | null = null;
  let targetFrame: Page | any = page;

  if (!action.target && action.action !== "skip") throw new Error("No target provided for action.");

  // Resolve across all frames
  if (action.target) {
    target = await findElement(page, action.target);
    if (!target) {
      for (const frame of page.frames()) {
        target = await findElement(frame, action.target);
        if (target) {
          targetFrame = frame;
          break;
        }
      }
    }
  }

  if (!target && action.action !== "skip") {
    throw new Error(`Element not found for target: ${JSON.stringify(action.target)}`);
  }

  if (target) {
    await performInteraction(targetFrame, target, action, context);
  }
}

async function findElement(scope: Page | any, target: any): Promise<Locator | null> {
  const { text, label, placeholder } = target;
  let locator: Locator;

  if (text) {
    locator = scope.locator(`text="${text}"`).first();
  } else if (label) {
    locator = scope.getByLabel(label).first();
  } else if (placeholder) {
    locator = scope.getByPlaceholder(placeholder).first();
  } else {
    return null;
  }

  if (await locator.isVisible().catch(() => false)) {
    return locator;
  }
  return null;
}


async function performInteraction(page: Page, locator: Locator, action: Action, context: ApplicationContext) {
  if (!(await locator.count().catch(() => 0))) {
    const targetStr = action.target ? JSON.stringify(action.target) : "unknown";
    throw new Error(`Element for ${targetStr} not found or no longer attached.`);
  }

  if (!(await locator.isVisible())) throw new Error("Element is not visible.");
  if (!(await locator.isEnabled())) throw new Error("Element is not enabled.");

  await locator.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => undefined);

  switch (action.action) {
    case "fill":
      const typeAttr = await locator.getAttribute("type").catch(() => "");
      if (typeAttr === "file") {
        await locator.setInputFiles(context.candidate.resumePdfPath).catch(() => undefined);
      } else {
        await locator.fill("");
        await locator.type(action.value || "", { delay: 20 });
      }
      break;
    case "select":
      await locator.selectOption({ label: action.value }).catch(() => locator.selectOption(action.value || "").catch(() => undefined));
      break;
    case "click":
    case "submit":
      await locator.click({ force: true, timeout: 8000 }).catch(() => locator.click({ timeout: 5000 }));
      break;
  }
}

function validateAction(action: Action, pageState: any[], history: string[]): { valid: boolean; reason?: string } {
  // Deduplication
  const actionSignature = `${action.action}:${JSON.stringify(action.target)}:${action.value || ""}`;
  if (history.includes(actionSignature)) {
    return { valid: false, reason: "Repeated action detected. Skipping to avoid loops." };
  }

  // Submission Guard
  if (action.action === "submit") {
    const emptyRequired = hasEmptyRequiredFields(pageState);
    if (emptyRequired.length > 0) {
      return {
        valid: false,
        reason: `Cannot submit yet. Required fields are empty: ${emptyRequired.map(f => f.label || f.name).join(", ")}`
      };
    }
  }

  return { valid: true };
}

function hasEmptyRequiredFields(pageState: any[]): any[] {
  return pageState.filter(el => {
    // Only block submit for explicitly required controls.
    const labelText = (el.label || "").toLowerCase();
    const ariaLabel = (el.ariaLabel || "").toLowerCase();
    const hasRequiredMarker = /\*/.test(labelText) || /\brequired\b/.test(labelText) || /\brequired\b/.test(ariaLabel);
    const isRequired = Boolean(el.required || hasRequiredMarker);
    const isEmpty = !el.value || el.value.trim() === "";
    // Only check inputs/selects, not buttons
    const isInput = ["INPUT", "TEXTAREA", "SELECT"].includes(el.tag);
    const type = (el.type || "").toLowerCase();
    const optionalByType = ["checkbox", "radio", "hidden", "button", "submit"].includes(type);
    return isRequired && isEmpty && isInput && !optionalByType;
  });
}

function detectPlatform(url: string): string {
  if (url.includes("linkedin.com")) return "linkedin";
  if (url.includes("workday")) return "workday";
  if (url.includes("greenhouse.io")) return "greenhouse";
  if (url.includes("lever.co")) return "lever";
  return "generic";
}

async function handleLinkedInLogin(page: Page, context: ApplicationContext): Promise<void> {
  const logger = context.logger;
  const loginDetected = await page.locator('input[name="session_key"], #username').first().isVisible().catch(() => false);

  if (loginDetected) {
    logger.info("LinkedIn login required");
    const email = context.secrets.linkedInEmail;
    const password = context.secrets.linkedInPassword;

    if (!email || !password) {
      logger.warn("LinkedIn credentials missing. Skipping login.");
      return;
    }

    await page.locator('input[name="session_key"], #username').first().fill(email);
    await page.locator('input[name="session_password"], #password').first().fill(password);
    await page.locator('button[type="submit"], button:has-text("Sign in")').first().click();

    await page.waitForLoadState("networkidle").catch(() => undefined);
    await page.waitForTimeout(3000);
  }
}

async function handleWorkdayApplyOptions(page: Page, logger: Logger): Promise<void> {
  const autofill = page.locator('text=Autofill with resume, button:has-text("Autofill with Resume")').first();
  const manual = page.locator('text=Apply manually, button:has-text("Apply Manually")').first();

  if (await autofill.isVisible().catch(() => false)) {
    logger.info("Workday: Selecting 'Autofill with Resume'");
    await autofill.click({ force: true });
    await page.waitForLoadState("networkidle").catch(() => undefined);
    await page.waitForTimeout(3000);
    return;
  }

  if (await manual.isVisible().catch(() => false)) {
    logger.info("Workday: Selecting 'Apply Manually'");
    await manual.click({ force: true });
    await page.waitForLoadState("networkidle").catch(() => undefined);
    await page.waitForTimeout(3000);
    return;
  }
}

async function resolveAutonomousLeadershipAction(
  page: Page,
  context: ApplicationContext,
  jobDescription: string
): Promise<string> {
  const pageState = await capturePageState(page);
  const snapshot = JSON.stringify(pageState.slice(0, 40));
  const builder = new ContextBuilder(context.candidate.resumeJson, context.config.qaPairs);
  const built = builder.build(`SYSTEM STUCK. UI:\n${snapshot}`, jobDescription, [], "leadership");

  try {
    const response = await context.llmProvider.generateAnswer(built.prompt);
    const actionMatch = response.match(/ACTION:\s*(\w+(:[\w\s]+)?)/i);
    return actionMatch ? actionMatch[1].toUpperCase() : "WAIT";
  } catch { return "WAIT"; }
}

async function scrollHumanLikeAndSearch(page: Page, scraper: Scraper): Promise<Locator | null> {
  for (let i = 0; i < 15; i++) {
    const button = await scraper.findApplyButton(page.locator("body"));
    if (button && await button.isVisible().catch(() => false)) return button;
    await page.evaluate(() => window.scrollBy({ top: 250, behavior: "smooth" })).catch(() => undefined);
    await page.waitForTimeout(800 + Math.random() * 400);
  }
  return null;
}
