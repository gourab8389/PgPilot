export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

interface ActionEmail {
  greetingName: string;
  subject: string;
  intro: string;
  actionLabel: string;
  actionUrl: string;
  expiry: string;
  ignoreNote: string;
}

const FOOTER = 'PG Pilot';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderActionEmail(email: ActionEmail): RenderedEmail {
  const text = [
    `Hi ${email.greetingName},`,
    '',
    email.intro,
    '',
    `${email.actionLabel}: ${email.actionUrl}`,
    '',
    email.expiry,
    email.ignoreNote,
    '',
    '--',
    FOOTER,
  ].join('\n');

  const url = escapeHtml(email.actionUrl);
  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#18181b;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:12px;padding:32px;">
            <tr><td style="font-size:20px;font-weight:600;padding-bottom:24px;">PG Pilot</td></tr>
            <tr><td style="font-size:15px;line-height:24px;padding-bottom:16px;">Hi ${escapeHtml(email.greetingName)},</td></tr>
            <tr><td style="font-size:15px;line-height:24px;padding-bottom:24px;">${escapeHtml(email.intro)}</td></tr>
            <tr>
              <td style="padding-bottom:24px;">
                <a href="${url}" style="display:inline-block;background:#18181b;color:#ffffff;text-decoration:none;font-size:15px;font-weight:500;padding:12px 20px;border-radius:8px;">${escapeHtml(email.actionLabel)}</a>
              </td>
            </tr>
            <tr><td style="font-size:13px;line-height:20px;color:#52525b;padding-bottom:8px;">If the button does not work, copy this link into your browser:<br><a href="${url}" style="color:#18181b;word-break:break-all;">${url}</a></td></tr>
            <tr><td style="font-size:13px;line-height:20px;color:#52525b;padding-bottom:24px;">${escapeHtml(email.expiry)} ${escapeHtml(email.ignoreNote)}</td></tr>
            <tr><td style="font-size:12px;color:#a1a1aa;border-top:1px solid #e4e4e7;padding-top:16px;">${escapeHtml(FOOTER)}</td></tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject: email.subject, text, html };
}

export function verificationEmail(name: string, url: string): RenderedEmail {
  return renderActionEmail({
    greetingName: name,
    subject: 'Verify your PG Pilot email address',
    intro: 'Thanks for signing up for PG Pilot. Please confirm your email address.',
    actionLabel: 'Verify email',
    actionUrl: url,
    expiry: 'This link expires in 24 hours.',
    ignoreNote: 'If you did not create a PG Pilot account, you can ignore this email.',
  });
}

export function passwordResetEmail(name: string, url: string): RenderedEmail {
  return renderActionEmail({
    greetingName: name,
    subject: 'Reset your PG Pilot password',
    intro: 'We received a request to reset your PG Pilot password.',
    actionLabel: 'Reset password',
    actionUrl: url,
    expiry: 'This link expires in 1 hour and can be used once.',
    ignoreNote: 'If you did not request a password reset, you can ignore this email.',
  });
}

export interface InvitationDetails {
  inviterName: string;
  organizationName: string;
  /** Role name as stored, e.g. "DEVELOPER". */
  role: string;
}

export function invitationEmail(invitation: InvitationDetails, url: string): RenderedEmail {
  const role = invitation.role.charAt(0) + invitation.role.slice(1).toLowerCase();
  return renderActionEmail({
    greetingName: 'there',
    subject: `${invitation.inviterName} invited you to ${invitation.organizationName} on PG Pilot`,
    intro: `${invitation.inviterName} invited you to join the ${invitation.organizationName} organization on PG Pilot as ${role === 'Admin' ? 'an' : 'a'} ${role}.`,
    actionLabel: 'Accept invitation',
    actionUrl: url,
    expiry: 'This invitation expires in 7 days and can be used once.',
    ignoreNote: 'If you were not expecting this invitation, you can ignore this email.',
  });
}
