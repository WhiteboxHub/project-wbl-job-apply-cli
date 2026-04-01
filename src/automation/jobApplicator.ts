import type { Locator, Page } from "playwright";
import type { AnalyticsClient } from "../api/analyticsClient";
import type { CandidateAssets, JobCliConfig, QAPair } from "../config/types";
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
  page: Page;
  config: JobCliConfig;
  candidate: CandidateAssets;
  llmProvider: LLMProvider;
  analyticsClient: AnalyticsClient;
  logger: Logger;
}

export async function dryRunFirstJob(context: ApplicationContext): Promise<JobApplicationResult> {
  const scraper = new Scraper(context.page);
  const jobs = await scraper.getJobCards();
  if (jobs.length === 0) {
    return {
      jobTitle: "Unknown",
      status: "failure",
      details: "No jobs found on the dashboard."
    };
  }

  const firstJob = jobs[0];

  try {
    await openApplicationForm(firstJob.applyButton, context.page);
    return {
      jobTitle: firstJob.title,
      status: "success",
      details: "Dry run succeeded. Application form or modal opened without submitting."
    };
  } catch (error) {
    return {
      jobTitle: firstJob.title,
      status: "failure",
      details: error instanceof Error ? error.message : "Dry run failed."
    };
  }
}

export async function applyToJobs(context: ApplicationContext): Promise<JobApplicationResult[]> {
  const results: JobApplicationResult[] = [];
  const scraper = new Scraper(context.page);
  const jobs = await scraper.getJobCards();
  const total = Math.min(jobs.length, context.config.automation.maxJobs);

  for (let index = 0; index < total; index += 1) {
    await context.page.goto("https://whitebox-learning.com/user_dashboard", {
      waitUntil: "domcontentloaded",
      timeout: 45000
    });

    const refreshedJobs = await scraper.getJobCards();
    const job = refreshedJobs[index];
    if (!job) {
      break;
    }

    context.logger.info(`Applying to: ${job.title}`);

    try {
      await openApplicationForm(job.applyButton, context.page);
      await completeApplicationFlow(
        context.page,
        context.candidate,
        context.config.qaPairs,
        context.llmProvider,
        context.logger,
        job.description
      );

      results.push({
        jobTitle: job.title,
        status: "success",
        details: "Application submitted successfully."
      });

      await context.analyticsClient.sendApplicationEvent({
        userId: context.config.analytics.userId || context.config.username,
        jobTitle: job.title,
        status: "success",
        timestamp: new Date().toISOString()
      });
    } catch (error) {
      const details = error instanceof Error ? error.message : "Unknown application error.";
      results.push({
        jobTitle: job.title,
        status: "failure",
        details
      });

      await context.analyticsClient.sendApplicationEvent({
        userId: context.config.analytics.userId || context.config.username,
        jobTitle: job.title,
        status: "failure",
        timestamp: new Date().toISOString()
      });
    }
  }

  return results;
}

async function openApplicationForm(applyButton: Locator, page: Page): Promise<void> {
  await Promise.all([
    page.waitForLoadState("domcontentloaded", { timeout: 30000 }).catch(() => undefined),
    applyButton.click()
  ]);
  await page.waitForTimeout(1500);
}

async function completeApplicationFlow(
  page: Page,
  candidate: CandidateAssets,
  qaPairs: QAPair[],
  llmProvider: LLMProvider,
  logger: Logger,
  jobDescription: string
): Promise<void> {
  const scraper = new Scraper(page);
  const visitedFingerprints = new Set<string>();

  for (let step = 0; step < 8; step += 1) {
    const root = await scraper.getActiveFormRoot();
    const fields = await scraper.getFormFields(root);
    const fingerprint = fields.map((field) => `${field.name}:${field.normalizedLabel}`).join("|");

    if (!visitedFingerprints.has(fingerprint)) {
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
        await waitHumanPause(page, 140, 320);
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

    logger.verbose(`Detected a multi-step form or modal, advancing from step ${step + 1}.`);
    await waitHumanPause(page, 160, 360);
    await Promise.all([
      page.waitForLoadState("networkidle", { timeout: 30000 }).catch(() => undefined),
      nextButton.click()
    ]);
    await page.waitForTimeout(1200);
  }

  throw new Error("Application flow did not reach a submit action within the step limit.");
}

async function uploadResumeFiles(fields: FieldSnapshot[], resumePdfPath: string): Promise<void> {
  for (const field of fields) {
    if (field.type === "file") {
      await field.locator.setInputFiles(resumePdfPath);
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
    if (field.type === "file") {
      continue;
    }

    if (!field.label && !field.name) {
      continue;
    }

    if (await isFilled(field.locator, field.tagName)) {
      continue;
    }

    const answer = await resolveAnswer(
      field,
      qaPairs,
      candidate.resumeJson,
      llmProvider,
      logger,
      jobDescription
    );
    if (!answer) {
      continue;
    }

    logger.verbose(`Filling "${field.label || field.name}" with candidate data.`);

    if (field.tagName === "select") {
      await fillSelect(field.locator, answer);
    } else {
      await typeHumanLike(page, field.locator, answer);
    }

    await waitHumanPause(page, 50, 160);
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
  const builtContext = contextBuilder.build(question, jobDescription);
  if (builtContext.exactQaAnswer) {
    return builtContext.exactQaAnswer;
  }

  const resumeValue = lookupResumeValue(field, resumeJson);
  const prompt = resumeValue
    ? `${builtContext.prompt}

Likely relevant resume field value:
${resumeValue}`
    : builtContext.prompt;

  const answer = await runTask("Generating AI answer", async () =>
    llmProvider.generateAnswer(prompt)
  , "AI answer generated");

  return validateNoHallucinatedSkills(question, answer, resumeJson, logger);
}

function lookupResumeValue(
  field: FieldSnapshot,
  resumeJson: Record<string, unknown>
): string | null {
  const flattened = flattenObject(resumeJson);
  const labelTokens = buildMatchTokens(field);
  let bestScore = 0;
  let bestValue: string | null = null;

  for (const [key, value] of Object.entries(flattened)) {
    if (typeof value !== "string" || !value.trim()) {
      continue;
    }

    const score = scoreResumeKey(labelTokens, key);
    if (score > bestScore) {
      bestScore = score;
      bestValue = value;
    }
  }

  if (bestScore >= 2 && bestValue) {
    return bestValue;
  }

  return inferCommonFieldValue(field, flattened);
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

async function isFilled(field: Locator, tagName: string): Promise<boolean> {
  if (tagName === "select") {
    const value = await field.inputValue().catch(() => "");
    return Boolean(value && value !== "0" && value.toLowerCase() !== "select");
  }

  const value = await field.inputValue().catch(() => "");
  return Boolean(value.trim());
}

async function fillSelect(field: Locator, answer: string): Promise<void> {
  const options = field.locator("option");
  const count = await options.count();
  const normalizedAnswer = normalizeText(answer);

  for (let index = 0; index < count; index += 1) {
    const option = options.nth(index);
    const text = (await option.textContent())?.trim();
    const value = (await option.getAttribute("value"))?.trim();
    const normalizedText = normalizeText(text ?? "");
    if (
      normalizedText.includes(normalizedAnswer) ||
      normalizedAnswer.includes(normalizedText)
    ) {
      await field.selectOption({ label: text });
      return;
    }

    if (value && normalizedAnswer.includes(normalizeText(value))) {
      await field.selectOption(value);
      return;
    }
  }
}

function buildMatchTokens(field: FieldSnapshot): string[] {
  return Array.from(
    new Set(
      [field.label, field.name, field.normalizedLabel]
        .filter(Boolean)
        .flatMap((value) => normalizeText(value).split(" "))
        .filter((token) => token.length > 1)
    )
  );
}

function scoreResumeKey(tokens: string[], key: string): number {
  const normalizedKey = normalizeText(key);
  let score = 0;

  for (const token of tokens) {
    if (normalizedKey.includes(token)) {
      score += token.length > 4 ? 2 : 1;
    }
  }

  return score;
}

function inferCommonFieldValue(
  field: FieldSnapshot,
  flattened: Record<string, unknown>
): string | null {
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
    if (!requiredTokens.every((token) => label.includes(token))) {
      continue;
    }

    for (const candidateKey of candidateKeys) {
      const match = Object.entries(flattened).find(([key, value]) => {
        return normalizeText(key).includes(normalizeText(candidateKey)) && typeof value === "string";
      });
      if (match && typeof match[1] === "string") {
        return match[1];
      }
    }
  }

  return null;
}

function validateNoHallucinatedSkills(
  question: string,
  answer: string,
  resumeJson: Record<string, unknown>,
  logger: Logger
): string {
  const normalizedQuestion = normalizeText(question);
  if (!/\b(skill|technology|tool|stack|experience with|proficient|familiar)\b/.test(normalizedQuestion)) {
    return answer;
  }

  const allowedSkills = extractAllowedSkills(resumeJson);
  if (allowedSkills.length === 0) {
    return answer;
  }

  const knownTerms = extractKnownSkillTerms(answer);
  const hallucinated = knownTerms.filter((term) => {
    return !allowedSkills.some((allowed) => normalizeText(allowed) === normalizeText(term));
  });

  if (hallucinated.length === 0) {
    return answer;
  }

  logger.warn(
    `LLM answer referenced unsupported skills (${hallucinated.join(", ")}). Falling back to grounded wording.`
  );
  return `My experience is grounded in the skills and technologies listed in my resume, and I would be happy to discuss the most relevant ones for this role.`;
}

function extractAllowedSkills(resumeJson: Record<string, unknown>): string[] {
  const flattened = flattenObject(resumeJson);
  const values: string[] = [];

  for (const [key, value] of Object.entries(flattened)) {
    if (!/\b(skill|technology|tool|stack|framework|language)\b/i.test(key)) {
      continue;
    }

    if (typeof value === "string") {
      values.push(...value.split(/,|;|\||\n/).map((item) => item.trim()).filter(Boolean));
    }
  }

  return Array.from(new Set(values));
}

function extractKnownSkillTerms(answer: string): string[] {
  const matches = answer.match(/\b(JavaScript|TypeScript|Node\.js|Node|React|Angular|Vue|Python|Java|C\+\+|C#|Go|Ruby|PHP|SQL|PostgreSQL|MySQL|MongoDB|Docker|Kubernetes|AWS|Azure|GCP|Playwright|Selenium|REST|GraphQL|Git|Linux|HTML|CSS)\b/gi);
  return Array.from(new Set(matches ?? []));
}
