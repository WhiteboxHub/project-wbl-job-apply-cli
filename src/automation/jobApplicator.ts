import path from "node:path";
import type { Locator, Page } from "playwright";
import type { AnalyticsClient } from "../api/analyticsClient";
import type { CandidateAssets, JobCliConfig, QAPair } from "../config/types";
import type { LLMProvider } from "../llm/interface";
import type { Logger } from "../utils/logger";

export interface JobApplicationResult {
  jobTitle: string;
  status: "success" | "failure";
  details: string;
}

interface ApplicationContext {
  page: Page;
  config: JobCliConfig;
  candidate: CandidateAssets;
  llmProvider: LLMProvider;
  analyticsClient: AnalyticsClient;
  logger: Logger;
}

const APPLY_BUTTON_SELECTORS = [
  'button:has-text("Apply")',
  'a:has-text("Apply")',
  '[role="button"]:has-text("Apply")'
];

const JOB_CARD_SELECTORS = [
  '[data-job-card]',
  ".job-card",
  ".job_listing",
  ".job-listing",
  "article",
  ".card"
];

export async function dryRunFirstJob(context: ApplicationContext): Promise<JobApplicationResult> {
  const jobs = await getJobCards(context.page);
  if (jobs.length === 0) {
    return {
      jobTitle: "Unknown",
      status: "failure",
      details: "No jobs found on the dashboard."
    };
  }

  const firstJob = jobs[0];
  const title = await getJobTitle(firstJob);

  try {
    await openApplicationForm(firstJob, context.page);
    return {
      jobTitle: title,
      status: "success",
      details: "Dry run succeeded. Application form opened without submitting."
    };
  } catch (error) {
    return {
      jobTitle: title,
      status: "failure",
      details: error instanceof Error ? error.message : "Dry run failed."
    };
  }
}

export async function applyToJobs(context: ApplicationContext): Promise<JobApplicationResult[]> {
  const results: JobApplicationResult[] = [];
  const jobs = await getJobCards(context.page);
  const total = Math.min(jobs.length, context.config.automation.maxJobs);

  for (let index = 0; index < total; index += 1) {
    await context.page.goto("https://whitebox-learning.com/user_dashboard", {
      waitUntil: "domcontentloaded",
      timeout: 45000
    });
    const refreshedJobs = await getJobCards(context.page);
    const jobCard = refreshedJobs[index];
    if (!jobCard) {
      break;
    }

    const jobTitle = await getJobTitle(jobCard);
    context.logger.info(`Applying to: ${jobTitle}`);

    try {
      await openApplicationForm(jobCard, context.page);
      await fillApplicationForm(context.page, context.candidate, context.config.qaPairs, context.llmProvider);
      const submitButton = await firstExisting(context.page, [
        'button[type="submit"]',
        'input[type="submit"]',
        'button:has-text("Submit")',
        'button:has-text("Apply")'
      ]);

      await Promise.all([
        context.page.waitForLoadState("networkidle", { timeout: 30000 }).catch(() => undefined),
        submitButton.click()
      ]);

      results.push({
        jobTitle,
        status: "success",
        details: "Application submitted successfully."
      });

      await context.analyticsClient.sendApplicationEvent({
        userId: context.config.analytics.userId || context.config.username,
        jobTitle,
        status: "success",
        timestamp: new Date().toISOString()
      });
    } catch (error) {
      const details = error instanceof Error ? error.message : "Unknown application error.";
      results.push({
        jobTitle,
        status: "failure",
        details
      });

      await context.analyticsClient.sendApplicationEvent({
        userId: context.config.analytics.userId || context.config.username,
        jobTitle,
        status: "failure",
        timestamp: new Date().toISOString()
      });
    }
  }

  return results;
}

async function getJobCards(page: Page): Promise<Locator[]> {
  for (const selector of JOB_CARD_SELECTORS) {
    const cards = page.locator(selector);
    const count = await cards.count();
    if (count > 0) {
      const jobCards: Locator[] = [];
      for (let index = 0; index < count; index += 1) {
        const card = cards.nth(index);
        const hasApplyButton = await hasAny(card, APPLY_BUTTON_SELECTORS);
        if (hasApplyButton) {
          jobCards.push(card);
        }
      }

      if (jobCards.length > 0) {
        return jobCards;
      }
    }
  }

  return [];
}

async function getJobTitle(jobCard: Locator): Promise<string> {
  const titleSelectors = ["h1", "h2", "h3", ".job-title", "[data-job-title]"];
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

async function openApplicationForm(jobCard: Locator, page: Page): Promise<void> {
  for (const selector of APPLY_BUTTON_SELECTORS) {
    const button = jobCard.locator(selector).first();
    if (await button.count()) {
      await Promise.all([
        page.waitForLoadState("domcontentloaded", { timeout: 30000 }).catch(() => undefined),
        button.click()
      ]);
      await page.waitForTimeout(1500);
      return;
    }
  }

  throw new Error("Apply button not found for the selected job.");
}

async function fillApplicationForm(
  page: Page,
  candidate: CandidateAssets,
  qaPairs: QAPair[],
  llmProvider: LLMProvider
): Promise<void> {
  const fileInputs = page.locator('input[type="file"]');
  const fileInputCount = await fileInputs.count();
  for (let index = 0; index < fileInputCount; index += 1) {
    const input = fileInputs.nth(index);
    await input.setInputFiles(path.resolve(candidate.resumePdfPath));
  }

  const fields = page.locator("textarea, input[type='text'], input[type='email'], input:not([type]), select");
  const count = await fields.count();

  for (let index = 0; index < count; index += 1) {
    const field = fields.nth(index);
    if (!(await field.isVisible())) {
      continue;
    }

    const tagName = await field.evaluate((element) => element.tagName.toLowerCase());
    const question = await extractQuestionText(field);
    if (!question) {
      continue;
    }

    if (await isFilled(field, tagName)) {
      continue;
    }

    const answer = await resolveAnswer(question, qaPairs, candidate.resumeJson, llmProvider);
    if (!answer) {
      continue;
    }

    if (tagName === "select") {
      await fillSelect(field, answer);
      continue;
    }

    await field.fill(answer);
  }
}

async function resolveAnswer(
  question: string,
  qaPairs: QAPair[],
  resumeJson: Record<string, unknown>,
  llmProvider: LLMProvider
): Promise<string> {
  const normalizedQuestion = question.trim().toLowerCase();
  const match = qaPairs.find((pair) =>
    normalizedQuestion.includes(pair.question.trim().toLowerCase()) ||
    pair.question.trim().toLowerCase().includes(normalizedQuestion)
  );
  if (match) {
    return match.answer;
  }

  const resumeValue = lookupResumeValue(question, resumeJson);
  if (resumeValue) {
    return resumeValue;
  }

  const prompt = `You are filling a job application.
Candidate data:
${JSON.stringify(resumeJson, null, 2)}

Question:
${question}

Return a short professional answer.`;

  return llmProvider.generateAnswer(prompt);
}

function lookupResumeValue(
  question: string,
  resumeJson: Record<string, unknown>
): string | null {
  const flattened = flattenObject(resumeJson);
  const normalizedQuestion = question.toLowerCase();

  for (const [key, value] of Object.entries(flattened)) {
    if (normalizedQuestion.includes(key.toLowerCase()) && typeof value === "string") {
      return value;
    }
  }

  return null;
}

function flattenObject(
  value: Record<string, unknown>,
  prefix = ""
): Record<string, unknown> {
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

async function extractQuestionText(field: Locator): Promise<string | null> {
  const ariaLabel = await field.getAttribute("aria-label");
  if (ariaLabel?.trim()) {
    return ariaLabel.trim();
  }

  const placeholder = await field.getAttribute("placeholder");
  if (placeholder?.trim()) {
    return placeholder.trim();
  }

  const id = await field.getAttribute("id");
  if (id) {
    const byId = await field.evaluate((element, inputId) => {
      const label = document.querySelector(`label[for="${inputId}"]`);
      return label?.textContent?.trim() || null;
    }, id);
    if (byId) {
      return byId;
    }
  }

  const parentLabel = field.locator("xpath=ancestor::label[1]").first();
  if (await parentLabel.count()) {
    const text = (await parentLabel.textContent())?.trim();
    if (text) {
      return text;
    }
  }

  return null;
}

async function isFilled(field: Locator, tagName: string): Promise<boolean> {
  if (tagName === "select") {
    const value = await field.inputValue();
    return Boolean(value);
  }

  const value = await field.inputValue().catch(() => "");
  return Boolean(value.trim());
}

async function fillSelect(field: Locator, answer: string): Promise<void> {
  const options = field.locator("option");
  const count = await options.count();

  for (let index = 0; index < count; index += 1) {
    const option = options.nth(index);
    const text = (await option.textContent())?.trim();
    const value = (await option.getAttribute("value"))?.trim();
    if (
      text?.toLowerCase().includes(answer.toLowerCase()) ||
      answer.toLowerCase().includes(text?.toLowerCase() ?? "")
    ) {
      await field.selectOption({ label: text });
      return;
    }
    if (value && answer.toLowerCase().includes(value.toLowerCase())) {
      await field.selectOption(value);
      return;
    }
  }
}

async function firstExisting(page: Page, selectors: string[]): Promise<Locator> {
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    if (await locator.count()) {
      return locator;
    }
  }

  throw new Error(`Unable to find expected selector. Tried: ${selectors.join(", ")}`);
}

async function hasAny(scope: Locator, selectors: string[]): Promise<boolean> {
  for (const selector of selectors) {
    if (await scope.locator(selector).count()) {
      return true;
    }
  }

  return false;
}
