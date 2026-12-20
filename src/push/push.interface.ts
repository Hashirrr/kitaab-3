export interface PushAction {
  action: string;
  title: string;
  // A page inside the app that this button opens. Without it the button opens the notification's own page.
  url?: string;
}

// What the service worker receives. Only text and buttons: no deed names or counts beyond the notification itself.
export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag?: string;
  actions?: PushAction[];
  // Lets one button do its job without opening the app: the service worker posts the token to the endpoint.
  quick_action?: PushQuickAction;
}

export interface PushQuickAction {
  action: string;
  endpoint: string;
  token: string;
}

export interface PushToUser {
  user_id: number;
  payload: PushPayload;
}

export interface PushSubscriptionRowInterface {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}
