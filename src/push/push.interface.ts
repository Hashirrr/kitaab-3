export interface PushAction {
  action: string;
  title: string;
}

// What the service worker receives. Only text and buttons: no deed names or counts beyond the notification itself.
export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag?: string;
  actions?: PushAction[];
}

export interface PushSubscriptionRowInterface {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}
