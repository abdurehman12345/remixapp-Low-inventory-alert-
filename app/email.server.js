import nodemailer from "nodemailer";

let cachedTransporter;

export function getEmailTransporter() {
  if (cachedTransporter) return cachedTransporter;

  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT || 587);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;

  if (!host || !user || !pass) {
    throw new Error("SMTP environment variables are not fully configured");
  }

  cachedTransporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
  });
  return cachedTransporter;
}

export async function sendLowStockEmail({
  to,
  productTitle,
  variantTitle,
  available,
  threshold,
}) {
  const from = process.env.SMTP_FROM || process.env.SMTP_USER;
  const transporter = getEmailTransporter();
  const subject = "⚠️ Low Stock Alert";
  const text = `Your product "${productTitle} - ${variantTitle}" is below threshold (Available: ${available}, Threshold: ${threshold}).`;

  await transporter.sendMail({ from, to, subject, text });
}


