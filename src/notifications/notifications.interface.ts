export type NotificationType = 'deed_recommendation' | 'unread_support_message' | 'daily_reminder' | 'new_feature';

export interface NotificationRowInterface {
  id: string;
  type: NotificationType;
  title: string;
  description: string;
  data: Record<string, unknown> | null;
  read_at: Date | null;
  created_at: Date;
}

export interface NotificationResult {
  id: string;
  type: NotificationType;
  title: string;
  description: string;
  data: Record<string, unknown> | null;
  read_at: Date | null;
  created_at: Date;
}

export interface UnreadCountResult {
  count: number;
}

export interface CreateRecommendationsResult {
  created: number;
}

export interface SameAsYesterdayResult {
  copied: number;
}

export interface CreateNotificationResult {
  created: number;
}
