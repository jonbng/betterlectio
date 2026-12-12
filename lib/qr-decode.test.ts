import assert from 'node:assert/strict';
import { test } from 'node:test';
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import {
  QR_DECODE_MESSAGE_TYPE,
  base64ToBytes,
  bytesToBase64,
  readQrDecodeMessage,
} from './qr-decode';

function renderQrRgba(text: string, scale = 4, margin = 4) {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const size = qr.modules.size;
  const dim = (size + margin * 2) * scale;
  const data = new Uint8ClampedArray(dim * dim * 4).fill(255);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!qr.modules.get(y, x)) continue;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const px = ((y + margin) * scale + dy) * dim + (x + margin) * scale + dx;
          data[px * 4] = 0;
          data[px * 4 + 1] = 0;
          data[px * 4 + 2] = 0;
        }
      }
    }
  }
  return { data, width: dim, height: dim };
}

test('base64 round trip is lossless for all byte values', () => {
  const bytes = new Uint8ClampedArray(70_000);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31) & 0xff;
  assert.deepEqual(base64ToBytes(bytesToBase64(bytes)), bytes);
});

test('a QR image decodes identically after crossing the message boundary', () => {
  const text = 'https://www.lectio.dk/lectio/94/LandingPageQrCode.aspx?qrid=abc123&userid=456';
  const image = renderQrRgba(text);
  const direct = jsQR(image.data, image.width, image.height)?.data;
  assert.equal(direct, text);

  const wire = JSON.parse(JSON.stringify({
    type: QR_DECODE_MESSAGE_TYPE,
    width: image.width,
    height: image.height,
    rgba: bytesToBase64(image.data),
  }));
  const received = readQrDecodeMessage(wire);
  assert.ok(received);
  assert.equal(jsQR(received.data, received.width, received.height)?.data, direct);
});

test('rejects malformed decode requests', () => {
  assert.equal(readQrDecodeMessage({ type: 'other' }), null);
  assert.equal(readQrDecodeMessage({ type: QR_DECODE_MESSAGE_TYPE, width: 2, height: 2, rgba: bytesToBase64(new Uint8Array(3)) }), null);
  assert.equal(readQrDecodeMessage({ type: QR_DECODE_MESSAGE_TYPE, width: -1, height: 2, rgba: '' }), null);
  assert.equal(readQrDecodeMessage({ type: QR_DECODE_MESSAGE_TYPE, width: 1.5, height: 2, rgba: '' }), null);
});
