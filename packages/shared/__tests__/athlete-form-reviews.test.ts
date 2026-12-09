import { describe, it, expect } from 'vitest';
import {
  youtubeVideoId, youtubeCanonicalUrl, formReviewCreateSchema, formReviewUpdateSchema, SPRINT_PHASES,
  FORM_REVIEW_CUE_MAX, FORM_REVIEW_TITLE_MAX, FORM_REVIEW_RUN_ID_MAX, runLinkIssue, videoOrImageIssue,
} from '../athlete-form-reviews';

const ID = 'dQw4w9WgXcQ';

describe('youtubeVideoId', () => {
  const accepted: Array<[string, string]> = [
    [`https://www.youtube.com/watch?v=${ID}`, ID],
    [`https://youtube.com/watch?v=${ID}`, ID],
    [`https://m.youtube.com/watch?v=${ID}`, ID],
    [`https://www.youtube.com/watch?v=${ID}&list=PL123&t=42s`, ID],
    [`https://www.youtube.com/watch?list=PL123&v=${ID}`, ID],
    [`https://youtu.be/${ID}`, ID],
    [`https://youtu.be/${ID}?t=10`, ID],
    [`https://www.youtube.com/shorts/${ID}`, ID],
    [`https://youtube.com/shorts/${ID}?feature=share`, ID],
    [`  https://youtu.be/${ID}  `, ID],
    [`https://YOUTU.BE/${ID}`, ID],
    ['https://youtu.be/a_b-c1234AB', 'a_b-c1234AB'],
  ];
  it.each(accepted)('accepts %s', (url, id) => expect(youtubeVideoId(url)).toBe(id));

  const rejected = [
    `http://www.youtube.com/watch?v=${ID}`,
    `https://music.youtube.com/watch?v=${ID}`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
    `https://vimeo.com/${ID}`,
    `https://evil.com/watch?v=${ID}`,
    `https://youtube.com.evil.com/watch?v=${ID}`,
    `https://evil.com/?u=youtube.com/watch?v=${ID}`,
    `https://user:pass@www.youtube.com/watch?v=${ID}`,
    `https://user@youtu.be/${ID}`,
    `https://www.youtube.com/watch?v=short`,
    `https://www.youtube.com/watch?v=${ID}x`,
    `https://www.youtube.com/watch?v=bad!id!bad`,
    `https://www.youtube.com/watch`,
    `https://youtu.be/`,
    `https://youtu.be/${ID}/extra`,
    `https://www.youtube.com/shorts/`,
    `https://www.youtube.com/embed/${ID}`,
    `https://www.youtube.com/playlist?list=PL123`,
    `javascript:alert(1)`,
    'not a url',
    '',
  ];
  it.each(rejected)('rejects %s', (url) => expect(youtubeVideoId(url)).toBeNull());

  it('builds the canonical url from the id', () => {
    expect(youtubeCanonicalUrl(ID)).toBe(`https://www.youtube.com/watch?v=${ID}`);
    expect(youtubeCanonicalUrl(youtubeVideoId(`https://youtu.be/${ID}?t=5`)!)).toBe(`https://www.youtube.com/watch?v=${ID}`);
  });
});

describe('formReviewCreateSchema', () => {
  const org = '11111111-1111-4111-8111-111111111111';
  const valid = {
    organizationId: org, videoUrl: `https://youtu.be/${ID}`, title: 'Start drive', reviewedOn: '2026-11-01', mediaReleaseConfirmed: true,
  };

  it('accepts a minimal body and the optional fields', () => {
    expect(formReviewCreateSchema.parse(valid)).toMatchObject({ title: 'Start drive' });
    const full = formReviewCreateSchema.parse({ ...valid, sprintPhase: 'max_velocity', cue: 'Tall hips', drill: 'A-skips', summary: 'Posture', eventId: org });
    expect(full.sprintPhase).toBe('max_velocity');
  });

  it('knows the five sprint phases', () => {
    expect(SPRINT_PHASES).toEqual(['start', 'acceleration', 'transition', 'max_velocity', 'other']);
  });

  it('requires mediaReleaseConfirmed to be literally true', () => {
    for (const v of [false, undefined, 'true', 1]) {
      expect(formReviewCreateSchema.safeParse({ ...valid, mediaReleaseConfirmed: v }).success, String(v)).toBe(false);
    }
  });

  it('rejects a non-YouTube url, a client-supplied videoId and unknown keys', () => {
    expect(formReviewCreateSchema.safeParse({ ...valid, videoUrl: 'https://vimeo.com/123' }).success).toBe(false);
    expect(formReviewCreateSchema.safeParse({ ...valid, videoId: ID }).success).toBe(false);
    expect(formReviewCreateSchema.safeParse({ ...valid, authorId: org }).success).toBe(false);
  });

  it('enforces required title, real date, phase enum and length limits', () => {
    expect(formReviewCreateSchema.safeParse({ ...valid, title: '  ' }).success).toBe(false);
    expect(formReviewCreateSchema.safeParse({ ...valid, title: 'x'.repeat(FORM_REVIEW_TITLE_MAX + 1) }).success).toBe(false);
    expect(formReviewCreateSchema.safeParse({ ...valid, reviewedOn: '2026-02-30' }).success).toBe(false);
    expect(formReviewCreateSchema.safeParse({ ...valid, sprintPhase: 'jog' }).success).toBe(false);
    expect(formReviewCreateSchema.safeParse({ ...valid, cue: 'x'.repeat(FORM_REVIEW_CUE_MAX + 1) }).success).toBe(false);
    expect(formReviewCreateSchema.safeParse({ ...valid, cue: 'x'.repeat(FORM_REVIEW_CUE_MAX) }).success).toBe(true);
  });
});

describe('formReviewUpdateSchema', () => {
  it('is partial, strict, non-empty and cannot change the release flag or organization', () => {
    expect(formReviewUpdateSchema.safeParse({ title: 'New' }).success).toBe(true);
    expect(formReviewUpdateSchema.safeParse({ videoUrl: `https://youtu.be/${ID}`, cue: null }).success).toBe(true);
    expect(formReviewUpdateSchema.safeParse({}).success).toBe(false);
    expect(formReviewUpdateSchema.safeParse({ organizationId: '11111111-1111-4111-8111-111111111111' }).success).toBe(false);
    expect(formReviewUpdateSchema.safeParse({ mediaReleaseConfirmed: false }).success).toBe(false);
    expect(formReviewUpdateSchema.safeParse({ videoUrl: 'https://vimeo.com/1' }).success).toBe(false);
  });
});

describe('run media link fields (AM-FEAT-035)', () => {
  const org = '11111111-1111-4111-8111-111111111111';
  const valid = {
    organizationId: org, videoUrl: `https://youtu.be/${ID}`, title: 'Start drive', reviewedOn: '2026-11-01', mediaReleaseConfirmed: true,
  };

  it('create accepts sessionDate, runId and includeOnReports, and they are all optional', () => {
    expect(formReviewCreateSchema.parse(valid)).not.toHaveProperty('includeOnReports');
    const r = formReviewCreateSchema.parse({ ...valid, sessionDate: '2026-10-30', runId: 'run-abc_123', includeOnReports: true });
    expect(r).toMatchObject({ sessionDate: '2026-10-30', runId: 'run-abc_123', includeOnReports: true });
    expect(formReviewCreateSchema.parse({ ...valid, sessionDate: null, runId: null }).sessionDate).toBeNull();
  });

  it('rejects an unreal sessionDate, a non-boolean flag and a bad runId', () => {
    expect(formReviewCreateSchema.safeParse({ ...valid, sessionDate: '2026-02-30' }).success).toBe(false);
    expect(formReviewCreateSchema.safeParse({ ...valid, sessionDate: '30/10/2026' }).success).toBe(false);
    expect(formReviewCreateSchema.safeParse({ ...valid, includeOnReports: 'yes' }).success).toBe(false);
    expect(formReviewCreateSchema.safeParse({ ...valid, runId: '' }).success).toBe(false);
    expect(formReviewCreateSchema.safeParse({ ...valid, runId: 'x'.repeat(FORM_REVIEW_RUN_ID_MAX + 1) }).success).toBe(false);
  });

  it('rejects the client-built run keys (pool|, batch|, row|, index keys): only the bare runId is stored', () => {
    for (const k of ['run|abc', 'pool|org|2026-10-30', 'batch|1|2026-10-30|DASH_40YD', 'row|3', 'a b', 'a\nb']) {
      expect(formReviewCreateSchema.safeParse({ ...valid, sessionDate: '2026-10-30', runId: k }).success, k).toBe(false);
    }
  });

  it('update accepts the three fields; the release flag still cannot change', () => {
    expect(formReviewUpdateSchema.safeParse({ includeOnReports: false }).success).toBe(true);
    expect(formReviewUpdateSchema.safeParse({ sessionDate: '2026-10-30', runId: 'r1' }).success).toBe(true);
    expect(formReviewUpdateSchema.safeParse({ sessionDate: null, runId: null }).success).toBe(true);
  });

  it('runLinkIssue: a run needs a session date', () => {
    expect(runLinkIssue({ sessionDate: null, runId: 'r1' })).toMatch(/session date/i);
    expect(runLinkIssue({ sessionDate: undefined, runId: 'r1' })).toMatch(/session date/i);
    expect(runLinkIssue({ sessionDate: '2026-10-30', runId: 'r1' })).toBeNull();
    expect(runLinkIssue({ sessionDate: null, runId: null })).toBeNull();
    expect(runLinkIssue({ sessionDate: '2026-10-30' })).toBeNull();
  });
});

describe('kinograms (AM-FEAT-035): a review is video-only, image-only or both', () => {
  const org = '11111111-1111-4111-8111-111111111111';
  const base = { organizationId: org, title: 'Start drive', reviewedOn: '2026-11-01', mediaReleaseConfirmed: true };

  it('create: videoUrl is optional and nullable but still a YouTube link when present; withImage is a boolean', () => {
    expect(formReviewCreateSchema.safeParse({ ...base, withImage: true }).success).toBe(true);
    expect(formReviewCreateSchema.safeParse({ ...base, videoUrl: null, withImage: true }).success).toBe(true);
    expect(formReviewCreateSchema.safeParse({ ...base, videoUrl: `https://youtu.be/${ID}`, withImage: true }).success).toBe(true);
    expect(formReviewCreateSchema.safeParse({ ...base, videoUrl: 'https://vimeo.com/1', withImage: true }).success).toBe(false);
    expect(formReviewCreateSchema.safeParse({ ...base, withImage: 'yes' }).success).toBe(false);
    expect(formReviewCreateSchema.safeParse({ ...base, withImage: true, mediaReleaseConfirmed: undefined }).success).toBe(false);
  });

  it('videoOrImageIssue: needs a link, or the intent to upload an image', () => {
    expect(videoOrImageIssue({})).toBe('Add a YouTube link or an image');
    expect(videoOrImageIssue({ videoUrl: null, withImage: false })).toBe('Add a YouTube link or an image');
    expect(videoOrImageIssue({ videoUrl: null, withImage: true })).toBeNull();
    expect(videoOrImageIssue({ videoUrl: `https://youtu.be/${ID}` })).toBeNull();
  });

  it('update: videoUrl null removes the video; withImage is not an update field', () => {
    expect(formReviewUpdateSchema.safeParse({ videoUrl: null }).success).toBe(true);
    expect(formReviewUpdateSchema.safeParse({ withImage: true }).success).toBe(false);
  });
});
