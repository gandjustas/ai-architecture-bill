// Заглушка отправки уведомлений покупателю (email/push). Реальную отправку подключать здесь.
export async function notifyCustomer(email: string, subject: string, text: string): Promise<void> {
  console.log(`[notify] to=${email} subject="${subject}" text="${text}"`);
}
