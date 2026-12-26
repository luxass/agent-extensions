import type {
  ExtensionContext,
  ExtensionEvent,
  ExtensionHandler,
} from "@earendil-works/pi-coding-agent";

type Handler = ExtensionHandler<ExtensionEvent, unknown>;

export function createExtensionEvents() {
  const handlers = new Map<string, Handler[]>();
  return {
    on: (type: string, handler: Handler) => {
      handlers.set(type, [...(handlers.get(type) ?? []), handler]);
    },
    emit: async (event: ExtensionEvent, ctx: ExtensionContext) => {
      let result: unknown;
      for (const handler of handlers.get(event.type) ?? []) {
        result = await handler(event, ctx);
      }
      return result;
    },
  };
}
