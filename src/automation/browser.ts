import {
  chromium,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page
} from "playwright";
import { CliError } from "../utils/errors";
import type { JobCliConfig } from "../config/types";
import type { Logger } from "../utils/logger";
import { typeHumanLike, waitHumanPause } from "./humanLike";
import { registerBrowserSession, unregisterBrowserSession } from "./browserRegistry";

const LOGIN_URL = "https://whitebox-learning.com/login";
const DASHBOARD_URL = "https://whitebox-learning.com/user_dashboard";

export interface BrowserSession {
  browser: Browser;
  context: BrowserContext;
  page: Page;
}

export async function launchBrowser(
  config: JobCliConfig,
  logger: Logger
): Promise<BrowserSession> {
  const browser = await chromium.launch({
    headless: config.automation.headless && !config.automation.debug,
    slowMo: config.automation.debug ? 150 : 0
  });

  const context = await browser.newContext({
    acceptDownloads: true
  });

  const page = await context.newPage();

  if (logger.isVerbose()) {
    page.on("console", (message) => {
      logger.verbose(`[BROWSER:${message.type()}] ${message.text()}`);
    });
    page.on("request", (request) => {
      const url = request.url();
      if (!url.startsWith("data:")) {
        logger.verbose(`[REQUEST] ${request.method()} ${url}`);
      }
    });
    page.on("response", (response) => {
      const url = response.url();
      if (!url.startsWith("data:")) {
        logger.verbose(`[RESPONSE] ${response.status()} ${url}`);
      }
    });
  }

  const session = { browser, context, page };
  registerBrowserSession(session);
  return session;
}

export async function closeBrowser(session: BrowserSession): Promise<void> {
  await session.context.close();
  await session.browser.close();
  unregisterBrowserSession(session);
}

async function firstVisibleLocator(page: Page, selectors: string[]): Promise<Locator> {
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    if (await locator.count()) {
      return locator;
    }
  }

  throw new CliError(`Unable to find any matching selectors: ${selectors.join(", ")}`);
}

async function retry<T>(action: () => Promise<T>, attempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await action();
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
      }
    }
  }

  throw lastError;
}

export async function login(
  page: Page,
  username: string,
  password: string,
  logger: Logger
): Promise<void> {
  const isActuallyLoggedIn = async () => {
    const url = page.url();
    if (!url.includes("/user_dashboard")) return false;
    const pleaseLoginText = page.locator('text="Please log in to view this page"');
    const loginButton = page.locator('button:has-text("Login"), a:has-text("Login")');
    return !(await pleaseLoginText.isVisible()) && !(await loginButton.count() > 1);
  };

  await retry(async () => {
    logger.verbose(`Navigating to ${LOGIN_URL}`);
    await page.goto(LOGIN_URL, { waitUntil: "domcontentloaded", timeout: 45000 });

    // Check if we were redirected to dashboard (already logged in)
    if (await isActuallyLoggedIn()) {
      logger.info("Redirected to dashboard. Already logged in.");
      return;
    }

    const usernameInput = await firstVisibleLocator(page, [
      'input[name="username"]',
      'input[name="email"]',
      'input[type="email"]',
      'input[type="text"]'
    ]);
    const passwordInput = await firstVisibleLocator(page, [
      'input[name="password"]',
      'input[type="password"]'
    ]);
    const submitButton = await firstVisibleLocator(page, [
      'button[type="submit"]',
      'input[type="submit"]',
      'button:has-text("Login")',
      'button:has-text("Sign in")'
    ]);

    await typeHumanLike(page, usernameInput, username);
    await waitHumanPause(page, 80, 180);
    await typeHumanLike(page, passwordInput, password);
    await waitHumanPause(page, 120, 260);

    await Promise.all([
      page.waitForNavigation({ waitUntil: "networkidle", timeout: 45000 }).catch(() => undefined),
      submitButton.click()
    ]);

    // Ensure we are on the dashboard and actually see content
    if (!(await isActuallyLoggedIn())) {
      await page.goto(DASHBOARD_URL, { waitUntil: "networkidle", timeout: 45000 });
    }

    if (!(await isActuallyLoggedIn())) {
      throw new CliError("Login failed. Dashboard content not accessible even after login.");
    }

    logger.info("Login verified.");
  });
}

export async function openDashboard(page: Page): Promise<void> {
  await page.goto(DASHBOARD_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForLoadState("networkidle", { timeout: 45000 }).catch(() => undefined);
}
