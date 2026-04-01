import type { BrowserSession } from "./browser";

const activeSessions = new Set<BrowserSession>();

export function registerBrowserSession(session: BrowserSession): void {
  activeSessions.add(session);
}

export function unregisterBrowserSession(session: BrowserSession): void {
  activeSessions.delete(session);
}

export async function closeAllBrowserSessions(): Promise<void> {
  const sessions = Array.from(activeSessions);
  activeSessions.clear();

  await Promise.all(
    sessions.map(async (session) => {
      try {
        await session.context.close();
      } catch {
        // ignore cleanup failures
      }

      try {
        await session.browser.close();
      } catch {
        // ignore cleanup failures
      }
    })
  );
}
