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
import { DlqJob } from './dlq.processor';

type TemplateResult = { subject: string; html: string };

@Processor(QUEUE_NAMES.EMAIL)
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
    const logoPath = path.join(process.cwd(), 'infaq.jpg');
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
      await this.transporter.sendMail({
        from: this.from,
        to,
        subject,
        html,
        attachments: this.logoBuffer
          ? [{ filename: 'infaq.jpg', content: this.logoBuffer, cid: 'infaq-logo' }]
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
    const darkGreen = '#1B4332';
    const lightGreenBg = '#F0FDF4';
    const lightGreenBorder = '#D1FAE5';

    const primaryAmber = '#B45309';
    const darkAmber = '#78350F';
    const lightAmberBg = '#FFFBEB';
    const lightAmberBorder = '#FDE68A';

    const headerBgStart = isAdmin ? darkAmber : darkGreen;
    const headerBgEnd = isAdmin ? primaryAmber : primaryGreen;
    const ctaColor = cta?.color ?? (isAdmin ? primaryAmber : primaryGreen);
    const topBorderColor = isAdmin ? primaryAmber : primaryGreen;
    const infoBg = isAdmin ? lightAmberBg : lightGreenBg;
    const infoBorder = isAdmin ? lightAmberBorder : lightGreenBorder;

    const adminBadgeHtml = isAdmin
      ? `<div style="margin-bottom:12px;">
           <span style="display:inline-block; background:rgba(255,255,255,0.18); color:#FEF3C7; font-size:10px; font-weight:700; letter-spacing:1.2px; text-transform:uppercase; padding:4px 14px; border-radius:100px;">
             ADMIN NOTIFICATION
           </span>
         </div>`
      : '';

    const greetingHtml = greeting
      ? `<p style="margin:0 0 18px; font-size:16px; color:#374151; font-weight:500; line-height:1.5;">${greeting}</p>`
      : '';

    const paragraphsHtml = paragraphs
      .map(
        (p) =>
          `<p style="margin:0 0 16px; font-size:15px; color:#374151; line-height:1.75;">${p}</p>`,
      )
      .join('');

    const infoTableHtml =
      infoRows.length > 0
        ? `<table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation"
              style="border-radius:12px; overflow:hidden; margin:24px 0; border:1px solid ${infoBorder};">
            <tr>
              <td style="background:${infoBg}; padding:4px 0;">
                ${infoRows
                  .map(
                    (row, i) => `
                  <table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation">
                    <tr>
                      <td style="padding:12px 20px; ${i > 0 ? `border-top:1px solid ${infoBorder};` : ''}">
                        <table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation">
                          <tr>
                            <td style="width:38%; vertical-align:top;">
                              <span style="font-size:11px; font-weight:700; color:#6B7280; text-transform:uppercase; letter-spacing:0.6px;">${row.label}</span>
                            </td>
                            <td style="vertical-align:top; text-align:right;">
                              <span style="font-size:14px; font-weight:600; color:#111827;">${row.value}</span>
                            </td>
                          </tr>
                        </table>
                      </td>
                    </tr>
                  </table>`,
                  )
                  .join('')}
              </td>
            </tr>
          </table>`
        : '';

    const ctaHtml = cta
      ? `<table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation" style="margin:28px 0 8px;">
          <tr>
            <td align="center">
              <a href="${cta.url}"
                 style="display:inline-block; background:${ctaColor}; color:#FFFFFF; font-size:15px; font-weight:700; text-decoration:none; padding:15px 40px; border-radius:10px; letter-spacing:0.2px; line-height:1;">
                ${cta.label}
              </a>
            </td>
          </tr>
        </table>`
      : '';

    const noteHtml = note
      ? `<p style="margin:24px 0 0; font-size:12px; color:#9CA3AF; line-height:1.6; text-align:center;">${note}</p>`
      : '';

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <title>${heading}</title>
  <!--[if mso]>
  <noscript>
    <xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml>
  </noscript>
  <![endif]-->
</head>
<body style="margin:0; padding:0; background-color:#EFF6EE; font-family:'Segoe UI',Arial,Helvetica,sans-serif; -webkit-font-smoothing:antialiased; mso-line-height-rule:exactly;">
  <table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation" style="background-color:#EFF6EE;">
    <tr>
      <td align="center" style="padding:40px 16px;">

        <!-- ── Email card ─────────────────────────────────────── -->
        <table width="600" cellpadding="0" cellspacing="0" border="0" role="presentation"
               style="max-width:600px; width:100%;">

          <!-- ── Header ──────────────────────────────────────── -->
          <tr>
            <td style="background:linear-gradient(135deg, ${headerBgStart} 0%, ${headerBgEnd} 100%); padding:36px 48px 30px; text-align:center; border-radius:20px 20px 0 0;">
              ${adminBadgeHtml}
              <a href="https://infaq.ng" style="text-decoration:none; display:inline-block;">
                <img src="cid:infaq-logo" alt="infaq.ng" width="160"
                     style="display:block; width:160px; height:auto; border:0; margin:0 auto;" />
              </a>
              <p style="margin:10px 0 0; font-size:11px; color:rgba(255,255,255,0.6); letter-spacing:1px; text-transform:uppercase; font-weight:500;">
                Shariah-Compliant Giving
              </p>
            </td>
          </tr>

          <!-- ── Accent bar ────────────────────────────────────── -->
          <tr>
            <td style="background:${topBorderColor}; height:4px; font-size:0; line-height:0;">&nbsp;</td>
          </tr>

          <!-- ── Heading ───────────────────────────────────────── -->
          <tr>
            <td style="background:#FFFFFF; padding:36px 48px 0;">
              <h1 style="margin:0 0 18px; font-size:22px; font-weight:700; color:#111827; line-height:1.3; letter-spacing:-0.3px;">${heading}</h1>
              ${greetingHtml}
            </td>
          </tr>

          <!-- ── Body ─────────────────────────────────────────── -->
          <tr>
            <td style="background:#FFFFFF; padding:0 48px;">
              ${paragraphsHtml}
              ${infoTableHtml}
              ${ctaHtml}
              ${noteHtml}
            </td>
          </tr>

          <!-- ── Spacer ────────────────────────────────────────── -->
          <tr>
            <td style="background:#FFFFFF; padding:20px 48px 0;">
              <div style="border-top:1px solid #E5E7EB; font-size:0; line-height:0;">&nbsp;</div>
            </td>
          </tr>

          <!-- ── Footer ────────────────────────────────────────── -->
          <tr>
            <td style="background:#FFFFFF; padding:20px 48px 32px; border-radius:0 0 20px 20px; text-align:center;">
              <p style="margin:0 0 6px; font-size:12px; color:#9CA3AF;">
                &copy; ${new Date().getFullYear()} <strong style="color:#6B7280;">infaq.ng</strong> &middot; Shariah-Compliant Giving Platform
              </p>
              <p style="margin:0; font-size:11px; color:#D1D5DB; line-height:1.7;">
                This email was sent to you as a registered user of infaq.ng.<br>
                If you received this in error, you may safely disregard it.
              </p>
            </td>
          </tr>

          <!-- ── Bottom gutter ─────────────────────────────────── -->
          <tr>
            <td style="padding:24px 0; text-align:center;">
              <p style="margin:0; font-size:11px; color:#A7B5A7;">
                infaq.ng &middot; Lagos, Nigeria
              </p>
            </td>
          </tr>

        </table>
        <!-- ── /Email card ─────────────────────────────────────── -->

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
