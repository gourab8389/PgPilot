import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport, Transporter } from 'nodemailer';
import { Env } from '../config/env.schema';
import {
  InvitationDetails,
  invitationEmail,
  passwordResetEmail,
  RenderedEmail,
  verificationEmail,
} from './mail.templates';

export interface MailMessage extends RenderedEmail {
  to: string;
}

/** Correlates a fire-and-forget email with the request and user that triggered it. */
export interface MailContext {
  requestId?: string;
  userId: string;
}

@Injectable()
export class MailService implements OnModuleDestroy {
  private readonly logger = new Logger(MailService.name);
  private readonly transporter: Transporter;
  private readonly from: string;
  private readonly appUrl: string;

  constructor(config: ConfigService<Env, true>) {
    const port = config.get('SMTP_PORT', { infer: true });
    const user = config.get('SMTP_USER', { infer: true });
    this.transporter = createTransport({
      host: config.get('SMTP_HOST', { infer: true }),
      port,
      secure: port === 465,
      auth: user ? { user, pass: config.get('SMTP_PASSWORD', { infer: true }) } : undefined,
    });
    this.from = config.get('SMTP_FROM', { infer: true });
    this.appUrl = config.get('APP_URL', { infer: true }).replace(/\/+$/, '');
  }

  /** Sends the email to {APP_URL}/verify-email. Does not block the caller. */
  sendVerificationEmail(to: string, name: string, token: string, ctx: MailContext): void {
    const url = `${this.appUrl}/verify-email?token=${encodeURIComponent(token)}`;
    this.dispatch({ to, ...verificationEmail(name, url) }, 'verification', ctx);
  }

  /** Sends the email to {APP_URL}/reset-password. Does not block the caller. */
  sendPasswordResetEmail(to: string, name: string, token: string, ctx: MailContext): void {
    const url = `${this.appUrl}/reset-password?token=${encodeURIComponent(token)}`;
    this.dispatch({ to, ...passwordResetEmail(name, url) }, 'password_reset', ctx);
  }

  /** Sends the email to {APP_URL}/accept-invite. Does not block the caller. */
  sendInvitationEmail(
    to: string,
    invitation: InvitationDetails,
    token: string,
    ctx: MailContext,
  ): void {
    const url = `${this.appUrl}/accept-invite?token=${encodeURIComponent(token)}`;
    this.dispatch({ to, ...invitationEmail(invitation, url) }, 'invitation', ctx);
  }

  /** Delivers one message over SMTP. Tests replace this with an in-memory spy. */
  async send(message: MailMessage): Promise<void> {
    await this.transporter.sendMail({ from: this.from, ...message });
  }

  onModuleDestroy(): void {
    this.transporter.close();
  }

  private dispatch(message: MailMessage, kind: string, ctx: MailContext): void {
    this.send(message).catch((error: unknown) => {
      this.logger.error(
        {
          requestId: ctx.requestId,
          userId: ctx.userId,
          kind,
          err: error instanceof Error ? error.message : String(error),
        },
        `Failed to send ${kind} email`,
      );
    });
  }
}
