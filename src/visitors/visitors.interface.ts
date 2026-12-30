export type VisitorAnalyticsType = 'summary' | 'users_association' | 'messages_association' | 'emails_association' | 'visitors_table' | 'visitor_messages_table' | 'visitor_emails_table';

export interface VisitorEmailsQueryInterface {
  id: number;
  email: string;
  is_new: boolean;
  created_at: Date;
  timezone: string;
  visitor_id: number;
};

export interface VisitorMessagesQueryInterface {
  id: number;
  name: string;
  email: string;
  phone: string;
  subject: string;
  message: string;
  created_at: Date;
  timezone: string;
  visitor_id: number;
};

export interface TrackVisitorsQueryInterface {
  number_of_visits: number;
};

export interface AnalyticsSummaryResponse {
  summary: {
    clicks: number;
    navigations: number;
    visitors: number;
    visits: number;
  };
  device_distribution: Array<{ device_type: string; count: number }>;
  timezones: Array<{ timezone: string; count: number }>;
};

export interface AnalyticsAssociationResponse<T> {
  details: T[];
};

export interface AnalyticsTableResponse<T> {
  rows: T[];
  total: number;
};