// What the host tells the page, as plain subscriptions: `on` returns the function that ends it.

export interface Signal<T> {
  on(handler: (payload: T) => void): () => void;
  emit(payload: T): void;
}

export function signal<T>(): Signal<T> {
  const handlers: ((payload: T) => void)[] = [];
  return {
    on(handler) {
      handlers.push(handler);
      return () => {
        const i = handlers.indexOf(handler);
        if (i >= 0) handlers.splice(i, 1);
      };
    },
    emit(payload) {
      // One that throws must not throw into the host's own callback: the failure surfaces as an unhandled
      // rejection, and the handlers after it are not run.
      try {
        for (const handler of [...handlers]) handler(payload);
      } catch (e) {
        void Promise.reject(e);
      }
    },
  };
}
