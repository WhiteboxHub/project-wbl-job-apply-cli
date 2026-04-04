import type { Page } from "playwright";
import type { AgentModelStep } from "./types";

const INTERACTIVE_SELECTOR =
  'a[href], button, [role="button"], input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])';

export async function executeAgentStep(page: Page, step: AgentModelStep): Promise<string> {
  if (step.action === "scroll_down") {
    await page.mouse.wheel(0, 700);
    await page.waitForTimeout(400);
    return "Scrolled down.";
  }

  if (step.action === "done" || step.action === "abort") {
    return step.action === "done" ? `Done: ${step.summary ?? ""}` : `Abort: ${step.summary ?? ""}`;
  }

  if (step.index === null || step.index < 0) {
    throw new Error(`Action "${step.action}" requires a non-negative index.`);
  }

  const loc = page.locator(INTERACTIVE_SELECTOR).nth(step.index);
  await loc.scrollIntoViewIfNeeded().catch(() => undefined);
  await loc.waitFor({ state: "visible", timeout: 8000 }).catch(() => undefined);

  if (step.action === "click") {
    await loc.click({ timeout: 10000 });
    await page.waitForLoadState("domcontentloaded", { timeout: 15000 }).catch(() => undefined);
    await page.waitForTimeout(1200);
    return `Clicked index ${step.index}.`;
  }

  if (step.action === "fill") {
    const v = step.value?.trim();
    if (!v) throw new Error("fill requires value.");
    await loc.fill("");
    await loc.fill(v);
    await page.waitForTimeout(300);
    return `Filled index ${step.index}.`;
  }

  if (step.action === "select") {
    const v = step.value?.trim();
    if (!v) throw new Error("select requires value (option label).");
    await loc.selectOption({ label: v }).catch(async () => {
      await loc.selectOption({ value: v });
    });
    await page.waitForTimeout(300);
    return `Selected option at index ${step.index}.`;
  }

  throw new Error(`Unhandled action ${step.action}`);
}
