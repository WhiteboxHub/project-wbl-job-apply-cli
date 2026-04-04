import type { BrowserContext, Locator, Page } from "playwright";
import inquirer from "inquirer";
import type { AnalyticsClient } from "../api/analyticsClient";
import type { CandidateAssets, JobCliConfig, QAPair, StuckHandling } from "../config/types";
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
  "identity.ethnicity": ["ethnicity", "race", "ethnic", "racial", "race/ethnicity"],
  "identity.veteranStatus": ["veteran", "military", "protected veteran", "veteran status"],
  "identity.disabilityStatus": ["disability", "handicap", "voluntary self-identification"],
  "identity.sponsorshipRequired": ["sponsorship", "sponsor", "visa", "need sponsorship", "require sponsorship"],
  "identity.authorizedToWork": ["authorized to work", "legally authorized", "work authorization", "eligible to work"],
  "identity.relocationOpen": ["open to relocation", "willing to relocate", "relocate"],
  "availability.startDate": ["start date", "availability", "soonest start", "available to start"],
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
      await page.goto(jobUrl, {
        waitUntil: "load",
        timeout: 60000
      });
    }

    // Mandatory stability pause for complex UIs
    await page.waitForTimeout(3000);

    // Clear any periodic overlays (GDPR, Cookies, etc.)
    await dismissOverlays(page, context.logger);
    const scraper = new Scraper(page);

    // 1. Initial human-like pause after navigation
    await waitHumanPause(page, 1500, 3000);

    // 2. Search for form/fields or apply button immediately
    let hasDirectForm = await scraper.hasApplicationFields(page.locator("body"));
    let applyButton = applyButtonLocator || (await scraper.findApplyButton(page.locator("body")));

    // 3. If not found, scroll then search again (as requested by user)
    if (!hasDirectForm && !applyButton) {
      logger.info("Apply button or form not found at top of page. Scrolling to search...");
      await scrollPage(page);

      // Re-search after scrolling
      hasDirectForm = await scraper.hasApplicationFields(page.locator("body"));
      applyButton = await scraper.findApplyButton(page.locator("body"));
    }

    if (hasDirectForm) {
      logger.info("Direct application form detected.");
    } else if (applyButton) {
      logger.info("Found apply button, opening application form.");
      await openApplicationForm(applyButton, page);
      // Wait for any modal/animation
      await waitHumanPause(page, 1200, 2500);
    } else {
      throw new Error("Could not find an 'Apply' button or direct form after searching and scrolling.");
    }

    await fillApplicationForm(
      page,
      context.candidate,
      context.config.qaPairs,
      context.llmProvider,
      logger,
      jobDescription,
      context.config.automation.stuckHandling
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
  try {
    // Try regular click first, with a shorter timeout to detect blockers
    await applyButton.click({ timeout: 10000 });
  } catch (error) {
    // If blocked or times out, try a forced click (helps with GDPR overlays/transparent divs)
    await applyButton.click({ force: true }).catch(() => undefined);
  }

  // Be patient: Wait for new fields or navigation
  await Promise.race([
    page.waitForSelector("input, select, textarea, [role='dialog']", { state: "visible", timeout: 15000 }),
    page.waitForLoadState("networkidle", { timeout: 15000 })
  ]).catch(() => undefined);

  await page.waitForTimeout(2500);
}

function canPromptStuck(stuckHandling: StuckHandling): boolean {
  return stuckHandling === "interactive" && Boolean(process.stdin.isTTY);
}

async function fillApplicationForm(
  page: Page,
  candidate: CandidateAssets,
  qaPairs: QAPair[],
  llmProvider: LLMProvider,
  logger: Logger,
  jobDescription: string,
  stuckHandling: StuckHandling
): Promise<void> {
  const scraper = new Scraper(page);
  const maxAttempts = canPromptStuck(stuckHandling) ? 2 : 1;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const visitedFingerprints = new Set<string>();

    for (let step = 0; step < 10; step += 1) {
      const root = await scraper.getActiveFormRoot();
      const fields = await scraper.getFormFields(root);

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
          jobDescription,
          stuckHandling
        );
        visitedFingerprints.add(fingerprint);

        await page.waitForTimeout(1000);
      }

      const submitButton = await scraper.findNavigationButton(root, [
        "submit",
        "apply",
        "finish",
        "complete",
        "send"
      ]);
      if (submitButton) {
        await runTask("Submitting application", async () => {
          await waitHumanPause(page, 500, 1000);
          await Promise.all([
            page.waitForLoadState("networkidle", { timeout: 30000 }).catch(() => undefined),
            submitButton.click()
          ]);
        }, "Application submitted");
        return;
      }

      const nextButton = await scraper.findNavigationButton(root, [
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
      await Promise.all([
        page.waitForLoadState("networkidle", { timeout: 30000 }).catch(() => undefined),
        nextButton.click()
      ]);
      await page.waitForTimeout(2000);
    }

    if (attempt + 1 < maxAttempts) {
      logger.warn("Automation has not reached submit yet. Adjust the form in the browser if needed.");
      await inquirer.prompt([
        {
          type: "input",
          name: "_continue",
          message: "Press Enter to run another detection pass..."
        }
      ]);
    }
  }

  logger.error("[STUCK] Application flow did not reach a submit action within the step limit.");
  throw new Error("Application flow did not reach a submit action within the step limit.");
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
  jobDescription: string,
  stuckHandling: StuckHandling
): Promise<void> {
  for (const field of fields) {
    if (field.type === "file") continue;
    if (!field.label && !field.name) continue;

    if (await isFilled(field.locator, field.tagName)) continue;

    const answer = await resolveAnswer(
      field,
      qaPairs,
      candidate.resumeJson,
      llmProvider,
      logger,
      jobDescription,
      stuckHandling
    );
    if (!answer) continue;

    logger.verbose(`Filling "${field.label || field.name}"...`);

    if (field.tagName === "select") {
      await fillSelect(field.locator, answer);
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
    return node.parentElement?.textContent || node.textContent || "";
  })).toLowerCase();

  const normalizedAnswer = answer.toLowerCase();

  // Explicitly handle "Privacy", "GDPR", "Terms" for checkboxes
  const isConsentField = label.includes("privacy") ||
    label.includes("gdpr") ||
    label.includes("terms") ||
    label.includes("policy") ||
    label.includes("condition") ||
    label.includes("consent");

  if (
    isConsentField ||
    label.includes(normalizedAnswer)
  ) {
    if (!(await locator.isChecked())) {
      // Use force click if obstructed by overlays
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
  jobDescription: string,
  stuckHandling: StuckHandling
): Promise<string> {
  const question = field.label || field.name;
  const contextBuilder = new ContextBuilder(resumeJson, qaPairs);
  const builtContext = contextBuilder.build(question, jobDescription);
  if (builtContext.exactQaAnswer) return builtContext.exactQaAnswer;

  const resumeValue = lookupResumeValue(field, resumeJson);
  const prompt = resumeValue
    ? `${builtContext.prompt}\n\nLikely relevant resume field value: ${resumeValue}`
    : builtContext.prompt;

  return await runTask("Generating AI answer", async () => {
    try {
      const answer = await llmProvider.generateAnswer(prompt);
      return validateNoHallucinatedSkills(question, answer, resumeJson, logger);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (canPromptStuck(stuckHandling)) {
        logger.warn(`Could not generate an answer automatically (${msg})`);
        const { manualAnswer } = await inquirer.prompt<{ manualAnswer: string }>([
          {
            type: "input",
            name: "manualAnswer",
            message: `Your answer for: "${question}" (leave blank to skip this field):`
          }
        ]);
        const trimmed = manualAnswer?.trim() ?? "";
        if (!trimmed) {
          return "";
        }
        return validateNoHallucinatedSkills(question, trimmed, resumeJson, logger);
      }
      logger.error(`[STUCK] Language model error for field "${question}": ${msg}`);
      throw error;
    }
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

    if (nText.includes(normalizedAnswer) || normalizedAnswer.includes(nText) || (value && normalizedAnswer.includes(nValue))) {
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

function extractKnownSkillTerms(answer: string): string[] {
  const matches = answer.match(/\b(JavaScript|TypeScript|Node\.js|Node|React|Angular|Vue|Python|Java|C\+\+|C#|Go|Ruby|PHP|SQL|PostgreSQL|MySQL|MongoDB|Docker|Kubernetes|AWS|Azure|GCP|Playwright|Selenium|REST|GraphQL|Git|Linux|HTML|CSS)\b/gi);
  return Array.from(new Set(matches ?? []));
}
