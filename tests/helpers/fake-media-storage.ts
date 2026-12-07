/**
 * In-memory stand-in for packages/api/services/media-storage (the private kinogram bucket). Use with:
 *
 *   vi.mock('../../packages/api/services/media-storage', async () => (await import('../helpers/fake-media-storage')).fakeMediaStorageModule());
 *
 * then read / reset `fakeBucket` in the test. `fakeBucket.configured = false` makes storage "not configured".
 */
import { Readable } from 'stream';
import { vi } from 'vitest';

export const fakeBucket = {
  objects: new Map<string, { body: Buffer; contentType: string }>(),
  configured: true,
  reset() {
    this.objects.clear();
    this.configured = true;
  },
};

export async function fakeMediaStorageModule() {
  // the real module's pure helpers (vi.importActual: a plain import would return this mock)
  const real = await vi.importActual<typeof import('../../packages/api/services/media-storage')>('../../packages/api/services/media-storage');
  return {
    FORM_REVIEW_IMAGE_PREFIX: real.FORM_REVIEW_IMAGE_PREFIX,
    formReviewImageKey: real.formReviewImageKey,
    formReviewImageKeys: real.formReviewImageKeys,
    formReviewImageColumns: real.formReviewImageColumns,
    isMediaStorageConfigured: () => fakeBucket.configured,
    putObject: async (key: string, body: Buffer, contentType: string) => {
      if (!fakeBucket.configured) throw new Error('Image storage is not configured');
      fakeBucket.objects.set(key, { body, contentType });
    },
    getObjectStream: async (key: string) => {
      const o = fakeBucket.configured ? fakeBucket.objects.get(key) : undefined;
      return o ? Readable.from([o.body]) : null;
    },
    deleteObject: async (key: string) => { fakeBucket.objects.delete(key); },
    deleteObjects: async (keys: string[]) => {
      for (const k of keys) fakeBucket.objects.delete(k);
      return 0;
    },
    listObjectKeys: async (prefix: string) => [...fakeBucket.objects.keys()].filter((k) => k.startsWith(prefix)),
  };
}
