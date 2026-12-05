import { MailMessage, MailService } from '../../src/mail/mail.service';

/** MailService that keeps messages in memory instead of sending them over SMTP. */
export class InMemoryMailService extends MailService {
  readonly sent: MailMessage[] = [];
  readonly recipients = new Set<string>();

  override async send(message: MailMessage): Promise<void> {
    this.recipients.add(message.to);
    this.sent.push(message);
  }

  /**
   * Waits for an email to `to` whose plain-text body links to `path`, and returns the token
   * from that link. Emails are sent without blocking the request, so they may arrive later.
   */
  async waitForToken(
    to: string,
    path: '/verify-email' | '/reset-password' | '/accept-invite',
  ): Promise<string> {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      for (const message of [...this.sent].reverse()) {
        if (message.to !== to) continue;
        const match = message.text.match(/https?:\/\/\S+/g)?.find((url) => url.includes(path));
        const token = match && new URL(match).searchParams.get('token');
        if (token) return token;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`No ${path} email for ${to}`);
  }

  clear(): void {
    this.sent.length = 0;
  }
}
