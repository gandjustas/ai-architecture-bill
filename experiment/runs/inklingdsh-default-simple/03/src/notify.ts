// Buyer notification stub. Not actually sent anywhere.
export function sendEmail(to: string, subject: string, body: string) {
  console.log(`[notify] to=${to} subject=${subject}`);
  return { status: 'sent', id: 'notify-' + Date.now(), to, subject };
}
