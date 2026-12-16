/** Auth token issuing/verification port (outbound). Implemented in infrastructure. */
export interface AuthTokenService {
  issue(payload: { readonly userId: string; readonly email: string; readonly role: string; readonly region?: string | null }): string;
  verify(token: string): Promise<{ readonly userId: string; readonly email: string; readonly role: string; readonly region: string | null }>;
}
