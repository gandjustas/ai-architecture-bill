/** Ошибка с HTTP-статусом, безопасная для отдачи клиенту. */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}
