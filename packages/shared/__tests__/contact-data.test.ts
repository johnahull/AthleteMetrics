import { describe, expect, it } from 'vitest';
import { placeContactData } from '../contact-data';

const hasAt = (value: string) => value.includes('@');

describe('placeContactData', () => {
  it('sorts emails and phone numbers whatever column they are in, once each', () => {
    expect(placeContactData({ emails: 'a@x.com, 555-123-4567;a@x.com', phone: 'b@x.com', contact: 'c@x.com' }, hasAt)).toEqual({
      emails: ['a@x.com', 'b@x.com', 'c@x.com'],
      phoneNumbers: ['555-123-4567'],
      warnings: [
        'Found phone number "555-123-4567" in email field, moved to phone numbers',
        'Found email "b@x.com" in phone number field, moved to emails',
      ],
    });
  });

  it('warns about a value that is neither', () => {
    expect(placeContactData({ phoneNumbers: '123' }, hasAt)).toEqual({
      emails: [], phoneNumbers: [], warnings: ['Unrecognized contact format: "123" in phoneNumbers field'],
    });
  });
});
