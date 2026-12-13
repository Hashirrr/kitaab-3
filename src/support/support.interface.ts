export interface SupportTokenResult {
  role: 'user' | 'support';
  token_request: Record<string, unknown>;
}
