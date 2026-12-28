// This device's notifications (HYPER-34): the browser behind one port, and the server's three requests.
import type { Answer } from '../../api/accounts';
import type { Language } from '../../i18n/strings';

/** A place of the client that a notification without a room opens: the external access section (HYPER-52). */
export type PushPlace = 'external';
export const isPushPlace = (value: unknown): value is PushPlace => value === 'external';

export type PushPermission = 'default' | 'granted' | 'denied';
export type PushPort = {
  permission: () => PushPermission;
  requestPermission: () => Promise<PushPermission>;
  /** This device's subscription. Registers no worker. */
  current: () => Promise<PushSubscriptionJSON | null>;
  /** Registers the worker and subscribes anew with the server's key. */
  subscribe: (publicKey: string) => Promise<PushSubscriptionJSON>;
  unsubscribe: () => Promise<void>;
  /** The rooms and conversations of the notifications pressed while this page is open. */
  onOpenRoom: (open: (room: string, conversation?: string) => void) => () => void;
  /** The places of the notifications pressed while this page is open. */
  onOpenPlace: (open: (place: PushPlace) => void) => () => void;
};

export type PushScope = {
  Notification?: { permission: PushPermission; requestPermission: () => Promise<PushPermission> };
  PushManager?: unknown;
  navigator: { serviceWorker?: ServiceWorkerContainer };
};

/** The adapter over this browser, or nothing when it cannot show pushed notifications. */
export function browserPush(scope = window as unknown as PushScope): PushPort | undefined {
  const { Notification: notifications, PushManager: manager } = scope;
  const workers = scope.navigator.serviceWorker;
  if (!notifications || !manager || !workers) return undefined;
  const subscription = async () => (await workers.getRegistration('/'))?.pushManager.getSubscription();
  function onMessage(receive: (event: MessageEvent) => void) {
    workers!.addEventListener('message', receive);
    workers!.startMessages?.();
    return () => workers!.removeEventListener('message', receive);
  }
  return {
    permission: () => notifications.permission,
    requestPermission: () => notifications.requestPermission(),
    current: async () => (await subscription())?.toJSON() ?? null,
    async subscribe(publicKey) {
      await workers.register('/sw.js', { scope: '/' });
      // A subscription needs an active worker, and one made with another key is refused.
      const registration = await workers.ready;
      await (await registration.pushManager.getSubscription())?.unsubscribe();
      const made = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
      return made.toJSON();
    },
    async unsubscribe() {
      await (await subscription())?.unsubscribe();
    },
    onOpenRoom: (open) => onMessage(({ data }) => {
      if (typeof data?.room !== 'string') return;
      if (typeof data.conversation === 'string') open(data.room, data.conversation);
      else open(data.room);
    }),
    onOpenPlace: (open) => onMessage(({ data }) => {
      if (isPushPlace(data?.open)) open(data.open);
    }),
  };
}

/** What the server has of this device. */
export type PushState = { publicKey: string; on: boolean };

export function readPushState(data: unknown): PushState | undefined {
  const { publicKey, on } = (data ?? {}) as Partial<PushState>;
  return typeof publicKey === 'string' && typeof on === 'boolean' ? { publicKey, on } : undefined;
}

export type PushRequests = {
  load: () => Promise<Answer<PushState>>;
  save: (body: { subscription: PushSubscriptionJSON; language: Language }) => Promise<Answer>;
  remove: () => Promise<Answer>;
};
/** `on` is what the server has, absent when it could not be read. `refusal` is the server's reason. */
export type PushChange = { on?: boolean; failed: boolean; refusal?: string };

export function createPushControl(port: PushPort, requests: PushRequests, language: () => Language) {
  // One change at a time, so a later one is never overtaken by an earlier one.
  let last: Promise<unknown> = Promise.resolve();
  function inTurn<T>(change: () => Promise<T>): Promise<T> {
    const next = last.then(change);
    last = next.catch(() => {});
    return next;
  }

  async function failure(refusal?: string): Promise<PushChange> {
    const now = await requests.load();
    if (now.ok && !now.data.on) await port.unsubscribe().catch(() => {});
    return { on: now.ok ? now.data.on : undefined, failed: true, refusal };
  }

  return {
    permission: port.permission,
    onOpenRoom: port.onOpenRoom,
    onOpenPlace: port.onOpenPlace,
    read: () => requests.load(),

    turnOn(): Promise<PushChange> {
      // The browser asks only on a press, so nothing is awaited before the question.
      const asked = port.requestPermission();
      return inTurn(async () => {
        try {
          if (await asked !== 'granted') return { on: false, failed: false };
          const before = await requests.load();
          if (!before.ok) return await failure(before.refusal);
          const subscription = await port.subscribe(before.data.publicKey);
          const saved = await requests.save({ subscription, language: language() });
          return saved.ok ? { on: true, failed: false } : await failure(saved.refusal);
        } catch {
          return await failure();
        }
      });
    },

    turnOff: (): Promise<PushChange> => inTurn(async () => {
      const removed = await requests.remove();
      if (!removed.ok) return failure(removed.refusal);
      // The server sends nothing any more, whatever the browser answers.
      await port.unsubscribe().catch(() => {});
      return { on: false, failed: false };
    }),

    /** Sends the subscription again, for a device that is on, so its notifications follow the language. */
    resend: () => inTurn(async () => {
      try {
        const subscription = await port.current();
        if (!subscription) return;
        const now = await requests.load();
        if (now.ok && now.data.on) await requests.save({ subscription, language: language() });
      } catch { /* The next change of the language or turning on again sends it. */ }
    }),
  };
}

export type PushControl = ReturnType<typeof createPushControl>;
