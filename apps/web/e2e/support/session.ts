import { expect, type BrowserContext } from '@playwright/test';
import { waitForEmailLink } from './mailpit';

export const API_URL = process.env.SPERNIX_E2E_API_URL ?? 'http://localhost:4000';
export const WEB_URL = process.env.SPERNIX_E2E_WEB_URL ?? 'http://localhost:3000';
export const PASSWORD = 'correct horse battery';

/** A just-restarted local node can miss its first heartbeat; retry only that transient fixture failure. */
export async function waitForProjectActive(context: BrowserContext, url: string): Promise<void> {
  let lastRetry = 0,
    retries = 0;
  await expect
    .poll(
      async () => {
        const response = await context.request.get(url);
        expect(response.ok()).toBe(true);
        const project = (await response.json()) as {
          status: string;
          statusMessage?: string | null;
        };
        if (
          project.status === 'FAILED' &&
          project.statusMessage?.includes('No database node has capacity') &&
          retries < 6 &&
          Date.now() - lastRetry > 5000
        ) {
          retries++;
          lastRetry = Date.now();
          const retry = await context.request.post(`${url}/retry`, {
            headers: { Origin: WEB_URL },
          });
          expect([202, 409]).toContain(retry.status());
        }
        return project.status;
      },
      { timeout: 240000 },
    )
    .toBe('ACTIVE');
}

export interface TestUser {
  name: string;
  email: string;
}

/**
 * Signs up through the API and verifies the email with the link from Mailpit. The session
 * cookies land in `context`, so its pages are signed in.
 */
export async function createVerifiedUser(
  context: BrowserContext,
  label: string,
): Promise<TestUser> {
  const user = {
    name: `${label[0]?.toUpperCase()}${label.slice(1)} Tester`,
    email: `pw-${label}-${Date.now()}@example.com`,
  };
  const signUp = () =>
    context.request.post(`${API_URL}/v1/auth/signup`, {
      data: { ...user, password: PASSWORD },
      headers: { Origin: WEB_URL },
    });
  let signup = await signUp();
  // The real API allows five signups per minute per IP. Respect its window rather than
  // weakening production limits or letting neighbouring browser flows fail spuriously.
  for (let attempt = 0; signup.status() === 429 && attempt < 3; attempt++) {
    const seconds = Number(signup.headers()['retry-after']);
    await new Promise((resolve) =>
      setTimeout(resolve, (Number.isFinite(seconds) && seconds > 0 ? seconds : 60) * 1000 + 100),
    );
    signup = await signUp();
  }
  expect(signup.ok()).toBe(true);

  const link = await waitForEmailLink(user.email, '/verify-email');
  const verify = await context.request.post(`${API_URL}/v1/auth/verify-email`, {
    data: { token: new URL(link).searchParams.get('token') },
    headers: { Origin: WEB_URL },
  });
  expect(verify.ok()).toBe(true);
  return user;
}
