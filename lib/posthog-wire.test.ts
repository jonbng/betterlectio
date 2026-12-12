import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorTracking } from '@posthog/core';
import { decodeError, encodeError } from './posthog-wire';

// Same builder posthog-node's edge entrypoint uses (entrypoints/index.edge.mjs).
const builder = new ErrorTracking.ErrorPropertiesBuilder(
  [
    new ErrorTracking.EventCoercer(),
    new ErrorTracking.ErrorCoercer(),
    new ErrorTracking.ObjectCoercer(),
    new ErrorTracking.StringCoercer(),
    new ErrorTracking.PrimitiveCoercer(),
  ],
  ErrorTracking.createStackParser('node:javascript', ErrorTracking.nodeStackLineParser),
);

function build(value: unknown, synthetic: Error) {
  return builder.buildFromUnknown(value, { syntheticException: synthetic });
}

function roundTrip(value: unknown): unknown {
  // Chrome serialises runtime messages as JSON.
  return decodeError(JSON.parse(JSON.stringify(encodeError(value))));
}

class CustomError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CustomError';
  }
}

class Thing {
  constructor(public a = 1, public b = 'x') {}
}

const cases: Array<[string, () => unknown]> = [
  ['plain Error', () => new Error('boom')],
  ['TypeError', () => new TypeError('x is not a function')],
  ['custom subclass', () => new CustomError('custom')],
  ['error with cause', () => new Error('outer', { cause: new RangeError('inner') })],
  ['error with string cause', () => new Error('outer', { cause: 'just text' })],
  ['error without stack', () => { const e = new Error('nostack'); e.stack = undefined; return e; }],
  ['DOMException', () => new DOMException('The user aborted', 'NotAllowedError')],
  ['string', () => 'TypeError: something failed'],
  ['plain string', () => 'something failed'],
  ['number', () => 42],
  ['NaN', () => Number.NaN],
  ['boolean', () => false],
  ['null', () => null],
  ['undefined', () => undefined],
  ['bigint', () => BigInt(7)],
  ['plain object with message', () => ({ message: 'obj failed', code: 3 })],
  ['plain object with name', () => ({ name: 'PostgrestError', message: 'denied', details: null })],
  ['plain object keys only', () => ({ zeta: 1, alpha: 2, beta: { nested: true } })],
  ['empty object', () => ({})],
  ['class instance', () => new Thing()],
  ['null-prototype object', () => Object.assign(Object.create(null), { a: 1 })],
  ['object wrapping an error', () => ({ reason: 'x', error: new Error('wrapped') })],
  ['object with severity level', () => ({ message: 'warn me', level: 'warning' })],
  ['object with stack string', () => ({ message: 'm', stack: 'Error: m\n    at foo (chrome-extension://abc/content-scripts/content.js:1:200)' })],
  ['Event', () => new Event('error')],
];

for (const [name, make] of cases) {
  test(`exception wire round trip preserves posthog properties: ${name}`, () => {
    const synthetic = new Error('PostHog syntheticException');
    const value = make();
    const original = build(value, synthetic);
    const decoded = build(roundTrip(value), synthetic);
    assert.deepEqual(decoded, original);
  });
}

test('a real content-script stack keeps identical frames', () => {
  const err = new Error('frame test');
  err.stack = [
    'Error: frame test',
    '    at injectPage (chrome-extension://abcdef/content-scripts/content.js:1:12345)',
    '    at async main (chrome-extension://abcdef/content-scripts/content.js:1:999)',
  ].join('\n');
  const synthetic = new Error('PostHog syntheticException');
  assert.deepEqual(build(roundTrip(err), synthetic), build(err, synthetic));
});
