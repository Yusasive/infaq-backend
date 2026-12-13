import { Processor, WorkerHost, OnWorkerEvent, InjectQueue } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import * as fs from 'fs';
import * as path from 'path';
import * as nodemailer from 'nodemailer';
import { SESClient, SendRawEmailCommand } from '@aws-sdk/client-ses';
import { ConfigService } from '@nestjs/config';
import { EmailJob, EmailJobType, UserRole } from '@infaq/types';
import { QUEUE_NAMES } from '../queue.constants';
import { sanitizeHtml } from '../../../common/utils/sanitize.util';
import { DlqJob } from './dlq.processor';

type TemplateResult = { subject: string; html: string };

// Concurrency + rate limiter keeps bulk blasts (AdminMessages, completion emails)
// smoothly inside AWS SES per-second sending quotas and prevents ThrottlingException bursts.
@Processor(QUEUE_NAMES.EMAIL, {
  concurrency: 5,
  limiter: { max: 10, duration: 1000 },
})
export class EmailProcessor extends WorkerHost {
  private readonly logger = new Logger(EmailProcessor.name);
  private readonly transporter: nodemailer.Transporter;
  private readonly from: string;
  private readonly logoBuffer: Buffer | null;

  constructor(
    private readonly config: ConfigService,
    @InjectQueue(QUEUE_NAMES.DLQ) private readonly dlqQueue: Queue<DlqJob>,
  ) {
    super();
    this.from = this.config.get<string>('EMAIL_FROM', 'noreply@infaq.ng');

    const driver = this.config.get<string>('EMAIL_DRIVER', 'ses');

    if (driver === 'smtp') {
      // Local development: use a standard SMTP server (Mailpit, Mailtrap, etc.)
      this.transporter = nodemailer.createTransport({
        host: this.config.getOrThrow<string>('SMTP_HOST'),
        port: this.config.get<number>('SMTP_PORT', 587),
        secure: this.config.get<string>('SMTP_PORT', '587') === '465',
        auth: {
          user: this.config.getOrThrow<string>('SMTP_USER'),
          pass: this.config.getOrThrow<string>('SMTP_PASS'),
        },
      });
    } else if (driver === 'zoho') {
      // Zoho Mail SMTP — 587 STARTTLS (recommended) or 465 SSL
      const zohoPort = this.config.get<number>('SMTP_PORT', 587);
      this.transporter = nodemailer.createTransport({
        host: 'smtp.zoho.com',
        port: zohoPort,
        secure: zohoPort === 465,
        requireTLS: zohoPort === 587,
        auth: {
          user: this.config.getOrThrow<string>('SMTP_USER'),
          pass: this.config.getOrThrow<string>('SMTP_PASS'),
        },
        tls: { minVersion: 'TLSv1.2' },
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 30_000,
      });
    } else {
      // Production / staging: AWS SES via ECS task IAM role — no credentials needed
      const ses = new SESClient({
        region: this.config.get<string>('AWS_SES_REGION', 'us-east-1'),
      });
      this.transporter = nodemailer.createTransport({
        SES: { ses, aws: { SendRawEmailCommand } },
      });
    }

    // process.cwd() = apps/api/ in both dev (nest start) and the container (WORKDIR /app/apps/api)
    const logoPath = path.join(process.cwd(), 'infaq-logo.png');
    try {
      this.logoBuffer = fs.readFileSync(logoPath);
    } catch {
      this.logger.warn(`Logo not found at ${logoPath} — emails will render without image`);
      this.logoBuffer = null;
    }
  }

  async process(job: Job<EmailJob>): Promise<void> {
    const { type, to, payload, correlationId } = job.data;
    const tag = correlationId ? ` [cid:${correlationId}]` : '';
    this.logger.log(`Processing email job: ${type} → ${to}${tag}`);

    try {
      const { subject, html } = this.renderTemplate(type, payload);
      const rawUnsubscribeUrl =
        typeof payload.unsubscribeUrl === 'string' && payload.unsubscribeUrl.startsWith('http')
          ? payload.unsubscribeUrl
          : undefined;

      await this.transporter.sendMail({
        from: this.from,
        to,
        subject,
        html,
        ...(rawUnsubscribeUrl && {
          headers: {
            'List-Unsubscribe': `<${rawUnsubscribeUrl}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
        }),
        attachments: this.logoBuffer
          ? [{ filename: 'infaq-logo.png', content: this.logoBuffer, cid: 'infaq-logo' }]
          : [],
      });
      this.logger.log(`Email sent: ${type} → ${to}`);
    } catch (err) {
      this.logger.error(`Failed to send email ${type} → ${to}:`, (err as Error).message);
      throw err;
    }
  }

  // ── Base layout ───────────────────────────────────────────────────────────

  private buildEmail(opts: {
    heading: string;
    greeting?: string;
    paragraphs?: string[];
    infoRows?: Array<{ label: string; value: string }>;
    cta?: { label: string; url: string; color?: string };
    note?: string;
    isAdmin?: boolean;
  }): string {
    const { heading, greeting, paragraphs = [], infoRows = [], cta, note, isAdmin = false } = opts;

    const primaryGreen = '#2D6A4F';
    const lightGreenBg = '#F0FDF4';
    const lightGreenBorder = '#D1FAE5';

    const primaryAmber = '#B45309';
    const darkAmber = '#78350F';
    const lightAmberBg = '#FFFBEB';
    const lightAmberBorder = '#FDE68A';

    // The logo is dark green on transparent, so the header must be light.
    const headerBg = isAdmin ? lightAmberBg : '#FFFFFF';
    const ctaColor = cta?.color ?? (isAdmin ? primaryAmber : primaryGreen);
    const accent = isAdmin ? primaryAmber : primaryGreen;
    const infoBg = isAdmin ? lightAmberBg : lightGreenBg;
    const infoBorder = isAdmin ? lightAmberBorder : lightGreenBorder;

    const font = `'Segoe UI',Roboto,Helvetica,Arial,sans-serif`;

    const adminBadgeHtml = isAdmin
      ? `<div style="margin:0 0 14px;">
           <span style="display:inline-block; background-color:#FEF3C7; border:1px solid ${lightAmberBorder}; color:${darkAmber}; font-size:10px; font-weight:700; letter-spacing:1.4px; text-transform:uppercase; padding:5px 14px; border-radius:100px;">
             Admin notification
           </span>
         </div>`
      : '';

    const greetingHtml = greeting
      ? `<p style="margin:0 0 20px; font-size:16px; color:#111827; font-weight:600; line-height:1.5;">${greeting}</p>`
      : '';

    const paragraphsHtml = paragraphs
      .map(
        (p) =>
          `<p style="margin:0 0 18px; font-size:16px; color:#374151; line-height:1.7;">${p}</p>`,
      )
      .join('');

    // Short values sit beside their label; long ones (messages, reasons) stack beneath it so
    // they get the full width instead of a narrow right-hand column.
    const infoTableHtml =
      infoRows.length > 0
        ? `<table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation"
              style="margin:26px 0; background-color:${infoBg}; border:1px solid ${infoBorder}; border-left:4px solid ${accent}; border-radius:10px;">
            ${infoRows
              .map((row, i) => {
                const border = i > 0 ? `border-top:1px solid ${infoBorder};` : '';
                const label = `<span style="font-size:11px; font-weight:700; color:#6B7280; text-transform:uppercase; letter-spacing:0.7px;">${row.label}</span>`;
                const value = `<span style="font-size:15px; font-weight:600; color:#111827; line-height:1.55;">${row.value}</span>`;
                const stacked = row.value.length > 36 || row.value.includes('\n');
                return stacked
                  ? `<tr><td style="padding:14px 20px; ${border}">${label}<div style="margin-top:6px;">${value}</div></td></tr>`
                  : `<tr><td style="padding:14px 20px; ${border}">
                      <table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation"><tr>
                        <td style="vertical-align:top; padding-right:12px;">${label}</td>
                        <td style="vertical-align:top; text-align:right;">${value}</td>
                      </tr></table>
                    </td></tr>`;
              })
              .join('')}
          </table>`
        : '';

    const ctaHtml = cta
      ? `<table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation" style="margin:30px 0 6px;">
          <tr>
            <td align="center">
              <table cellpadding="0" cellspacing="0" border="0" role="presentation"><tr>
                <td align="center" bgcolor="${ctaColor}" style="background-color:${ctaColor}; border-radius:10px;">
                  <a href="${cta.url}" class="btn"
                     style="display:inline-block; font-family:${font}; font-size:16px; font-weight:700; color:#FFFFFF; text-decoration:none; padding:16px 44px; border-radius:10px; line-height:1;">${cta.label}</a>
                </td>
              </tr></table>
              <p style="margin:16px 0 0; font-size:12px; color:#6B7280; line-height:1.6; word-break:break-all;">
                Button not working? Copy this link into your browser:<br>
                <a href="${cta.url}" style="color:${accent}; text-decoration:underline;">${cta.url}</a>
              </p>
            </td>
          </tr>
        </table>`
      : '';

    const noteHtml = note
      ? `<p style="margin:26px 0 0; padding-top:20px; border-top:1px solid #F3F4F6; font-size:13px; color:#6B7280; line-height:1.65; text-align:center;">${note}</p>`
      : '';

    // Hidden inbox-preview text; the trailing padding stops clients pulling in body copy.
    const preheader = `${heading}${'&nbsp;&zwnj;'.repeat(40)}`;

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <meta name="color-scheme" content="light" />
  <meta name="supported-color-schemes" content="light" />
  <title>${heading}</title>
  <!--[if mso]>
  <noscript>
    <xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml>
  </noscript>
  <![endif]-->
  <style>
    @media only screen and (max-width:620px) {
      .outer { padding:16px 8px !important; }
      .px { padding-left:24px !important; padding-right:24px !important; }
      .h1 { font-size:22px !important; }
      .btn { display:block !important; padding:16px 20px !important; }
    }
  </style>
</head>
<body style="margin:0; padding:0; background-color:#F1F5F2; font-family:${font}; -webkit-font-smoothing:antialiased; -webkit-text-size-adjust:100%; mso-line-height-rule:exactly;">
  <div style="display:none; max-height:0; overflow:hidden; mso-hide:all; font-size:1px; line-height:1px; color:#F1F5F2; opacity:0;">${preheader}</div>
  <table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation" style="background-color:#F1F5F2;">
    <tr>
      <td align="center" class="outer" style="padding:36px 16px;">

        <table width="600" cellpadding="0" cellspacing="0" border="0" role="presentation"
               style="max-width:600px; width:100%; background-color:#FFFFFF; border:1px solid #E2E8E4; border-radius:16px; overflow:hidden;">

          <!-- Header -->
          <tr>
            <td class="px" bgcolor="${headerBg}" align="center"
                style="background-color:${headerBg}; padding:32px 48px 28px; text-align:center;">
              ${adminBadgeHtml}
              <a href="https://infaq.ng" style="text-decoration:none; display:inline-block;">
                <img src="cid:infaq-logo" alt="infaq.ng" width="200"
                     style="display:block; width:200px; max-width:100%; height:auto; border:0; margin:0 auto;" />
              </a>
            </td>
          </tr>
          <tr>
            <td bgcolor="${accent}" style="background-color:${accent}; height:4px; font-size:0; line-height:0;">&nbsp;</td>
          </tr>

          <!-- Content -->
          <tr>
            <td class="px" style="padding:38px 48px 36px;">
              <h1 class="h1" style="margin:0 0 20px; font-size:24px; font-weight:700; color:#111827; line-height:1.3; letter-spacing:-0.3px;">${heading}</h1>
              ${greetingHtml}
              ${paragraphsHtml}
              ${infoTableHtml}
              ${ctaHtml}
              ${noteHtml}
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td class="px" bgcolor="#F8FAF9" style="background-color:#F8FAF9; border-top:1px solid #E5E7EB; padding:24px 48px 26px; text-align:center;">
              <p style="margin:0 0 8px; font-size:13px; color:#374151; font-weight:600;">
                <a href="https://infaq.ng" style="color:${accent}; text-decoration:none;">infaq.ng</a>
                <span style="color:#9CA3AF;">&nbsp;&middot;&nbsp;</span>
                <span style="color:#6B7280; font-weight:500;">Shariah-Compliant Giving Platform</span>
              </p>
              <p style="margin:0 0 8px; font-size:12px; color:#6B7280; line-height:1.7;">
                You received this email because you have an account on infaq.ng.<br>
                If it reached you in error, you can safely ignore it.
              </p>
              <p style="margin:0; font-size:12px; color:#9CA3AF;">
                &copy; ${new Date().getFullYear()} infaq.ng &middot; Kano, Nigeria
              </p>
            </td>
          </tr>

        </table>

      </td>
    </tr>
  </table>
</body>
</html>`;
  }

  // ── Dead-letter routing ───────────────────────────────────────────────────

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): void {
    if (!job) return;
    const maxAttempts = (job.opts.attempts as number | undefined) ?? 3;
    if (job.attemptsMade < maxAttempts) return;

    const payload: DlqJob = {
      originalQueue: QUEUE_NAMES.EMAIL,
      jobId: String(job.id),
      jobName: job.name,
      data: job.data,
      error: error.message,
      exhaustedAt: new Date().toISOString(),
    };

    this.dlqQueue
      .add('dead-letter', payload)
      .catch((e: Error) => this.logger.error('Failed to publish to DLQ:', e.message));
  }

  // ── HTML escaping ─────────────────────────────────────────────────────────

  private escapeHtml(s: string): string {
    return s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#x27;');
  }

  // ── Template router ───────────────────────────────────────────────────────

  private renderTemplate(type: EmailJobType, payload: Record<string, unknown>): TemplateResult {
    // Escape all string values from the payload before they reach HTML templates.
    // Prevents XSS from user-supplied fields like donorName, campaignTitle, reason, etc.
    const p: Record<string, string> = {};
    for (const [k, v] of Object.entries(payload)) {
      p[k] = typeof v === 'string' ? this.escapeHtml(v) : String(v ?? '');
    }

    switch (type) {
      // ── Account ──────────────────────────────────────────────────────────

      case EmailJobType.EMAIL_VERIFICATION:
        return {
          subject: 'Verify your email — infaq.ng',
          html: this.buildEmail({
            heading: 'Please verify your email address',
            greeting: `As-salamu Alaykum, ${p.name}!`,
            paragraphs: [
              `Welcome to infaq.ng. To complete your registration and start giving, please confirm your email address by clicking the button below.`,
              `This verification link is valid for <strong>24 hours</strong>.`,
            ],
            cta: { label: 'Verify My Email', url: p.verifyUrl },
            note: `If you did not create an infaq.ng account, you can safely ignore this email.`,
          }),
        };

      case EmailJobType.PASSWORD_RESET:
        return {
          subject: 'Reset your password — infaq.ng',
          html: this.buildEmail({
            heading: 'Password reset request',
            greeting: `As-salamu Alaykum, ${p.name}.`,
            paragraphs: [
              `We received a request to reset the password for your infaq.ng account. Click the button below to choose a new password.`,
              `This reset link expires in <strong>${p.expiresInMinutes ?? '60'} minutes</strong>. If you didn't request a reset, no action is needed — your password will remain unchanged.`,
            ],
            cta: { label: 'Reset My Password', url: p.resetUrl, color: '#DC2626' },
            note: `For security, this link can only be used once. If it has expired, visit infaq.ng to request a new one.`,
          }),
        };

      // ── Donations ─────────────────────────────────────────────────────────

      case EmailJobType.DONATION_RECEIPT:
        return {
          subject: `JazakAllahu Khairan — Donation receipt for ${p.campaignTitle}`,
          html: this.buildEmail({
            heading: 'JazakAllahu Khairan for your generosity',
            greeting: `As-salamu Alaykum, ${p.donorName ?? 'Generous Donor'}.`,
            paragraphs: [
              `Your donation to <strong>${p.campaignTitle}</strong> has been received and confirmed. May Allah accept your sadaqah, grant you barakah, and make it a source of reward in this life and the next. Ameen.`,
            ],
            infoRows: [
              { label: 'Campaign', value: p.campaignTitle },
              { label: 'Amount', value: `₦${p.amountFormatted}` },
              { label: 'Reference', value: p.reference },
              ...(p.date ? [{ label: 'Date', value: p.date }] : []),
            ],
            cta: p.campaignUrl ? { label: 'View Campaign', url: p.campaignUrl } : undefined,
            note: `Please keep this email as your donation receipt. Reference: <strong>${p.reference}</strong>.`,
          }),
        };

      case EmailJobType.RECURRING_CONFIRMED:
        return {
          subject: `Recurring donation confirmed — ${p.campaignTitle}`,
          html: this.buildEmail({
            heading: 'Your recurring donation is active',
            greeting: `As-salamu Alaykum, ${p.donorName ?? 'Generous Donor'}.`,
            paragraphs: [
              `JazakAllahu Khairan! Your recurring donation to <strong>${p.campaignTitle}</strong> has been set up successfully. You will be charged automatically on your chosen schedule.`,
              `You can pause or cancel this plan at any time from your donor dashboard.`,
            ],
            infoRows: [
              { label: 'Campaign', value: p.campaignTitle },
              { label: 'Amount', value: `₦${p.amountFormatted}` },
              { label: 'Frequency', value: p.frequency === 'WEEKLY' ? 'Weekly' : 'Monthly' },
              ...(p.nextChargeDate ? [{ label: 'Next Charge', value: p.nextChargeDate }] : []),
            ],
            cta: p.dashboardUrl
              ? { label: 'Manage My Recurring Plans', url: p.dashboardUrl }
              : undefined,
            note: `May Allah multiply your reward with every charge. Ameen.`,
          }),
        };

      case EmailJobType.RECURRING_CHARGE:
        return {
          subject: `Recurring donation charged — ₦${p.amountFormatted}`,
          html: this.buildEmail({
            heading: 'Recurring donation charged successfully',
            greeting: `As-salamu Alaykum, ${p.donorName ?? 'Donor'}.`,
            paragraphs: [
              `Your recurring donation to <strong>${p.campaignTitle}</strong> has been charged. JazakAllahu Khairan for your continued generosity — may Allah reward you greatly.`,
            ],
            infoRows: [
              { label: 'Campaign', value: p.campaignTitle },
              { label: 'Amount Charged', value: `₦${p.amountFormatted}` },
              { label: 'Reference', value: p.reference },
              ...(p.date ? [{ label: 'Date', value: p.date }] : []),
            ],
            cta: p.dashboardUrl ? { label: 'View My Donations', url: p.dashboardUrl } : undefined,
            note: `You can manage or cancel this recurring plan from your dashboard at any time.`,
          }),
        };

      // ── Campaigns ─────────────────────────────────────────────────────────

      case EmailJobType.CAMPAIGN_SUBMITTED:
        return {
          subject: `[Admin] Campaign submitted for review — ${p.campaignTitle}`,
          html: this.buildEmail({
            heading: 'A new campaign is awaiting review',
            paragraphs: [
              `A campaigner has submitted a new campaign. Please review it in the admin dashboard and take action as soon as possible.`,
            ],
            infoRows: [
              { label: 'Campaign', value: p.campaignTitle },
              { label: 'Submitted by', value: p.submitterEmail },
              ...(p.submittedAt ? [{ label: 'Submitted at', value: p.submittedAt }] : []),
            ],
            cta: { label: 'Review Campaign', url: p.reviewUrl, color: '#B45309' },
            isAdmin: true,
          }),
        };

      case EmailJobType.CAMPAIGN_UNDER_REVIEW:
        return {
          subject: `Your campaign is under review — ${p.campaignTitle}`,
          html: this.buildEmail({
            heading: 'Your campaign is being reviewed',
            greeting: `As-salamu Alaykum, ${p.name}.`,
            paragraphs: [
              `Your campaign <strong>${p.campaignTitle}</strong> has been picked up by our review team. We are carefully evaluating it against our guidelines to ensure it is ready for our community of donors.`,
              `You will receive an email notification as soon as a decision has been made. Reviews typically complete within <strong>1–3 business days</strong>.`,
            ],
            note: `Please ensure your inbox is active so you don't miss our response. Check your spam folder if needed.`,
          }),
        };

      case EmailJobType.CAMPAIGN_APPROVED:
        return {
          subject: `Alhamdulillah! Your campaign is live — ${p.campaignTitle}`,
          html: this.buildEmail({
            heading: 'Alhamdulillah! Your campaign is now live',
            greeting: `As-salamu Alaykum, ${p.name}.`,
            paragraphs: [
              `Your campaign <strong>${p.campaignTitle}</strong> has been reviewed and approved. It is now live on infaq.ng and visible to our community of donors.`,
              `May Allah grant barakah to your efforts, open the hearts of generous donors towards your cause, and make it a means of great goodness. Ameen.`,
              `Share your campaign link widely — through WhatsApp, social media, email, and word of mouth — to maximise your reach.`,
            ],
            cta: { label: 'View Your Live Campaign', url: p.campaignUrl },
            note: `Campaign link: ${p.campaignUrl}`,
          }),
        };

      case EmailJobType.CAMPAIGN_REJECTED:
        return {
          subject: `Update on your campaign — ${p.campaignTitle}`,
          html: this.buildEmail({
            heading: 'Update on your campaign submission',
            greeting: `As-salamu Alaykum, ${p.name}.`,
            paragraphs: [
              `We have carefully reviewed your campaign <strong>${p.campaignTitle}</strong> and are unable to approve it at this time.`,
              `You are welcome to update your campaign to address the feedback and resubmit for review. Our team is here to help if you have questions.`,
            ],
            infoRows: [
              {
                label: 'Reviewer feedback',
                value: p.reason ?? 'Please contact our support team for further details.',
              },
            ],
            cta: p.campaignUrl
              ? { label: 'Edit & Resubmit Campaign', url: p.campaignUrl, color: '#B45309' }
              : undefined,
            note: `If you believe this decision was made in error or need further guidance, please contact our support team.`,
          }),
        };

      case EmailJobType.CAMPAIGN_RESUBMITTED:
        return {
          subject: `[Admin] Campaign resubmitted for review — ${p.campaignTitle}`,
          html: this.buildEmail({
            heading: 'A campaign has been resubmitted',
            paragraphs: [
              `A campaigner has updated and resubmitted their campaign after a previous rejection. Please review it again in the admin dashboard.`,
            ],
            infoRows: [
              { label: 'Campaign', value: p.campaignTitle },
              { label: 'Submitted by', value: p.submitterEmail },
              ...(p.resubmissionCount
                ? [{ label: 'Resubmission #', value: p.resubmissionCount }]
                : []),
              ...(p.submittedAt ? [{ label: 'Resubmitted at', value: p.submittedAt }] : []),
            ],
            cta: { label: 'Review Resubmission', url: p.reviewUrl, color: '#B45309' },
            isAdmin: true,
          }),
        };

      case EmailJobType.CAMPAIGN_UPDATE:
        return {
          subject: `Campaign update: ${p.updateTitle} — ${p.campaignTitle}`,
          html: this.buildEmail({
            heading: 'New update from a campaign you supported',
            greeting: `As-salamu Alaykum, ${p.donorName ?? 'Generous Donor'}.`,
            paragraphs: [
              `The campaign <strong>${p.campaignTitle}</strong>, which you generously supported, has posted a new update.`,
              `<strong>${p.updateTitle}</strong>`,
              p.updateBody ?? '',
            ],
            cta: p.campaignUrl ? { label: 'Read Full Update', url: p.campaignUrl } : undefined,
            note: `JazakAllahu Khairan for your continued support. May Allah multiply your reward.`,
          }),
        };

      // ── Withdrawals ───────────────────────────────────────────────────────

      case EmailJobType.WITHDRAWAL_REQUESTED:
        return {
          subject: `[Admin] Withdrawal request — ${p.campaignTitle}`,
          html: this.buildEmail({
            heading: 'A withdrawal request requires your approval',
            paragraphs: [
              `A campaigner has submitted a withdrawal request. Please review it in the admin dashboard and approve or reject it promptly.`,
            ],
            infoRows: [
              { label: 'Campaign', value: p.campaignTitle },
              { label: 'Amount', value: `₦${p.amountFormatted}` },
              ...(p.requestedBy ? [{ label: 'Requested by', value: p.requestedBy }] : []),
              ...(p.requestedAt ? [{ label: 'Requested at', value: p.requestedAt }] : []),
            ],
            cta: { label: 'Review Withdrawal', url: p.reviewUrl, color: '#B45309' },
            isAdmin: true,
          }),
        };

      case EmailJobType.WITHDRAWAL_REJECTED:
        return {
          subject: `Your withdrawal request was not approved — ${p.campaignTitle}`,
          html: this.buildEmail({
            heading: 'Update on your withdrawal request',
            greeting: `As-salamu Alaykum, ${p.name}.`,
            paragraphs: [
              `Your withdrawal request for campaign <strong>${p.campaignTitle}</strong> was reviewed and could not be approved at this time.`,
              `<strong>Reason:</strong> ${p.reason ?? 'Please contact support for further details.'}`,
              `If you believe this was made in error or would like to submit a new withdrawal request, please visit your campaign dashboard.`,
            ],
            infoRows: [
              { label: 'Campaign', value: p.campaignTitle },
              { label: 'Amount Requested', value: `₦${p.amountFormatted}` },
            ],
            cta: p.campaignUrl
              ? { label: 'View Campaign Dashboard', url: p.campaignUrl, color: '#B45309' }
              : undefined,
            note: `Contact our support team if you need further clarification on this decision.`,
          }),
        };

      // ── Security ──────────────────────────────────────────────────────────

      case EmailJobType.SECURITY_ALERT:
        return {
          subject: '⚠️ Security alert — your infaq.ng sessions were terminated',
          html: this.buildEmail({
            heading: 'Security alert: unusual activity detected',
            greeting: `As-salamu Alaykum, ${p.name}.`,
            paragraphs: [
              `We detected an attempt to reuse an already-expired session token on your infaq.ng account. As a precaution, <strong>all active sessions have been signed out immediately</strong>.`,
              `If this was you (for example, you were using an old browser tab), no further action is needed — simply log in again.`,
              `If you did <strong>not</strong> initiate this, your credentials may have been compromised. We strongly recommend you log in and change your password right away.`,
            ],
            cta: {
              label: 'Secure My Account',
              url: p.loginUrl ?? 'https://infaq.ng/login',
              color: '#DC2626',
            },
            note: `This alert was triggered automatically. infaq.ng will never ask for your password by email.`,
          }),
        };

      // ── KYC ──────────────────────────────────────────────────────────────────

      case EmailJobType.KYC_SUBMITTED:
        return {
          subject: `[Admin] KYC application submitted — ${p.campaignerEmail}`,
          html: this.buildEmail({
            heading: 'New KYC application awaiting review',
            paragraphs: [
              `A campaigner has submitted a KYC application for <strong>${p.targetTier}</strong> tier verification.`,
            ],
            infoRows: [
              { label: 'Campaigner', value: p.campaignerName || p.campaignerEmail },
              { label: 'Email', value: p.campaignerEmail },
              { label: 'Target Tier', value: p.targetTier },
              ...(Number(p.resubmissionCount) > 0
                ? [{ label: 'Resubmission #', value: p.resubmissionCount }]
                : []),
            ],
            cta: { label: 'Review KYC Application', url: p.reviewUrl, color: '#B45309' },
            isAdmin: true,
          }),
        };

      case EmailJobType.KYC_APPROVED:
        return {
          subject: `Your KYC has been approved — ${p.newTier} tier unlocked`,
          html: this.buildEmail({
            heading: `Alhamdulillah! Your KYC is approved`,
            greeting: `As-salamu Alaykum, ${p.name}.`,
            paragraphs: [
              `Your KYC application has been reviewed and approved. Your account has been upgraded to <strong>${p.newTier}</strong> tier.`,
              p.newTier === 'BASIC'
                ? `You can now create campaigns with a goal of up to <strong>₦5,000,000</strong> and withdraw up to <strong>₦2,000,000 per month</strong>.`
                : `You can now create campaigns with <strong>unlimited goals</strong> and withdraw up to <strong>₦10,000,000 per month</strong>.`,
            ],
            cta: { label: 'Go to Dashboard', url: p.dashboardUrl },
          }),
        };

      case EmailJobType.KYC_DECLINED:
        return {
          subject: `Update on your KYC application`,
          html: this.buildEmail({
            heading: 'Update on your KYC application',
            greeting: `As-salamu Alaykum, ${p.name}.`,
            paragraphs: [
              `Your KYC application for <strong>${p.targetTier}</strong> tier has been reviewed and could not be approved at this time.`,
              `You may update your documents and resubmit. You have <strong>${p.resubmissionsLeft}</strong> attempt(s) remaining.`,
            ],
            infoRows: [{ label: 'Reason', value: p.reason }],
            cta: { label: 'Resubmit KYC', url: p.dashboardUrl, color: '#B45309' },
            note: `Please address the feedback above before resubmitting.`,
          }),
        };

      case EmailJobType.KYC_PERMANENTLY_REJECTED:
        return {
          subject: `Your KYC application has been closed`,
          html: this.buildEmail({
            heading: 'KYC application closed',
            greeting: `As-salamu Alaykum, ${p.name}.`,
            paragraphs: [
              `After multiple review attempts, your KYC application for <strong>${p.targetTier}</strong> tier has been permanently closed.`,
              `If you believe this was made in error, please contact our support team directly.`,
            ],
            infoRows: [{ label: 'Final reason', value: p.reason }],
            note: `Contact support at support@infaq.ng if you need further assistance.`,
          }),
        };

      // ── Admin Invite ──────────────────────────────────────────────────────────

      case EmailJobType.ADMIN_INVITE:
        return {
          subject: `You've been invited to join infaq.ng as ${p.role === UserRole.SUPER_ADMIN ? 'Super Admin' : 'Admin'}`,
          html: this.buildEmail({
            heading: "You've been invited to infaq.ng Admin",
            greeting: `As-salamu Alaykum, ${p.name}.`,
            paragraphs: [
              `You have been invited to join the <strong>infaq.ng</strong> platform as a <strong>${p.role === UserRole.SUPER_ADMIN ? 'Super Admin' : 'Admin'}</strong>.`,
              `To activate your account, click the button below to set your password. This invitation link expires in <strong>${p.expiresInHours ?? 72} hours</strong>.`,
            ],
            infoRows: [{ label: 'Your email', value: p.email }],
            cta: { label: 'Set My Password', url: p.setupUrl, color: '#B45309' },
            note: `If you did not expect this invitation, you can safely ignore this email. The link will expire automatically.`,
            isAdmin: true,
          }),
        };

      case EmailJobType.CONTACT_RECEIVED:
        return {
          subject: `[Contact] New message from ${p.senderName} — ${p.subject}`,
          html: this.buildEmail({
            heading: 'New contact form message',
            paragraphs: [`Someone has submitted a message through the contact form on infaq.ng.`],
            infoRows: [
              { label: 'Name', value: p.senderName },
              { label: 'Email', value: p.senderEmail },
              { label: 'Subject', value: p.subject },
              { label: 'Message', value: p.message },
            ],
            cta: { label: 'View in Dashboard', url: p.dashboardUrl, color: '#B45309' },
            isAdmin: true,
          }),
        };

      case EmailJobType.CONTACT_REPLY:
        return {
          subject: `Re: ${p.subject} — infaq.ng Support`,
          html: this.buildEmail({
            heading: 'Reply from infaq.ng Support',
            greeting: `As-salamu Alaykum, ${p.name}.`,
            paragraphs: [
              `Thank you for reaching out to us. Here is our response to your message:`,
              `<blockquote style="border-left:4px solid #B45309;padding-left:12px;color:#555;">${p.replyMessage}</blockquote>`,
              `If you have further questions, feel free to contact us again.`,
            ],
            infoRows: [{ label: 'Your original subject', value: p.subject }],
            cta: { label: 'Visit infaq.ng', url: 'https://infaq.ng' },
          }),
        };

      case EmailJobType.ADMIN_MESSAGE: {
        const isHtml = payload.isHtml === true;
        const paragraphs = isHtml
          ? [sanitizeHtml(String(payload.body ?? ''))]
          : p.body
              .split(/\n{2,}/)
              .map((para) => para.trim().replace(/\n/g, '<br/>'))
              .filter(Boolean);
        const cta = p.ctaLabel && p.ctaUrl ? { label: p.ctaLabel, url: p.ctaUrl } : undefined;
        const unsubscribeNote = p.unsubscribeUrl
          ? `This message was sent to you by the infaq.ng team. <a href="${p.unsubscribeUrl}" style="color:inherit;text-decoration:underline;">Manage email preferences</a>.`
          : `This message was sent to you by the infaq.ng team.`;

        return {
          subject: p.subject,
          html: this.buildEmail({
            heading: p.subject,
            greeting: p.name ? `As-salamu Alaykum, ${p.name}.` : 'As-salamu Alaykum,',
            paragraphs,
            cta,
            note: unsubscribeNote,
          }),
        };
      }

      case EmailJobType.CAMPAIGN_COMPLETED_DONOR:
        return {
          subject: `Thank you! "${p.campaignTitle}" has completed on infaq.ng`,
          html: this.buildEmail({
            heading: 'A Campaign You Supported Has Completed',
            greeting: `As-salamu Alaykum, ${p.name}.`,
            paragraphs: [
              `Alhamdulillah! The campaign <strong>${p.campaignTitle}</strong> that you generously supported has now completed. May Allah reward you abundantly for your contribution.`,
              `You can visit the campaign page anytime to see final totals and impact updates from the organizer.`,
            ],
            infoRows: [
              { label: 'Campaign', value: p.campaignTitle },
              { label: 'Total Raised', value: p.totalRaised },
              { label: 'Funding Goal', value: p.goalAmount },
              { label: 'Total Supporters', value: p.donorCount },
            ],
            cta: { label: 'View Campaign & Impact', url: p.campaignUrl },
            note: p.unsubscribeUrl
              ? `You received this because you donated to this campaign on infaq.ng. <a href="${p.unsubscribeUrl}" style="color:inherit;text-decoration:underline;">Manage email preferences</a>.`
              : `You received this because you donated to this campaign on infaq.ng.`,
          }),
        };

      case EmailJobType.CAMPAIGN_COMPLETED_CAMPAIGNER:
        return {
          subject: `Your campaign "${p.campaignTitle}" has completed — infaq.ng`,
          html: this.buildEmail({
            heading: 'Your Campaign Has Completed',
            greeting: `As-salamu Alaykum, ${p.name}.`,
            paragraphs: [
              `Your campaign <strong>${p.campaignTitle}</strong> has transitioned to <strong>COMPLETED</strong> and is no longer accepting new donations.`,
              `Thank you for fundraising with infaq.ng. You can review your final balance, request payouts, and share a closing thank-you update with your supporters from your dashboard.`,
            ],
            infoRows: [
              { label: 'Campaign', value: p.campaignTitle },
              { label: 'Total Raised', value: p.totalRaised },
              { label: 'Funding Goal', value: p.goalAmount },
              { label: 'Total Supporters', value: p.donorCount },
            ],
            cta: { label: 'Open Campaigner Dashboard', url: p.dashboardUrl },
            note: 'Need to extend your campaign deadline? Contact an administrator for assistance.',
          }),
        };

      // ── Blog ──────────────────────────────────────────────────────────────

      case EmailJobType.BLOG_NEWSLETTER_CONFIRM:
        return {
          subject: 'Confirm your infaq.ng blog subscription',
          html: this.buildEmail({
            heading: 'Confirm your subscription',
            greeting: 'As-salamu Alaykum,',
            paragraphs: [
              `Please confirm that you'd like to receive new posts from the <strong>infaq.ng</strong> blog — impact stories, announcements and guides on Islamic giving.`,
            ],
            cta: { label: 'Confirm Subscription', url: p.confirmUrl },
            note: `If you didn't request this, you can safely ignore this email — you won't be subscribed.`,
          }),
        };

      case EmailJobType.BLOG_NEW_POST:
        return {
          subject: `New on the infaq.ng blog: ${p.postTitle}`,
          html: this.buildEmail({
            heading: p.postTitle,
            greeting: 'As-salamu Alaykum,',
            paragraphs: [p.postExcerpt],
            cta: { label: 'Read the Full Post', url: p.postUrl },
            note: `You're receiving this because you subscribed to the infaq.ng blog. <a href="${p.unsubscribeUrl}" style="color:inherit;">Unsubscribe</a>.`,
          }),
        };

      case EmailJobType.BLOG_COMMENTS_AWAITING_MODERATION:
        return {
          subject: `[Blog] ${p.pendingCount} comment(s) awaiting moderation`,
          html: this.buildEmail({
            heading: 'Blog comments awaiting moderation',
            paragraphs: [
              `There are <strong>${p.pendingCount}</strong> blog comment(s) waiting for review. Comments flagged by the spam filter are listed first.`,
            ],
            cta: { label: 'Open Moderation Queue', url: p.dashboardUrl, color: '#B45309' },
            note: 'You will receive at most one of these reminders per hour.',
            isAdmin: true,
          }),
        };

      // ── Admin Operational Alerts (INF-107) ────────────────────────────────

      case EmailJobType.CAMPAIGN_TARGET_REACHED:
        return {
          subject: `[Target Reached] "${p.campaignTitle}" hit 100% of its goal`,
          html: this.buildEmail({
            heading: 'Campaign Reached 100% Funded',
            greeting: `As-salamu Alaykum, ${p.name}.`,
            paragraphs: [
              `<strong>${p.campaignTitle}</strong> has reached its funding target. Please review the campaign for payout readiness or completion.`,
            ],
            infoRows: [
              { label: 'Campaign', value: p.campaignTitle },
              { label: 'Total Raised', value: p.totalRaised },
              { label: 'Funding Goal', value: p.goalAmount },
            ],
            cta: { label: 'View Campaign in Admin', url: p.dashboardUrl, color: '#B45309' },
            isAdmin: true,
          }),
        };

      case EmailJobType.CAMPAIGN_CLOSED:
        return {
          subject: `[Campaign Closed] "${p.campaignTitle}" has been completed`,
          html: this.buildEmail({
            heading: 'Campaign Closed / Completed',
            greeting: `As-salamu Alaykum, ${p.name}.`,
            paragraphs: [
              `The campaign <strong>${p.campaignTitle}</strong> has transitioned to <strong>COMPLETED</strong> and is no longer accepting donations.`,
            ],
            infoRows: [
              { label: 'Campaign', value: p.campaignTitle },
              { label: 'Reason', value: p.reason || 'Campaign reached its end date or was closed' },
            ],
            cta: { label: 'Review Campaign in Admin', url: p.dashboardUrl, color: '#B45309' },
            isAdmin: true,
          }),
        };

      case EmailJobType.TRANSFER_FAILED:
        return {
          subject: `[URGENT] Paystack Transfer Failed — ${p.transferCode}`,
          html: this.buildEmail({
            heading: 'Withdrawal Transfer Failed',
            greeting: `As-salamu Alaykum, ${p.name}.`,
            paragraphs: [
              `A Paystack payout transfer has <strong>FAILED</strong> and requires immediate SUPER_ADMIN attention.`,
            ],
            infoRows: [
              { label: 'Transfer Code', value: p.transferCode },
              ...(p.campaignTitle ? [{ label: 'Campaign', value: p.campaignTitle }] : []),
              ...(p.amount ? [{ label: 'Amount', value: p.amount }] : []),
              ...(p.reason ? [{ label: 'Gateway Reason', value: p.reason }] : []),
            ],
            cta: { label: 'Inspect Withdrawals', url: p.dashboardUrl, color: '#B45309' },
            note: 'The withdrawal status has been marked as FAILED. Verify bank details and retry or reconcile in Paystack.',
            isAdmin: true,
          }),
        };

      default:
        return {
          subject: 'Notification from infaq.ng',
          html: this.buildEmail({
            heading: 'Notification from infaq.ng',
            paragraphs: [`You have a new notification. Please log in to your account for details.`],
            cta: { label: 'Visit infaq.ng', url: 'https://infaq.ng' },
          }),
        };
    }
  }
}
