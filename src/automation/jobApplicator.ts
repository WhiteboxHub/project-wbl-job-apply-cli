import type { BrowserContext, Locator, Page } from "playwright";
import type { AnalyticsClient } from "../api/analyticsClient";
import type { CandidateAssets, JobCliConfig, QAPair, SecretsConfig } from "../config/types";
import { ContextBuilder } from "../llm/contextBuilder";
import type { LLMProvider } from "../llm/interface";
import type { Logger } from "../utils/logger";
import { runTask } from "../utils/spinner";
import { typeHumanLike, waitHumanPause } from "./humanLike";
import { normalizeText, Scraper, type FieldSnapshot } from "./scraper";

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

const FIELD_MAPPING: Record<string, string[]> = {
  "identity.firstName": ["first_name", "first name", "fname", "given name"],
  "identity.lastName": ["last_name", "last name", "lname", "surname", "family name"],
  "identity.fullName": ["name", "fullname", "full_name", "applicant name"],
  "contact.email": ["email", "e-mail", "mail", "email address"],
  "contact.phone": ["phone", "tel", "mobile", "cell", "contact", "phone number"],
  "contact.linkedin": ["linkedin", "linkedin url", "linkedin profile"],
  "contact.github": ["github", "github profile", "github url"],
  "contact.portfolio": ["website", "url", "portfolio", "link", "personal website"],
  "contact.address": ["address", "street", "address line 1"],
  "contact.city": ["city", "town", "location"],
  "contact.state": ["state", "province", "region"],
  "contact.zip": ["zip", "postal", "code", "zip code"],
  "identity.gender": ["gender", "sex", "gender identity"],
  "identity.ethnicity": ["ethnicity", "race", "ethnic", "racial", "race/ethnicity", "identify as"],
  "identity.veteranStatus": ["veteran", "military", "protected veteran", "veteran status", "armed forces"],
  "identity.disabilityStatus": ["disability", "handicap", "voluntary self-identification", "physical or mental"],
  "identity.sponsorshipRequired": ["sponsorship", "sponsor", "visa", "need sponsorship", "require sponsorship", "future sponsorship"],
  "identity.authorizedToWork": ["authorized to work", "legally authorized", "work authorization", "eligible to work", "right to work"],
  "identity.relocationOpen": ["open to relocation", "willing to relocate", "relocate", "commute"],
  "availability.startDate": ["start date", "availability", "soonest start", "available to start"],
  "legal.felony": ["felony", "convicted", "criminal record", "crime"],
  "legal.backgroundCheck": ["background check", "verify", "consent to search"],
};

export async function applyToJob(
  jobUrl: string,
  context: ApplicationContext,
  jobTitle = "Direct Application",
  jobDescription = "",
  applyButtonLocator?: Locator
): Promise<JobApplicationResult> {
  const page = await context.browserContext.newPage();
  const logger = context.logger;

  try {
    logger.info(`Opening job in new tab: ${jobUrl}`);
    if (jobUrl !== "dashboard_click") {
      let navigated = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await page.bringToFront();
          await page.goto(jobUrl, {
            waitUntil: "load",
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

    // 1b. LinkedIn specific login/overlay handling
    if (jobUrl.includes("linkedin.com")) {
      await handleLinkedInLogin(page, context);

      // Post-auth check: If we're still on a login/join page, try one more time or fail
      if (page.url().includes("linkedin.com/login") || page.url().includes("linkedin.com/signup")) {
        context.logger.info("Retrying LinkedIn detection...");
        await handleLinkedInLogin(page, context);
      }
    }

    // Mandatory stability pause for complex UIs
    await page.waitForTimeout(3000);

    // Clear any periodic overlays (GDPR, Cookies, etc.)
    await dismissOverlays(page, context.logger);
    const scraper = new Scraper(page);

    // 1. Check for application tabs early (Ashby/SandboxAQ style)
    // This ensures we switch to the "Application" view before any field detection
    const initialTab = await scraper.findApplicationTab();
    if (initialTab) {
      logger.info("Application tab detected, switching view...");
      await initialTab.click({ force: true });
      await page.waitForTimeout(2000);
    }

    // 2. Initial human-like pause after navigation
    await waitHumanPause(page, 1500, 3000);

    // 2. Priority: Find and click "Apply" button with slow scroll
    let applyButton = applyButtonLocator || (await scrollHumanLikeAndSearch(page, scraper));

    if (applyButton) {
      context.logger.info("Found apply button, opening application form.");
      await openApplicationForm(applyButton, page);

      // Wait for any network-based form rendering
      await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => undefined);
      await waitHumanPause(page, 1500, 3000);
    } else {
      // LLM Leadership: Try to find a path forward if stuck
      const action = await resolveAutonomousLeadershipAction(page, context, jobDescription);
      if (action.startsWith("CLICK_BUTTON:")) {
        const btnName = action.split(":")[1];
        let clicked = false;
        for (const frame of page.frames()) {
          const btn = frame.locator(`button:has-text("${btnName}"), a:has-text("${btnName}")`).first();
          if (await btn.isVisible().catch(() => false)) {
            logger.info(`LLM Leadership: Clicking "${btnName}" to advance.`);
            await btn.click({ force: true });
            await page.waitForTimeout(4000);
            clicked = true;
            break;
          }
        }
        if (!clicked) logger.warn(`LLM Leadership: Could not find button "${btnName}" in any frame.`);
      }
    }

    // 3. Check for direct application form or multi-step progression
    if (await scraper.hasApplicationFields()) {
      context.logger.info("Application form detected.");
    } else {
      // Final attempt to find fields after leadership action
      if (!(await scraper.hasApplicationFields())) {
        throw new Error("Could not find an application form after leadership intervention.");
      }
    }

    await fillApplicationForm(
      page,
      context.candidate,
      context.config.qaPairs,
      context.llmProvider,
      logger,
      jobDescription
    );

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
    await page.close().catch(() => undefined);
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
    // 1. Initial job discovery from the dashboard (ONCE)
    if (!discoveryPage) {
      discoveryPage = await context.browserContext.newPage();
      context.logger.info("Opening dashboard for job discovery...");
      await discoveryPage.goto("https://whitebox-learning.com/user_dashboard", {
        waitUntil: "networkidle",
        timeout: 60000
      });
    } else {
      context.logger.info("Using existing session page for job discovery.");
      // Ensure we are actually on the dashboard if we passed a page
      if (!discoveryPage.url().includes("user_dashboard")) {
        await discoveryPage.goto("https://whitebox-learning.com/user_dashboard", {
          waitUntil: "networkidle",
          timeout: 45000
        });
      }
    }

    const scraper = new Scraper(discoveryPage);

    // 2. Incremental discovery (Scroll and aggregate to handle virtualization)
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

      // Scroll to reveal more rows (virtualization)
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
      try {
        context.logger.info(`--------------------------------------------------`);
        context.logger.info(`[Job ${index + 1}/${total}] Processing: ${job.title}`);

        const result = await applyToJob(
          job.url,
          context,
          job.title,
          job.description
        );
        results.push(result);

        // Human-like pause between jobs
        if (index < total - 1) {
          await waitHumanPause(discoveryPage, 3000, 6000);
        }
      } catch (error) {
        const details = error instanceof Error ? error.message : "Handled loop error.";
        context.logger.error(`Loop error at index ${index}: ${details}`);
        results.push({ jobTitle: job.title, status: "failure", details });
      }
    }

    return results;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Fatal error in applyToJobs.";
    context.logger.error(`Fatal error in application loop: ${message}`);
    return [];
  } finally {
    // Only close if we created it ourselves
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
    // 1. Try scrolling the AG Grid container if it exists (virtualization)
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

    // 2. Fallback to window scrolling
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
    // 1. Check for application tabs (Ashby/SandboxAQ style)
    const appTab = await scraper.findApplicationTab();
    if (appTab) {
      await appTab.click({ force: true });
      await page.waitForTimeout(2000);
    }

    // 2. Try regular click on the primary apply button
    await applyButton.click({ timeout: 10000 });
  } catch (error) {
    // If blocked or times out, try a forced click
    await applyButton.click({ force: true }).catch(() => undefined);
  }

  // 3. Be patient: Wait for new fields or navigation
  await Promise.race([
    page.waitForSelector("input, select, textarea, [role='dialog']", { state: "visible", timeout: 15000 }),
    page.waitForLoadState("networkidle", { timeout: 15000 })
  ]).catch(() => undefined);

  // 4. Secondary tab check after click (some modals have their own tabs)
  const modalTab = await scraper.findApplicationTab();
  if (modalTab) {
    await modalTab.click({ force: true }).catch(() => undefined);
    await page.waitForTimeout(1000);
  }

  await page.waitForTimeout(2500);
}

async function fillApplicationForm(
  page: Page,
  candidate: CandidateAssets,
  qaPairs: QAPair[],
  llmProvider: LLMProvider,
  logger: Logger,
  jobDescription: string
): Promise<void> {
  const scraper = new Scraper(page);
  const visitedFingerprints = new Set<string>();

  for (let step = 0; step < 10; step += 1) {
    let fields: FieldSnapshot[] = [];
    let root: Locator | undefined;

    // Retry loop for field discovery to handle transient DOM updates
    for (let retry = 0; retry < 3; retry++) {
      try {
        root = (await scraper.getActiveFormRoot()) || page.locator("body");
        fields = await scraper.getFormFields(root);
        if (fields.length > 0) break;
      } catch (err) {
        if (retry === 2) throw err;
        await page.waitForTimeout(1000);
      }
    }

    if (fields.length === 0) {
      logger.verbose("No fields detected in the current view.");
    }

    const fingerprint = fields.map((field) => `${field.name}:${field.normalizedLabel}`).join("|");

    if (fields.length > 0 && !visitedFingerprints.has(fingerprint)) {
      await uploadResumeFiles(fields, candidate.resumePdfPath);
      await fillVisibleFields(
        page,
        fields,
        candidate,
        qaPairs,
        llmProvider,
        logger,
        jobDescription
      );
      visitedFingerprints.add(fingerprint);

      // Short pause for potential dynamic shifts after filling
      await page.waitForTimeout(1000);

      // Re-scan fields to ensure everything stayed stable
      fields = await scraper.getFormFields(root);
    }

    const currentRoot = root || page.locator("body");
    const submitButton = await scraper.findNavigationButton(currentRoot, [
      "submit",
      "apply",
      "finish",
      "complete",
      "send"
    ]);

    if (submitButton) {
      // PRE-SUBMISSION GUARD: Check if any fields remain unfilled
      const unfilled = fields.filter(f => !visitedFingerprints.has(`${f.name}:${f.normalizedLabel}`));
      if (unfilled.length > 0) {
        logger.verbose(`Found ${unfilled.length} unfilled fields before submit, prioritizing them.`);
        await fillVisibleFields(page, unfilled, candidate, qaPairs, llmProvider, logger, jobDescription);
        await page.waitForTimeout(1000);
      }

      await runTask("Submitting application", async () => {
        await waitHumanPause(page, 500, 1000);
        await Promise.all([
          page.waitForNavigation({ waitUntil: "load", timeout: 30000 }).catch(() => undefined),
          page.waitForSelector("text=thank you, text=submitted, text=success, .success-message", { timeout: 10000 }).catch(() => undefined),
          submitButton.click({ force: true })
        ]);
      });

      logger.success("Application submission triggered.");
      await page.waitForTimeout(3000);
      return;
    }

    const nextButton = await scraper.findNavigationButton(currentRoot, [
      "next",
      "continue",
      "save and continue",
      "review",
      "proceed"
    ]);
    if (!nextButton) {
      break;
    }

    logger.verbose(`Detected multi-step form, advancing to next step (${step + 1}).`);
    await waitHumanPause(page, 800, 1500);

    // Explicitly check for submission again before clicking next
    const finalSubmit = await scraper.findNavigationButton(currentRoot, ["submit", "finish"]);
    const buttonToClick = finalSubmit || nextButton;

    await Promise.all([
      page.waitForNavigation({ waitUntil: "load", timeout: 30000 }).catch(() => undefined),
      buttonToClick.click({ force: true })
    ]);

    await page.waitForTimeout(3000);
  }

  // If we reach here, check one last time for success signal
  const isSuccess = await page.evaluate(() => {
    const text = document.body?.innerText?.toLowerCase() || "";
    return text.includes("thank you") ||
      text.includes("submitted") ||
      text.includes("success") ||
      text.includes("application received");
  }).catch(() => false);

  if (!isSuccess) {
    throw new Error("Application flow did not reach a clear submit action or success page.");
  }
}

async function uploadResumeFiles(fields: FieldSnapshot[], resumePdfPath: string): Promise<void> {
  for (const field of fields) {
    if (field.type === "file") {
      await field.locator.setInputFiles(resumePdfPath).catch(() => undefined);
    }
  }
}

async function fillVisibleFields(
  page: Page,
  fields: FieldSnapshot[],
  candidate: CandidateAssets,
  qaPairs: QAPair[],
  llmProvider: LLMProvider,
  logger: Logger,
  jobDescription: string
): Promise<void> {
  for (const field of fields) {
    if (field.type === "file") continue;
    if (!field.label && !field.name) continue;

    // Safety: Skip any field that looks like a password or login field
    const fieldId = (field.label || field.name || "").toLowerCase();
    if (fieldId.includes("password") || fieldId.includes("sign up") || fieldId.includes("join")) continue;

    if (await isFilled(field.locator, field.tagName)) continue;

    const answer = await resolveAnswer(
      field,
      qaPairs,
      candidate.resumeJson,
      llmProvider,
      logger,
      jobDescription
    );
    if (!answer) continue;

    logger.verbose(`Filling "${field.label || field.name}"...`);

    if (field.tagName === "select") {
      await fillSelect(field.locator, answer);
    } else if (field.type === "binary" || field.tagName === "button-group") {
      await handleBinaryButtons(field.locator, answer, page);
    } else if (field.type === "radio" || field.type === "checkbox") {
      await handleRadioCheckbox(field.locator, answer, page);
    } else {
      await typeHumanLike(page, field.locator, answer);
    }

    await waitHumanPause(page, 100, 300);
  }
}

async function handleRadioCheckbox(locator: Locator, answer: string, page: Page): Promise<void> {
  const label = (await locator.evaluate((node) => {
    const parent = node.parentElement;
    return parent?.textContent || node.textContent || "";
  })).toLowerCase();

  const normalizedAnswer = answer.toLowerCase();

  // High-priority binary mapping
  const isPositive = normalizedAnswer.includes("yes") || normalizedAnswer.includes("agree") || normalizedAnswer.includes("accept");
  const isNegative = normalizedAnswer.includes("no") || normalizedAnswer.includes("disagree") || normalizedAnswer.includes("decline");

  const labelIsPositive = label.includes("yes") || label.includes("agree") || label.includes("accept");
  const labelIsNegative = label.includes("no") || label.includes("disagree") || label.includes("decline");

  // Explicitly handle "Privacy", "GDPR", "Terms" for checkboxes (always accept)
  const isConsentField = label.includes("privacy") ||
    label.includes("gdpr") ||
    label.includes("terms") ||
    label.includes("policy") ||
    label.includes("condition") ||
    label.includes("consent");

  if (isConsentField) {
    if (!(await locator.isChecked())) {
      await locator.click({ force: true }).catch(() => undefined);
    }
    return;
  }

  // Smart matching for Yes/No
  if ((isPositive && labelIsPositive) || (isNegative && labelIsNegative) || label.includes(normalizedAnswer)) {
    if (!(await locator.isChecked())) {
      await locator.click({ force: true }).catch(() => undefined);
    }
  }
}

async function resolveAnswer(
  field: FieldSnapshot,
  qaPairs: QAPair[],
  resumeJson: Record<string, unknown>,
  llmProvider: LLMProvider,
  logger: Logger,
  jobDescription: string
): Promise<string> {
  const question = field.label || field.name;
  const contextBuilder = new ContextBuilder(resumeJson, qaPairs);
  const builtContext = contextBuilder.build(question, jobDescription, field.options);
  if (builtContext.exactQaAnswer) return builtContext.exactQaAnswer;

  const resumeValue = lookupResumeValue(field, resumeJson);
  const prompt = resumeValue
    ? `${builtContext.prompt}\n\nLikely relevant resume field value: ${resumeValue}`
    : builtContext.prompt;

  return await runTask("Generating AI answer", async () => {
    const answer = await llmProvider.generateAnswer(prompt);
    return validateNoHallucinatedSkills(question, answer, resumeJson, logger);
  }, "AI answer generated");
}

function lookupResumeValue(
  field: FieldSnapshot,
  resumeJson: Record<string, unknown>
): string | null {
  const label = field.normalizedLabel;

  for (const [key, patterns] of Object.entries(FIELD_MAPPING)) {
    if (patterns.some((p) => label.includes(p))) {
      const val = getNestedValue(resumeJson, key);
      if (val) return String(val);
    }
  }

  const flattened = flattenObject(resumeJson);
  const labelTokens = buildMatchTokens(field);
  let bestScore = 0;
  let bestValue: string | null = null;

  for (const [key, value] of Object.entries(flattened)) {
    if (typeof value !== "string" || !value.trim()) continue;
    const score = scoreResumeKey(labelTokens, key);
    if (score > bestScore) {
      bestScore = score;
      bestValue = value;
    }
  }

  if (bestScore >= 2 && bestValue) return bestValue;
  return inferCommonFieldValue(field, flattened);
}

function flattenObject(value: Record<string, unknown>, prefix = ""): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, nestedValue] of Object.entries(value)) {
    const nextKey = prefix ? `${prefix}.${key}` : key;
    if (nestedValue && typeof nestedValue === "object" && !Array.isArray(nestedValue)) {
      Object.assign(output, flattenObject(nestedValue as Record<string, unknown>, nextKey));
    } else {
      output[nextKey] = Array.isArray(nestedValue) ? nestedValue.join(", ") : nestedValue;
    }
  }
  return output;
}

function getNestedValue(obj: any, path: string): any {
  return path.split(".").reduce((acc, part) => acc && acc[part], obj);
}

async function isFilled(field: Locator, tagName: string): Promise<boolean> {
  if (tagName === "button-group") {
    // Check for common 'selected' classes or attributes in Ashby/Bedrock
    const count = await field.locator("button.active, button.selected, button[aria-pressed='true'], button.is-selected, .is-selected button").count().catch(() => 0);
    return count > 0;
  }
  const value = await field.inputValue().catch(() => "");
  if (tagName === "select") {
    return Boolean(value && value !== "0" && value.toLowerCase() !== "select");
  }
  return Boolean(value && value.trim());
}

async function fillSelect(field: Locator, answer: string): Promise<void> {
  const options = field.locator("option");
  const count = await options.count();
  const normalizedAnswer = normalizeText(answer);

  for (let index = 0; index < count; index += 1) {
    const option = options.nth(index);
    const text = (await option.textContent())?.trim() ?? "";
    const value = (await option.getAttribute("value"))?.trim() ?? "";
    const nText = normalizeText(text);
    const nValue = normalizeText(value);

    // Prioritize exact/high-confidence matches from LLM
    if (nText === normalizedAnswer || nValue === normalizedAnswer ||
      nText.includes(normalizedAnswer) || normalizedAnswer.includes(nText)) {
      await field.selectOption({ label: text }).catch(() => field.selectOption(value)).catch(() => undefined);
      return;
    }
  }
}

function buildMatchTokens(field: FieldSnapshot): string[] {
  return Array.from(new Set([field.label, field.name, field.normalizedLabel]
    .filter(Boolean)
    .flatMap((v) => normalizeText(v!).split(" "))
    .filter((t) => t.length > 1)));
}

function scoreResumeKey(tokens: string[], key: string): number {
  const normalizedKey = normalizeText(key);
  let score = 0;
  for (const token of tokens) {
    if (normalizedKey.includes(token)) score += token.length > 4 ? 2 : 1;
  }
  return score;
}

function inferCommonFieldValue(field: FieldSnapshot, flattened: Record<string, unknown>): string | null {
  const label = field.normalizedLabel;
  const aliases: Array<[string[], string[]]> = [
    [["first", "name"], ["firstName", "name.first", "basics.firstName"]],
    [["last", "name"], ["lastName", "name.last", "basics.lastName"]],
    [["full", "name"], ["fullName", "name.full", "basics.name"]],
    [["email"], ["email", "basics.email", "contact.email"]],
    [["phone"], ["phone", "basics.phone", "contact.phone"]],
    [["linkedin"], ["linkedin", "basics.linkedin", "profiles.linkedin"]],
    [["github"], ["github", "basics.github", "profiles.github"]],
    [["portfolio"], ["portfolio", "website", "basics.website"]],
    [["website"], ["website", "portfolio", "basics.website"]],
    [["city"], ["city", "location.city", "basics.location.city"]],
    [["state"], ["state", "location.state", "basics.location.state"]],
    [["zip"], ["zip", "postalCode", "location.zip"]],
    [["salary"], ["salary", "expectedSalary"]],
    [["company"], ["company", "currentCompany", "experience.company"]],
    [["school"], ["education.school", "school", "university"]],
    [["degree"], ["degree", "education.degree"]]
  ];

  for (const [requiredTokens, candidateKeys] of aliases) {
    if (requiredTokens.every((t) => label.includes(t))) {
      for (const ck of candidateKeys) {
        const match = Object.entries(flattened).find(([k, v]) => normalizeText(k).includes(normalizeText(ck)) && typeof v === "string");
        if (match) return match[1] as string;
      }
    }
  }
  return null;
}

function validateNoHallucinatedSkills(question: string, answer: string, resumeJson: Record<string, unknown>, logger: Logger): string {
  if (!/\b(skill|technology|tool|stack|experience with|proficient|familiar)\b/.test(normalizeText(question))) {
    return answer;
  }
  const allowed = extractAllowedSkills(resumeJson);
  if (allowed.length === 0) return answer;
  const terms = extractKnownSkillTerms(answer);
  const hallucinated = terms.filter((t) => !allowed.some((a) => normalizeText(a) === normalizeText(t)));

  if (hallucinated.length > 0) {
    logger.warn(`Hallucination detected: ${hallucinated.join(", ")}`);
    return `My experience is grounded in the skills and technologies listed in my resume.`;
  }
  return answer;
}

function extractAllowedSkills(resumeJson: Record<string, unknown>): string[] {
  const flattened = flattenObject(resumeJson);
  const values: string[] = [];
  for (const [k, v] of Object.entries(flattened)) {
    if (/\b(skill|technology|tool|stack|framework|language)\b/i.test(k) && typeof v === "string") {
      values.push(...v.split(/,|;|\||\n/).map((i) => i.trim()).filter(Boolean));
    }
  }
  return Array.from(new Set(values));
}

async function handleBinaryButtons(locator: Locator, answer: string, page: Page): Promise<void> {
  const isYes = answer.toLowerCase().includes("yes") || answer.toLowerCase() === "y";
  const targetText = isYes ? "Yes" : "No";

  const buttons = locator.locator("button");
  const count = await buttons.count();
  for (let i = 0; i < count; i++) {
    const btn = buttons.nth(i);
    const text = await btn.textContent().catch(() => "");
    if (text?.trim().toLowerCase() === targetText.toLowerCase()) {
      await btn.click({ force: true }).catch(() => undefined);
      return;
    }
  }
}

function extractKnownSkillTerms(answer: string): string[] {
  const matches = answer.match(/\b(JavaScript|TypeScript|Node\.js|Node|React|Angular|Vue|Python|Java|C\+\+|C#|Go|Ruby|PHP|SQL|PostgreSQL|MySQL|MongoDB|Docker|Kubernetes|AWS|Azure|GCP|Playwright|Selenium|REST|GraphQL|Git|Linux|HTML|CSS)\b/gi);
  return Array.from(new Set(matches ?? []));
}

async function scrollHumanLikeAndSearch(page: Page, scraper: Scraper): Promise<Locator | null> {
  const logger = (scraper as any).page === page ? undefined : undefined;

  for (let i = 0; i < 20; i++) {
    try {
      await page.bringToFront().catch(() => undefined);
      const button = await scraper.findApplyButton(page.locator("body"));
      if (button && await button.isVisible().catch(() => false)) return button;
    } catch (err) {
      if (err instanceof Error && err.message.includes("attached")) continue;
    }

    // Smooth step-by-step scroll (150px increments)
    await page.evaluate(() => {
      window.scrollBy({ top: 150, behavior: "smooth" });
    }).catch(() => undefined);

    await page.waitForTimeout(600 + Math.random() * 400);
  }
  return null;
}

async function resolveAutonomousLeadershipAction(
  page: Page,
  context: ApplicationContext,
  jobDescription: string
): Promise<string> {
  const snapshots = await Promise.all(page.frames().map(async (frame) => {
    try {
      const interactables = await frame.evaluate(() => {
        const elements = Array.from(document.querySelectorAll("button, a, [role='button'], h1, h2, h3, input[type='submit']"))
          .filter(el => {
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 && window.getComputedStyle(el).visibility !== "hidden";
          });

        return elements.map(el => {
          const text = el.textContent?.trim().slice(0, 50) || (el as HTMLInputElement).value || el.getAttribute("aria-label") || "No label";
          return `[${el.tagName}] "${text}"`;
        });
      });
      return interactables;
    } catch { return []; }
  }));

  const snapshot = snapshots.flat().slice(0, 60).join("\n");

  const builder = new ContextBuilder(context.candidate.resumeJson, context.config.qaPairs);
  const built = builder.build(`CURRENT UI ELEMENTS:\n${snapshot}\n\nWhat is the next best action to start/complete the application? (Exclude newsletters/alerts)`, jobDescription, [], "leadership");

  return await runTask("Autonomous Analysis", async () => {
    const response = await context.llmProvider.generateAnswer(built.prompt);
    const actionMatch = response.match(/ACTION:\s*(\w+(:[\w\s]+)?)/i);
    return actionMatch ? actionMatch[1].toUpperCase() : "WAIT";
  });
}

async function handleLinkedInLogin(page: Page, context: ApplicationContext): Promise<void> {
  if (page.isClosed()) return;
  const logger = context.logger;

  // 1. Detect and click "Sign in with Email" if it's the modal view
  const signInWithEmailSelectors = [".contextual-sign-in-modal__sign-in-with-email-cta", "button:has-text('Sign in with Email')", "a:has-text('Sign in with Email')"];
  for (const selector of signInWithEmailSelectors) {
    const btn = page.locator(selector).first();
    if (await btn.isVisible().catch(() => false)) {
      logger.info(`LinkedIn modal detected via "${selector}". Clicking through...`);
      await btn.click({ force: true }).catch(() => undefined);
      await page.waitForTimeout(2000).catch(() => undefined);
      break;
    }
  }

  if (page.isClosed()) return;

  // 2. Auth Wall Check
  const isLoginPage = page.url().includes("linkedin.com/login") || await page.locator("form[data-id='sign-in-form'], .login__form").isVisible().catch(() => false);
  const isJoinPrompt = page.url().includes("linkedin.com/signup") || await page.locator("h1:has-text('Join LinkedIn'), h2:has-text('Join LinkedIn'), h1:has-text('Sign in to see who you already know')").isVisible().catch(() => false);

  if (isLoginPage || isJoinPrompt) {
    if (!context.secrets.linkedInEmail || !context.secrets.linkedInPassword) {
      logger.warn("LinkedIn login required but no credentials found. Please run 'wbox configure'.");
      return;
    }

    logger.info("LinkedIn authentication required. Attempting auto-login...");

    // REDIRECT: If it's a join wall, move to the real login page for a stable form
    const isJoinWallLiteral = (await page.locator("h1").innerText().catch(() => "")).includes("Join LinkedIn now");
    if (isJoinPrompt || isJoinWallLiteral) {
      logger.info("Join wall detected. Forcing redirect to stable login page...");
      await page.goto("https://www.linkedin.com/login", { waitUntil: "networkidle" }).catch(() => undefined);
    }

    if (page.isClosed()) return;

    // 3. Fill Credentials
    const emailInput = page.locator("#csm-v2_session_key, #username, #session_key, input[name='session_key']").first();
    const passwordInput = page.locator("#csm-v2_session_password, #password, #session_password, input[name='session_password']").first();
    const submitButton = page.locator("button[data-id='sign-in-form__submit-btn'], button[type='submit'], .login__form_action_container button, button:has-text('Sign in')").first();

    if (await emailInput.isVisible().catch(() => false) && await passwordInput.isVisible().catch(() => false)) {
      await typeHumanLike(page, emailInput, context.secrets.linkedInEmail);
      await waitHumanPause(page, 200, 500);
      if (page.isClosed()) return;

      // EXPLICIT typing for password to avoid "Yes" bug
      await passwordInput.focus().catch(() => undefined);
      await passwordInput.fill("").catch(() => undefined); // Clear first
      await typeHumanLike(page, passwordInput, context.secrets.linkedInPassword);

      await waitHumanPause(page, 300, 700);
      if (page.isClosed()) return;
      await submitButton.click({ force: true }).catch(() => undefined);

      // Wait for navigation and verify we've actually cleared the login wall
      await page.waitForTimeout(5000).catch(() => undefined);

      if (page.isClosed()) return;
      const finalUrl = page.url();
      if (finalUrl.includes("login") || finalUrl.includes("signup") || finalUrl.includes("checkpoint")) {
        logger.warn(`LinkedIn login may have failed or hit 2FA. URL: ${finalUrl}`);
      } else {
        logger.info("LinkedIn login appears successful.");
      }
    } else {
      logger.warn("LinkedIn login fields not visible after interaction.");
    }
  }
}
