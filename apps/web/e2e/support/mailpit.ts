/** Reads emails from Mailpit's HTTP API (http://localhost:8025 in development). */
const MAILPIT_URL = process.env.MAILPIT_URL ?? 'http://localhost:8025';

interface MailpitSummary {
  ID: string;
}

/**
 * Waits for the newest email to `to` whose text contains a link with `path`, and returns that
 * link. Emails are sent asynchronously by the API, so this polls.
 */
export async function waitForEmailLink(
  to: string,
  path: string,
  timeoutMs = 15_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const search = await fetch(
      `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`,
    );
    const { messages = [] } = (await search.json()) as { messages?: MailpitSummary[] };
    // Mailpit returns newest first.
    for (const { ID } of messages) {
      const message = (await (await fetch(`${MAILPIT_URL}/api/v1/message/${ID}`)).json()) as {
        Text: string;
      };
      const link = message.Text.match(/https?:\/\/\S+/g)?.find((url) => url.includes(path));
      if (link) return link;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`No email to ${to} with a ${path} link within ${timeoutMs}ms`);
}
