import type { Locator, Page } from "playwright";

function randomDelay(minMs: number, maxMs: number): number {
  return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
}

export async function waitHumanPause(page: Page, minMs = 120, maxMs = 320): Promise<void> {
  await page.waitForTimeout(randomDelay(minMs, maxMs));
}

export async function typeHumanLike(
  page: Page,
  field: Locator,
  value: string,
  options?: {
    clear?: boolean;
    minDelayMs?: number;
    maxDelayMs?: number;
  }
): Promise<void> {
  const minDelayMs = options?.minDelayMs ?? 35;
  const maxDelayMs = options?.maxDelayMs ?? 120;

  await field.scrollIntoViewIfNeeded();

  // Aggressive clear: triple click to select all, then backspace
  await field.click({ clickCount: 3, delay: randomDelay(20, 80) });
  await page.keyboard.press("Backspace");
  await waitHumanPause(page, 100, 200);

  // Fallback clear with fill
  await field.fill("");
  await waitHumanPause(page, 60, 140);

  for (const character of value) {
    await field.type(character, {
      delay: randomDelay(minDelayMs, maxDelayMs)
    });
  }
}
