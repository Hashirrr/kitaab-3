export interface SupportTokenResult {
  role: 'user' | 'support';
  token_request: Record<string, unknown>;
}

export interface SupportMessageRowInterface {
  support_message_id: string;
  user_id?: number;
  sender_type: boolean;
  message: string;
  created_at: Date;
}

export interface SupportMessageResult {
  id: string;
  text: string;
  ts: number;
  from_support: boolean;
}

export interface SupportConversationResult {
  user_id: number;
  last_text: string;
  last_ts: number;
  last_from_support: boolean;
}
