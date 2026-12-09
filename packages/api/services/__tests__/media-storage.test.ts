import { describe, it, expect, afterEach } from 'vitest';
import { formReviewImageKey, formReviewImageKeys, isMediaStorageConfigured, orphanFormReviewImageKeys } from '../media-storage';

describe('media-storage pure helpers', () => {
  it('keys are form-reviews/<organization>/<review>.jpg, only for rows that have an image', () => {
    expect(formReviewImageKey('o1', 'r1')).toBe('form-reviews/o1/r1.jpg');
    expect(formReviewImageKeys([
      { id: 'r1', organizationId: 'o1', hasImage: true },
      { id: 'r2', organizationId: 'o1', hasImage: false },
    ])).toEqual(['form-reviews/o1/r1.jpg']);
  });

  it('orphans: every listed key that no review with an image owns, including a key under the wrong organization', () => {
    const rows = [{ id: 'r1', organizationId: 'o1' }, { id: 'r2', organizationId: 'o2' }];
    const keys = ['form-reviews/o1/r1.jpg', 'form-reviews/o1/r2.jpg', 'form-reviews/o2/r2.jpg', 'form-reviews/o3/gone.jpg', 'form-reviews/stray.txt'];
    expect(orphanFormReviewImageKeys(keys, rows)).toEqual(['form-reviews/o1/r2.jpg', 'form-reviews/o3/gone.jpg', 'form-reviews/stray.txt']);
    expect(orphanFormReviewImageKeys([], rows)).toEqual([]);
  });

  describe('isMediaStorageConfigured', () => {
    const saved = { ...process.env };
    afterEach(() => { process.env = { ...saved }; });
    it('needs all four bucket variables', () => {
      Object.assign(process.env, { BUCKET_ENDPOINT: 'https://s3.example', BUCKET_NAME: 'b', BUCKET_ACCESS_KEY_ID: 'k', BUCKET_SECRET_ACCESS_KEY: 's' });
      expect(isMediaStorageConfigured()).toBe(true);
      delete process.env.BUCKET_SECRET_ACCESS_KEY;
      expect(isMediaStorageConfigured()).toBe(false);
    });
  });
});
