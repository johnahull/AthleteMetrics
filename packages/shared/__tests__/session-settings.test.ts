import { describe, it, expect, vi } from "vitest";
import {
  DEFAULT_SESSION_SETTINGS,
  SESSION_MESSAGE_DEFAULTS,
  publishWaiverVersionSchema,
  sessionSettingsSchema,
} from "../session-settings";

const parse = (over: Record<string, unknown> = {}) => sessionSettingsSchema.safeParse({ ...DEFAULT_SESSION_SETTINGS, ...over });
const errorPaths = (over: Record<string, unknown>) => parse(over).error?.issues.map((i) => i.path.join(".")) ?? [];

describe("sessionSettingsSchema", () => {
  it("the defaults are valid, everything is off and the messages are the agreed wording", () => {
    expect(parse().data).toEqual(DEFAULT_SESSION_SETTINGS);
    expect(DEFAULT_SESSION_SETTINGS).toMatchObject({ sessionsEnabled: false, publicPageEnabled: false, waiverRequired: false, timeZone: null, publicSlug: null });
    expect(SESSION_MESSAGE_DEFAULTS).toEqual({
      messageNewVisitor: "Not training with us yet? Start with an evaluation.",
      messageFull: "This session is full. Text us about other times.",
      messageEmpty: "New sessions are posted here. Start with an evaluation.",
    });
  });

  it("rejects unknown fields, so the waiver versions cannot be written here", () => {
    expect(parse({ waiverCurrentVersion: 9 }).success).toBe(false);
    expect(parse({ organizationId: "x" }).success).toBe(false);
  });

  it("a blank optional field is stored as null, text is trimmed", () => {
    const data = parse({ publicSlug: " ", timeZone: "", websiteUrl: "", contactNumber: "", introSentence: "  ", evaluationUrl: "", waiverUrl: "" }).data!;
    for (const key of ["publicSlug", "timeZone", "websiteUrl", "contactNumber", "introSentence", "evaluationUrl", "waiverUrl"] as const) {
      expect(data[key]).toBeNull();
    }
    expect(parse({ introSentence: "  Speed for young athletes. " }).data!.introSentence).toBe("Speed for young athletes.");
  });

  it.each(["websiteUrl", "evaluationUrl", "waiverUrl"])("%s takes only http and https links", (field) => {
    for (const ok of ["https://example.com/a?b=1", "http://example.com"]) expect(errorPaths({ [field]: ok })).toEqual([]);
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "ftp://example.com", "example.com", "//example.com", "https:example.com", "https://", "not a link", `https://example.com/${"a".repeat(2000)}`]) {
      expect(errorPaths({ [field]: bad }), bad).toContain(field);
    }
  });

  it.each(["afterRequestUrl", "paymentUrl", "enrollmentAgreementUrl"])("%s follows the rules of a map link: http(s) only, no user name, stored as the browser reads it", (field) => {
    expect(parse({ [field]: ' https://example.com/a "b" ' }).data![field as "paymentUrl"]).toBe("https://example.com/a%20%22b%22");
    expect(parse({ [field]: " " }).data![field as "paymentUrl"]).toBeNull();
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "buy.example.com", "https:example.com", "https://stripe.com@example.com/", `https://example.com/${"a".repeat(2000)}`]) {
      expect(errorPaths({ [field]: bad }), bad).toContain(field);
    }
  });

  it("the enrollment agreement takes only an https link: families accept its terms", () => {
    expect(errorPaths({ enrollmentAgreementUrl: "http://example.com/agreement" })).toContain("enrollmentAgreementUrl");
    expect(parse({ enrollmentAgreementUrl: "HTTPS://example.com/agreement" }).data!.enrollmentAgreementUrl).toBe("https://example.com/agreement");
    expect(errorPaths({ afterRequestUrl: "http://example.com", paymentUrl: "http://example.com" })).toEqual([]);
  });

  it("the version of the enrollment agreement is a real date, or null when blank", () => {
    expect(parse({ enrollmentAgreementVersion: " 2027-01-05 " }).data!.enrollmentAgreementVersion).toBe("2027-01-05");
    expect(parse({ enrollmentAgreementVersion: "" }).data!.enrollmentAgreementVersion).toBeNull();
    for (const bad of ["2027-02-30", "0000-01-01", "05/01/2027", "2027-1-5", "2027-01-05T00:00:00Z", "v2"]) {
      expect(errorPaths({ enrollmentAgreementVersion: bad }), bad).toContain("enrollmentAgreementVersion");
    }
  });

  it("the evaluation messages are optional, keep their line breaks and hold up to 1000 characters", () => {
    for (const field of ["messageAfterRequest", "messageAfterApproval"] as const) {
      expect(parse({ [field]: " One\nTwo " }).data![field]).toBe("One\nTwo");
      expect(parse({ [field]: "  " }).data![field]).toBeNull();
      expect(errorPaths({ [field]: "a".repeat(1000) })).toEqual([]);
      expect(errorPaths({ [field]: "a".repeat(1001) })).toContain(field);
    }
  });

  it("checks links without URL.canParse, which older phones lack", () => {
    const spy = vi.spyOn(URL, "canParse").mockImplementation(() => { throw new TypeError("URL.canParse is not a function"); });
    expect(errorPaths({ websiteUrl: "https://example.com" })).toEqual([]);
    expect(errorPaths({ websiteUrl: "https://" })).toContain("websiteUrl");
    spy.mockRestore();
  });

  it("the link name is lowercase letters, digits and single hyphens, 3 to 60 characters", () => {
    expect(parse({ publicSlug: "Big-Time-Athletes" }).data!.publicSlug).toBe("big-time-athletes");
    for (const bad of ["ab", "a".repeat(61), "-abc", "abc-", "a--b", "a b c", "a/b/c", "a_b_c", "ünique", "a.b.c"]) {
      expect(errorPaths({ publicSlug: bad }), bad).toContain("publicSlug");
    }
  });

  it("the time zone is an IANA name, not an offset or an abbreviation", () => {
    for (const ok of ["America/Chicago", "UTC", "Asia/Kolkata"]) expect(errorPaths({ timeZone: ok })).toEqual([]);
    for (const bad of ["+05:00", "CST", "Mars/Olympus", "Central"]) expect(errorPaths({ timeZone: bad }), bad).toContain("timeZone");
  });

  it("the contact number is a phone number", () => {
    for (const ok of ["(512) 555-0100", "+1 512.555.0100"]) expect(errorPaths({ contactNumber: ok })).toEqual([]);
    for (const bad of ["12345", "call me", "javascript:1234567", "1".repeat(31)]) expect(errorPaths({ contactNumber: bad }), bad).toContain("contactNumber");
  });

  it("the three messages cannot be empty or longer than 200 characters", () => {
    for (const field of ["messageNewVisitor", "messageFull", "messageEmpty"]) {
      expect(errorPaths({ [field]: "  " })).toContain(field);
      expect(errorPaths({ [field]: "a".repeat(201) })).toContain(field);
    }
  });

  it("Sessions needs a time zone and the public page needs a link name", () => {
    expect(errorPaths({ sessionsEnabled: true })).toEqual(["timeZone"]);
    expect(errorPaths({ publicPageEnabled: true })).toEqual(["publicSlug"]);
    expect(parse({ sessionsEnabled: true, timeZone: "America/Chicago", publicPageEnabled: true, publicSlug: "bta" }).success).toBe(true);
  });
});

describe("publishWaiverVersionSchema", () => {
  it("the sign-again choice and the expected version are required and nothing else is accepted", () => {
    const ok = { everyoneMustSignAgain: false, expectedCurrentVersion: 1 };
    expect(publishWaiverVersionSchema.safeParse(ok).success).toBe(true);
    for (const bad of [
      {}, { everyoneMustSignAgain: true }, { expectedCurrentVersion: 1 }, { ...ok, everyoneMustSignAgain: "yes" }, { ...ok, version: 7 },
      { ...ok, expectedCurrentVersion: 0 }, { ...ok, expectedCurrentVersion: 1.5 }, { ...ok, expectedCurrentVersion: 2 ** 31 },
    ]) {
      expect(publishWaiverVersionSchema.safeParse(bad).success).toBe(false);
    }
  });
});
