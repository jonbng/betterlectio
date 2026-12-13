/**
 * Minimal, dependency-free replacement for the small zod subset that
 * lib/settings-storage.ts used (object / boolean / number / enum /
 * array(string) / .default). zod v4 added ~85 KB to every content script
 * that is re-parsed on each Lectio navigation, for one settings schema.
 *
 * Behaviour mirrors zod 4 exactly, including failure output, so callers and
 * telemetry are unchanged: unknown keys are stripped, `.default()` applies
 * only to `undefined` and returns a shallow clone, numbers reject NaN and
 * ±Infinity, every issue is collected (not just the first), and a failed
 * parse throws an Error named `ZodError` whose message is zod's
 * pretty-printed issue list. lib/settings-schema.test.ts checks all of this
 * differentially against zod itself.
 */

type PathSegment = string | number;

export interface SchemaIssue {
  code: 'invalid_type' | 'invalid_value';
  expected?: string;
  received?: string;
  values?: readonly unknown[];
  path: PathSegment[];
  message: string;
}

type RawIssue = Omit<SchemaIssue, 'path' | 'message'> & { input: unknown; path: PathSegment[] };

type Runner<T> = (input: unknown, path: PathSegment[], issues: RawIssue[]) => T;

export interface Schema<T> {
  readonly _run: Runner<T>;
  parse(input: unknown): T;
  safeParse(input: unknown): { success: true; data: T } | { success: false; error: ZodError };
  default(value: T): Schema<T>;
}

export type Infer<S> = S extends Schema<infer T> ? T : never;

export class ZodError extends Error {
  readonly issues: SchemaIssue[];

  constructor(issues: SchemaIssue[]) {
    super(JSON.stringify(issues, (_key, value) => (typeof value === 'bigint' ? value.toString() : value), 2));
    this.name = 'ZodError';
    this.issues = issues;
  }
}

// ── zod util / en-locale ports ──────────────────────────────────────

function isObject(data: unknown): data is Record<string, unknown> {
  return typeof data === 'object' && data !== null && !Array.isArray(data);
}

function isPlainObject(o: unknown): o is Record<string, unknown> {
  if (!isObject(o)) return false;
  const ctor = (o as { constructor?: unknown }).constructor;
  if (ctor === undefined) return true;
  if (typeof ctor !== 'function') return true;
  const prot = (ctor as { prototype?: unknown }).prototype;
  if (!isObject(prot)) return false;
  if (Object.prototype.hasOwnProperty.call(prot, 'isPrototypeOf') === false) return false;
  return true;
}

function shallowClone<T>(o: T): T {
  if (isPlainObject(o)) return { ...(o as Record<string, unknown>) } as T;
  if (Array.isArray(o)) return [...o] as T;
  if (o instanceof Map) return new Map(o) as T;
  if (o instanceof Set) return new Set(o) as T;
  return o;
}

function parsedType(data: unknown): string {
  const t = typeof data;
  switch (t) {
    case 'number':
      return Number.isNaN(data) ? 'nan' : 'number';
    case 'object': {
      if (data === null) return 'null';
      if (Array.isArray(data)) return 'array';
      const obj = data as { constructor?: { name?: string } };
      if (obj && Object.getPrototypeOf(obj) !== Object.prototype && 'constructor' in obj && obj.constructor) {
        return obj.constructor.name as string;
      }
    }
  }
  return t;
}

function typeName(type: string, input?: unknown): string {
  if (type === 'number' && typeof input === 'number' && !Number.isFinite(input)) return String(input);
  return type === 'nan' ? 'NaN' : type;
}

function stringifyPrimitive(value: unknown): string {
  if (typeof value === 'bigint') return `${value.toString()}n`;
  if (typeof value === 'string') return `"${value}"`;
  return `${value as string}`;
}

function issueMessage(issue: RawIssue): string {
  if (issue.code === 'invalid_type') {
    return `Invalid input: expected ${typeName(issue.expected!)}, received ${typeName(parsedType(issue.input), issue.input)}`;
  }
  const values = issue.values ?? [];
  if (values.length === 1) return `Invalid input: expected ${stringifyPrimitive(values[0])}`;
  return `Invalid option: expected one of ${values.map(stringifyPrimitive).join('|')}`;
}

function finalize(raw: RawIssue[]): SchemaIssue[] {
  return raw.map((issue) => {
    const out: Record<string, unknown> = {};
    if (issue.expected !== undefined) out.expected = issue.expected;
    out.code = issue.code;
    if (issue.received !== undefined) out.received = issue.received;
    if (issue.values !== undefined) out.values = issue.values;
    out.path = issue.path;
    out.message = issueMessage(issue);
    return out as unknown as SchemaIssue;
  });
}

// ── Builders ────────────────────────────────────────────────────────

function makeSchema<T>(run: Runner<T>): Schema<T> {
  const schema: Schema<T> = {
    _run: run,
    safeParse(input) {
      const issues: RawIssue[] = [];
      const data = run(input, [], issues);
      if (issues.length > 0) return { success: false, error: new ZodError(finalize(issues)) };
      return { success: true, data };
    },
    parse(input) {
      const result = schema.safeParse(input);
      if (!result.success) throw result.error;
      return result.data;
    },
    default(value) {
      return makeSchema<T>((input, path, issues) => {
        if (input === undefined) return shallowClone(value);
        const out = run(input, path, issues);
        return out === undefined ? shallowClone(value) : out;
      });
    },
  };
  return schema;
}

/**
 * Lenient field: `coerce` maps any input (incl. `undefined`) to a valid
 * value and never reports an issue, so a malformed synced value can never
 * fail the whole settings parse (zod equivalent: `.catch(fallback)`).
 */
export function lenient<T>(coerce: (input: unknown) => T): Schema<T> {
  return makeSchema((input) => coerce(input));
}

export function boolean(): Schema<boolean> {
  return makeSchema((input, path, issues) => {
    if (typeof input !== 'boolean') issues.push({ expected: 'boolean', code: 'invalid_type', input, path });
    return input as boolean;
  });
}

export function number(): Schema<number> {
  return makeSchema((input, path, issues) => {
    if (typeof input === 'number' && !Number.isNaN(input) && Number.isFinite(input)) return input;
    const received = typeof input === 'number'
      ? Number.isNaN(input) ? 'NaN' : String(input)
      : undefined;
    issues.push({ expected: 'number', code: 'invalid_type', ...(received ? { received } : {}), input, path });
    return input as number;
  });
}

export function string(): Schema<string> {
  return makeSchema((input, path, issues) => {
    if (typeof input !== 'string') issues.push({ expected: 'string', code: 'invalid_type', input, path });
    return input as string;
  });
}

export function enumOf<const V extends readonly string[]>(values: V): Schema<V[number]> {
  const set = new Set<unknown>(values);
  const list = [...values];
  return makeSchema((input, path, issues) => {
    if (!set.has(input)) issues.push({ code: 'invalid_value', values: list, input, path });
    return input as V[number];
  });
}

export function array<T>(element: Schema<T>): Schema<T[]> {
  return makeSchema((input, path, issues) => {
    if (!Array.isArray(input)) {
      issues.push({ expected: 'array', code: 'invalid_type', input, path });
      return input as T[];
    }
    const out = new Array<T>(input.length);
    for (let i = 0; i < input.length; i++) out[i] = element._run(input[i], [...path, i], issues);
    return out;
  });
}

export function object<Shape extends Record<string, Schema<unknown>>>(
  shape: Shape,
): Schema<{ [K in keyof Shape]: Infer<Shape[K]> }> {
  const keys = Object.keys(shape);
  return makeSchema((input, path, issues) => {
    if (!isObject(input)) {
      issues.push({ expected: 'object', code: 'invalid_type', input, path });
      return input as never;
    }
    const out: Record<string, unknown> = {};
    for (const key of keys) {
      if (key === '__proto__') continue;
      out[key] = shape[key]._run(input[key], [...path, key], issues);
    }
    return out as never;
  });
}
