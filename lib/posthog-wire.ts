/**
 * Wire format between content scripts and the background PostHog client.
 *
 * Content scripts keep all gating, sampling, sanitising and auto-property
 * logic (lib/posthog.ts) but no longer bundle posthog-node: the final calls
 * are forwarded to the background, which owns the single SDK client
 * (lib/posthog-node-sink.ts). Must stay dependency-free so it adds nothing
 * noticeable to the content-script bundles.
 *
 * Errors cannot cross `runtime.sendMessage` (Chrome JSON-serialises
 * messages), so `encodeError` captures exactly the fields posthog-node's
 * coercers read (see @posthog/core error-tracking/coercers) and the
 * background rebuilds an equivalent value with `decodeError`.
 */

export const POSTHOG_MESSAGE_TYPE = 'bl-ph:call';

export type WireError =
  | { k: 'error'; name: string; message: string; stack?: string; cause?: WireError }
  | { k: 'event'; ctor: string; keys: string[] }
  | {
      k: 'object';
      ctor?: string;
      keys: string[];
      name?: unknown;
      message?: unknown;
      stack?: unknown;
      stacktrace?: unknown;
      level?: unknown;
    }
  | { k: 'string'; v: string }
  | { k: 'prim'; t: 'number' | 'boolean' | 'null' | 'undefined' | 'bigint' | 'symbol'; v?: string | number | boolean };

export type PostHogWireCall =
  | {
      op: 'capture';
      distinctId: string;
      event: string;
      properties: Record<string, unknown>;
      timestamp: string;
    }
  | { op: 'identify'; distinctId: string; properties: Record<string, unknown> }
  | {
      op: 'exception';
      error: WireError;
      distinctId: string;
      properties: Record<string, unknown>;
      /** The sending bundle's posthog-cli chunk ids, for source-map lookup. */
      chunkIds?: Record<string, string>;
      debugIds?: Record<string, string>;
    }
  | { op: 'flush' };

export interface PostHogWireMessage {
  type: typeof POSTHOG_MESSAGE_TYPE;
  call: PostHogWireCall;
}

const MAX_CAUSE_DEPTH = 8;

function toStringTag(value: unknown): string {
  return Object.prototype.toString.call(value);
}

/** Mirrors @posthog/core `isError`. */
function isErrorLike(value: unknown): boolean {
  switch (toStringTag(value)) {
    case '[object Error]':
    case '[object Exception]':
    case '[object DOMException]':
    case '[object DOMError]':
    case '[object WebAssembly.Exception]':
      return true;
    default:
      return value instanceof Error;
  }
}

function isEventLike(value: unknown): boolean {
  try {
    return typeof Event !== 'undefined' && value instanceof Event;
  } catch {
    return false;
  }
}

function ownKeys(value: object): string[] {
  try {
    return Object.keys(value);
  } catch {
    return [];
  }
}

function constructorName(value: object): string | undefined {
  try {
    const proto = Object.getPrototypeOf(value);
    return proto ? proto.constructor?.name : undefined;
  } catch {
    return undefined;
  }
}

function errorStack(err: { stack?: unknown; stacktrace?: unknown }): string | undefined {
  try {
    if (typeof err.stacktrace === 'string' && err.stacktrace.length > 0) return err.stacktrace;
    return typeof err.stack === 'string' && err.stack.length > 0 ? err.stack : undefined;
  } catch {
    return undefined;
  }
}

function plainField(value: unknown): unknown {
  // Only strings are read by the coercers; anything else just has to stay
  // "not a string" after the round trip.
  return typeof value === 'string' ? value : value === undefined ? undefined : null;
}

/** Encode any thrown value into a JSON-safe descriptor. */
export function encodeError(value: unknown, depth = 0): WireError {
  try {
    if (isEventLike(value)) {
      const evt = value as Event;
      return { k: 'event', ctor: evt.constructor?.name || 'Event', keys: ownKeys(evt) };
    }
    if (isErrorLike(value)) {
      const err = value as Error & { cause?: unknown; stacktrace?: unknown };
      const rawMessage = err.message as unknown;
      const message =
        rawMessage && typeof rawMessage === 'object'
        && typeof (rawMessage as { error?: { message?: unknown } }).error?.message === 'string'
          ? String((rawMessage as { error: { message: string } }).error.message)
          : String(rawMessage);
      return {
        k: 'error',
        name: err.name || err.constructor?.name || 'Error',
        message,
        stack: errorStack(err),
        cause: err.cause && depth < MAX_CAUSE_DEPTH ? encodeError(err.cause, depth + 1) : undefined,
      };
    }
    if (typeof value === 'object' && value !== null) {
      const obj = value as Record<string, unknown>;
      // ObjectCoercer reports the first own enumerable Error-valued property.
      for (const key of ownKeys(obj)) {
        if (isErrorLike(obj[key])) return encodeError(obj[key], depth);
      }
      return {
        k: 'object',
        ctor: constructorName(obj),
        keys: ownKeys(obj),
        name: 'name' in obj ? plainField(obj.name) : undefined,
        message: 'message' in obj ? plainField(obj.message) : undefined,
        stack: plainField(obj.stack),
        stacktrace: plainField(obj.stacktrace),
        level: plainField(obj.level),
      };
    }
    if (typeof value === 'string') return { k: 'string', v: value };
    if (value === null) return { k: 'prim', t: 'null' };
    if (value === undefined) return { k: 'prim', t: 'undefined' };
    if (typeof value === 'number') return { k: 'prim', t: 'number', v: String(value) };
    if (typeof value === 'boolean') return { k: 'prim', t: 'boolean', v: value };
    if (typeof value === 'bigint') return { k: 'prim', t: 'bigint', v: value.toString() };
    if (typeof value === 'symbol') return { k: 'prim', t: 'symbol', v: value.description ?? '' };
    return { k: 'string', v: String(value) };
  } catch {
    return { k: 'string', v: 'Unserializable exception' };
  }
}

function namedClass<T extends abstract new (...args: never[]) => object>(name: string, Base?: T): new () => object {
  const holder = Base
    ? { [name]: class extends (Base as unknown as new (type: string) => object) { constructor() { super('error'); } } }
    : { [name]: class {} };
  return holder[name] as new () => object;
}

/** Rebuild a value that posthog-node coerces the same way as the original. */
export function decodeError(wire: WireError | undefined): unknown {
  if (!wire || typeof wire !== 'object') return wire;
  switch (wire.k) {
    case 'error': {
      const err = new Error(wire.message) as Error & { cause?: unknown };
      err.name = wire.name;
      if (wire.stack === undefined) {
        // The original had no stack: let posthog fall back to its synthetic one.
        try { Object.defineProperty(err, 'stack', { value: undefined, configurable: true, writable: true }); } catch { /* ignore */ }
      } else {
        err.stack = wire.stack;
      }
      if (wire.cause !== undefined) err.cause = decodeError(wire.cause);
      return err;
    }
    case 'event': {
      if (typeof Event === 'undefined') {
        const obj = Object.create(namedClass(wire.ctor).prototype) as Record<string, unknown>;
        for (const key of wire.keys) obj[key] = null;
        return obj;
      }
      const Ctor = namedClass(wire.ctor, Event as unknown as abstract new () => object);
      const evt = new Ctor() as Record<string, unknown>;
      for (const key of wire.keys) {
        if (!Object.prototype.hasOwnProperty.call(evt, key)) evt[key] = null;
      }
      return evt;
    }
    case 'object': {
      const obj: Record<string, unknown> =
        wire.ctor && wire.ctor !== 'Object'
          ? Object.create(namedClass(wire.ctor).prototype)
          : wire.ctor === undefined ? Object.create(null) : {};
      for (const key of wire.keys) obj[key] = null;
      for (const field of ['name', 'message', 'stack', 'stacktrace', 'level'] as const) {
        if (wire[field] !== undefined) obj[field] = wire[field];
      }
      return obj;
    }
    case 'string':
      return wire.v;
    case 'prim':
      switch (wire.t) {
        case 'null': return null;
        case 'undefined': return undefined;
        case 'number': return Number(wire.v);
        case 'boolean': return Boolean(wire.v);
        case 'bigint':
          try { return BigInt(String(wire.v)); } catch { return String(wire.v); }
        case 'symbol': return Symbol(String(wire.v ?? ''));
      }
  }
  return undefined;
}
