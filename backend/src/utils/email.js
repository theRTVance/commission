/**
 * Email utility — wraps nodemailer with graceful degradation.
 * If SMTP is not configured, emails are logged to console only.
 *
 * Configure in backend/.env:
 *   EMAIL_HOST=smtp.gmail.com
 *   EMAIL_PORT=587
 *   EMAIL_USER=you@gmail.com
 *   EMAIL_PASS=your-app-password
 *   EMAIL_FROM=Commission <you@gmail.com>
 */

const nodemailer = require('nodemailer');

const configured = !!(
  process.env.EMAIL_HOST &&
  process.env.EMAIL_USER &&
  process.env.EMAIL_PASS
);

const transporter = configured
  ? nodemailer.createTransport({
      host:   process.env.EMAIL_HOST,
      port:   parseInt(process.env.EMAIL_PORT || '587'),
      secure: parseInt(process.env.EMAIL_PORT || '587') === 465,
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS,
      },
    })
  : null;

const FROM = process.env.EMAIL_FROM || `Commission <${process.env.EMAIL_USER || 'commission@local'}>`;

/**
 * Send an email. Silently logs if SMTP is not configured.
 * @param {string|string[]} to  Recipient email(s)
 * @param {string} subject
 * @param {string} text   Plain-text body
 * @param {string} [html] Optional HTML body
 */
async function sendEmail(to, subject, text, html) {
  const recipients = Array.isArray(to) ? to.filter(Boolean) : [to].filter(Boolean);
  if (!recipients.length) return;

  if (!configured) {
    console.log(`[EMAIL] (SMTP not configured) To: ${recipients.join(', ')} | ${subject}`);
    console.log(`[EMAIL] Body: ${text}`);
    return;
  }

  try {
    await transporter.sendMail({ from: FROM, to: recipients.join(', '), subject, text, html });
    console.log(`[EMAIL] Sent: "${subject}" → ${recipients.join(', ')}`);
  } catch (err) {
    console.error('[EMAIL] Send failed:', err.message);
  }
}

module.exports = { sendEmail, emailConfigured: configured };
