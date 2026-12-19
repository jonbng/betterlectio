import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  DOKUMENTER_LARGE_FILE_WARN_BYTES,
  buildDocumentSearchFields,
  isLargeForLectio,
  isUploadTooLarge,
} from './dokumenter-actions';
import { LectioUploadError } from './lectio-file-upload';

const HIDDEN = {
  __VIEWSTATEX: 'vs',
  __EVENTVALIDATION: 'ev',
  's$m$Content$Content$FolderTreeView$folders': 'S1000__',
};

describe('document search postback fields', () => {
  test('searches all folders by default: the scope checkbox is not sent', () => {
    const fields = buildDocumentSearchFields(HIDDEN, 'noter');
    assert.equal(fields.__EVENTTARGET, 's$m$Content$Content$SearchBtn');
    assert.equal(fields.__EVENTARGUMENT, '');
    assert.equal(fields['s$m$Content$Content$SearchTb$tb'], 'noter');
    assert.equal(fields['s$m$Content$Content$FolderTreeView$folders'], 'S1000__');
    assert.equal(fields.__VIEWSTATEX, 'vs');
    assert.equal('s$m$Content$Content$searchJustThisFolderCb' in fields, false);
  });

  test('"Søg kun i denne mappe" sends the checkbox as on', () => {
    const fields = buildDocumentSearchFields(HIDDEN, 'noter', { justThisFolder: true });
    assert.equal(fields['s$m$Content$Content$searchJustThisFolderCb'], 'on');
  });

  test('an unticked scope never inherits a stale value from the page', () => {
    const fields = buildDocumentSearchFields(
      { ...HIDDEN, 's$m$Content$Content$searchJustThisFolderCb': 'on' },
      'noter',
      { justThisFolder: false },
    );
    assert.equal('s$m$Content$Content$searchJustThisFolderCb' in fields, false);
  });

  test('does not mutate the hidden fields it was given', () => {
    const hidden = { ...HIDDEN };
    buildDocumentSearchFields(hidden, 'noter', { justThisFolder: true });
    assert.deepEqual(hidden, HIDDEN);
  });
});

describe('upload size handling', () => {
  test('warns only above 20 MB', () => {
    assert.equal(DOKUMENTER_LARGE_FILE_WARN_BYTES, 20 * 1024 * 1024);
    assert.equal(isLargeForLectio({ size: 20 * 1024 * 1024 }), false);
    assert.equal(isLargeForLectio({ size: 20 * 1024 * 1024 + 1 }), true);
    assert.equal(isLargeForLectio({ size: 3 * 1024 * 1024 }), false);
  });

  test('recognizes HTTP 413 from the shared uploader', () => {
    const tooLarge = new LectioUploadError('File upload failed with HTTP 413', 'http_error', {
      failure_code: 'http_error', http_status: 413, file_mime_type: 'application/pdf', file_size_bucket: '10-50MB',
    });
    assert.equal(isUploadTooLarge(tooLarge), true);
  });

  test('other upload failures are not reported as too large', () => {
    const serverError = new LectioUploadError('File upload failed with HTTP 500', 'http_error', {
      failure_code: 'http_error', http_status: 500,
    });
    const rejected = new LectioUploadError('Lectio rejected the file upload', 'lectio_rejected', {
      failure_code: 'lectio_rejected',
    });
    assert.equal(isUploadTooLarge(serverError), false);
    assert.equal(isUploadTooLarge(rejected), false);
    assert.equal(isUploadTooLarge(new Error('HTTP 413')), false);
    assert.equal(isUploadTooLarge(undefined), false);
  });
});
