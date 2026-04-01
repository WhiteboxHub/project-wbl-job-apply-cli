import ora, { type Ora } from "ora";

export function createSpinner(text: string): Ora {
  return ora({
    text,
    spinner: "dots"
  }).start();
}

export async function runTask<T>(
  text: string,
  action: () => Promise<T>,
  successText?: string
): Promise<T> {
  const spinner = createSpinner(text);

  try {
    const result = await action();
    spinner.succeed(successText ?? text);
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Task failed.";
    spinner.fail(message);
    throw error;
  }
}
