/**
 * Email Service
 * Handles sending OTP verification emails using nodemailer
 *
 * Supports:
 * - SMTP (Gmail, Outlook, custom SMTP)
 * - Ethereal (for development/testing — emails viewable at https://ethereal.email)
 */

const nodemailer = require("nodemailer");

// Ensure env vars are available even if the entrypoint didn't load dotenv
// (safe no-op if already loaded)
require("dotenv").config();

// Institutional domains that use Ethereal (test) email
const INSTITUTIONAL_DOMAINS =
  /@(university\.edu|faculty\.university\.edu|staff\.university\.edu)$/i;

// Wording per kind of code. "reset" must never read like a registration code.
const MAIL_COPY = {
  registration: {
    subject: "🔐 Your Voting Registration Verification Code",
    label: "Email Verification",
    plainIntro: "Your verification code for Voting System registration is:",
    htmlIntro:
      "Enter the following code to verify your identity and complete your voter registration:",
    ignore:
      "If you did not request this code, please ignore this email.",
  },
  reset: {
    subject: "🔐 Your Password Reset Code",
    label: "Password Reset",
    plainIntro:
      "Someone asked to reset the password of your Voting System account. Your reset code is:",
    htmlIntro:
      "Someone asked to reset the password of your voting account. Enter the following code, with your new password, to finish the reset:",
    ignore:
      "If you did not ask for this, ignore this email: your password stays as it is. Anyone who knows this code can take over your account, so never share it.",
  },
};

class EmailService {
  constructor() {
    this.smtpTransporter = null;
    this.etherealTransporter = null;
    this.smtpInitialized = false;
    this.etherealInitialized = false;
  }

  /**
   * Check if an email belongs to an institutional domain
   */
  isInstitutionalDomain(email) {
    return INSTITUTIONAL_DOMAINS.test(email);
  }

  /**
   * Initialize SMTP transporter for real emails
   */
  async initializeSMTP() {
    if (this.smtpInitialized) return;

    if (
      !process.env.SMTP_HOST ||
      !process.env.SMTP_USER ||
      !process.env.SMTP_PASS
    ) {
      console.log("📧 No SMTP config — real emails will fall back to console");
      return;
    }

    try {
      this.smtpTransporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: parseInt(process.env.SMTP_PORT) || 587,
        secure: process.env.SMTP_SECURE === "true",
        auth: {
          user: process.env.SMTP_USER,
          pass: process.env.SMTP_PASS,
        },
      });
      await this.smtpTransporter.verify();
      this.smtpInitialized = true;
      console.log(`📧 SMTP ready: ${process.env.SMTP_HOST}`);
    } catch (error) {
      console.error("❌ SMTP initialization failed:", error.message);
    }
  }

  /**
   * Initialize Ethereal transporter for institutional emails
   */
  async initializeEthereal() {
    if (this.etherealInitialized) return;

    // Dynamic Ethereal account creation — credentials are ephemeral, created per server start
    try {
      console.log(
        "📧 Creating Ethereal test account for institutional email...",
      );
      const testAccount = await nodemailer.createTestAccount();
      this.etherealTransporter = nodemailer.createTransport({
        host: "smtp.ethereal.email",
        port: 587,
        secure: false,
        auth: {
          user: testAccount.user,
          pass: testAccount.pass,
        },
      });

      this.etherealInitialized = true;

      console.log(`📧 View emails at: https://ethereal.email/login`);
    } catch (error) {
      console.error("❌ Ethereal initialization failed:", error.message);
      this.etherealTransporter = null;
    }
  }

  /**
   * Get the appropriate transporter for an email address
   */
  async getTransporter(email) {
    // Ethereal is a public test mailbox: never use it in production, where
    // the OTP must reach the student's real inbox
    if (process.env.NODE_ENV !== "production" && this.isInstitutionalDomain(email)) {
      await this.initializeEthereal();
      return this.etherealTransporter;
    }
    await this.initializeSMTP();
    return this.smtpTransporter;
  }

  /**
   * Send an OTP verification email
   * @param {string} to - Recipient email address
   * @param {string} otp - The OTP code
   * @param {string} fullName - Recipient's full name
   * @param {string} institutionId - The institution ID being verified
   * @param {"registration"|"reset"} [purpose] - Selects the wording
   * @returns {Promise<{success: boolean, messageId?: string, previewUrl?: string}>}
   */
  async sendOTPEmail(to, otp, fullName, institutionId, purpose = "registration") {
    const copy = MAIL_COPY[purpose];
    const isProduction = process.env.NODE_ENV === "production";
    // OTPs are printed only on explicit opt-in, and never in production
    const debugOtp = !isProduction && process.env.DEV_OTP_DEBUG === "true";
    const isEthereal = !isProduction && this.isInstitutionalDomain(to);
    const transporter = await this.getTransporter(to);

    if (!transporter) {
      console.error("No email transporter available");
      if (isProduction) {
        throw new Error("Email delivery is not configured. Please contact support.");
      }
      if (debugOtp) {
        console.log(`\n${"=".repeat(50)}`);
        console.log(`📧 EMAIL FALLBACK (no transporter)`);
        console.log(`To: ${to}`);
        console.log(`OTP Code: ${otp}`);
        console.log(`${"=".repeat(50)}\n`);
      }
      return { success: true, fallback: true };
    }

    const fromName = process.env.SMTP_FROM_NAME || "University Voting System";
    const fromEmail =
      process.env.SMTP_FROM_EMAIL ||
      process.env.SMTP_USER ||
      "noreply@university.edu";

    const mailOptions = {
      from: `"${fromName}" <${fromEmail}>`,
      to: to,
      subject: copy.subject,
      text: this.getPlainTextEmail(otp, fullName, institutionId, copy),
      html: this.getHTMLEmail(otp, fullName, institutionId, copy),
    };

    try {
      const info = await transporter.sendMail(mailOptions);

      let previewUrl = null;
      if (isEthereal) {
        previewUrl = nodemailer.getTestMessageUrl(info);
        console.log(`📧 Ethereal preview: ${previewUrl}`);
      }

      console.log(
        `✅ OTP email sent to ${to} (ID: ${institutionId}) — MessageID: ${info.messageId}`,
      );

      if (debugOtp) {
        console.log(`🔑 [DEV] OTP for ${institutionId}: ${otp}`);
      }

      return { success: true, messageId: info.messageId, previewUrl };
    } catch (error) {
      console.error(`❌ Failed to send OTP email to ${to}:`, error.message);

      if (debugOtp) {
        console.log(`\n${"=".repeat(50)}`);
        console.log(`📧 EMAIL FALLBACK (send failed)`);
        console.log(`To: ${to}`);
        console.log(`OTP Code: ${otp}`);
        console.log(`${"=".repeat(50)}\n`);
        return { success: true, fallback: true };
      }

      throw new Error("Failed to send verification email. Please try again.");
    }
  }

  /**
   * Generate plain text email content
   */
  getPlainTextEmail(otp, fullName, institutionId, copy = MAIL_COPY.registration) {
    return `
Hello ${fullName},

${copy.plainIntro}

${otp}

This code is valid for 10 minutes. Do not share this code with anyone.

Institution ID: ${institutionId}

${copy.ignore}

— University Voting System
    `.trim();
  }

  /**
   * Generate HTML email content
   */
  getHTMLEmail(otp, rawFullName, rawInstitutionId, copy = MAIL_COPY.registration) {
    // Directory values are interpolated into HTML: escape them
    const esc = (v) =>
      String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
    const fullName = esc(rawFullName);
    const institutionId = esc(rawInstitutionId);
    return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="margin:0;padding:0;background-color:#f4f7fa;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f7fa;padding:40px 20px;">
    <tr>
      <td align="center">
        <table width="480" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:8px;box-shadow:0 2px 8px rgba(0,0,0,0.08);overflow:hidden;">
          <!-- Header -->
          <tr>
            <td style="background:linear-gradient(135deg,#3498db,#2c3e50);padding:30px 40px;text-align:center;">
              <h1 style="color:#ffffff;margin:0;font-size:22px;">🗳️ University Voting System</h1>
              <p style="color:#d4e6f1;margin:8px 0 0;font-size:14px;">${copy.label}</p>
            </td>
          </tr>
          <!-- Body -->
          <tr>
            <td style="padding:30px 40px;">
              <p style="color:#2c3e50;font-size:16px;margin:0 0 20px;">Hello <strong>${fullName}</strong>,</p>
              <p style="color:#555;font-size:14px;margin:0 0 25px;">
                ${copy.htmlIntro}
              </p>
              <!-- OTP Code -->
              <div style="background:#f0f7ff;border:2px dashed #3498db;border-radius:8px;padding:20px;text-align:center;margin:0 0 25px;">
                <span style="font-size:36px;font-weight:bold;letter-spacing:8px;color:#2c3e50;">${otp}</span>
              </div>
              <p style="color:#888;font-size:13px;margin:0 0 8px;">⏱ This code expires in <strong>10 minutes</strong></p>
              <p style="color:#888;font-size:13px;margin:0 0 20px;">🆔 Institution ID: <strong>${institutionId}</strong></p>
              <hr style="border:none;border-top:1px solid #eee;margin:20px 0;">
              <p style="color:#e74c3c;font-size:13px;margin:0;">
                ⚠️ ${copy.ignore} Never share your verification code with anyone.
              </p>
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td style="background:#f8f9fa;padding:20px 40px;text-align:center;">
              <p style="color:#aaa;font-size:12px;margin:0;">University Voting System — Secure & Transparent Elections</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
    `.trim();
  }
}

// Export singleton instance
module.exports = new EmailService();
