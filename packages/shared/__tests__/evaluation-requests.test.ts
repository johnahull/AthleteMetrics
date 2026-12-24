import { describe, it, expect } from "vitest";
import { evaluationInvitationSchema, evaluationRequestSchema } from "../evaluation-requests";

const valid = {
  sessionId: "7b1f7b36-6d4c-4d3e-9b8a-3f0f0b0c0d0e", relation: "parent", parentFirstName: " Pat ", parentLastName: "Lee", contactEmail: " Pat.Lee@Example.com ",
  contactPhone: "(512) 555-0100", athleteFirstName: "Sam", athleteLastName: "Lee", birthDate: "2012-02-29", sport: "Soccer", injuryAnswer: "not_sure",
};
const problems = (over: Record<string, unknown>) =>
  evaluationRequestSchema.safeParse({ ...valid, ...over }).error?.issues.map((i) => i.path.join(".")) ?? [];

describe("evaluation request form", () => {
  it("takes no injury answer only when it says so: the organization may not ask", () => {
    expect(evaluationRequestSchema.parse({ ...valid, injuryAnswer: null }).injuryAnswer).toBeNull();
    expect(evaluationRequestSchema.safeParse({ ...valid, injuryAnswer: undefined }).error?.issues[0]).toMatchObject({ path: ["injuryAnswer"], message: "Choose an answer" });
  });

  it("trims names and stores the address in lower case", () => {
    expect(evaluationRequestSchema.parse(valid)).toMatchObject({ parentFirstName: "Pat", contactEmail: "pat.lee@example.com" });
  });

  it.each([
    [{ sessionId: "x" }, "sessionId"],
    [{ relation: undefined }, "relation"],
    [{ parentFirstName: " " }, "parentFirstName"],
    [{ parentLastName: null }, "parentLastName"],
    [{ contactEmail: "pat" }, "contactEmail"],
    [{ contactEmail: "pat@example.com\nBcc: x@example.com" }, "contactEmail"],
    [{ contactPhone: "call me" }, "contactPhone"],
    [{ athleteFirstName: "" }, "athleteFirstName"],
    [{ athleteLastName: "x".repeat(101) }, "athleteLastName"],
    [{ birthDate: "2011-02-29" }, "birthDate"],
    [{ birthDate: "1899-01-01" }, "birthDate"],
    [{ birthDate: "2999-01-01" }, "birthDate"],
    [{ sport: "Has asthma" }, "sport"],
    [{ injuryAnswer: "yes, a knee" }, "injuryAnswer"],
    [{ notes: "x" }, ""],
  ])("refuses %o", (over, path) => expect(problems(over)).toContain(path));

  it("names every problem at once, and takes no body that is not a form", () => {
    expect(problems({ parentFirstName: "", injuryAnswer: undefined })).toEqual(["injuryAnswer", "parentFirstName"]);
    for (const body of [null, undefined, "x", []]) expect(evaluationRequestSchema.safeParse(body).success).toBe(false);
  });

  it("an athlete who asks for themself gives no parent name, and one left in the form is dropped", () => {
    expect(problems({ relation: "self", parentFirstName: null, parentLastName: null })).toEqual([]);
    expect(evaluationRequestSchema.parse({ ...valid, relation: "self" })).toMatchObject({ parentFirstName: null, parentLastName: null });
  });
});

describe("invitation form of the coach", () => {
  const { sessionId, contactPhone, sport, injuryAnswer, ...family } = valid;
  const invitation = { ...family, payment: "link" };
  const wrong = (over: Record<string, unknown>) => evaluationInvitationSchema.safeParse({ ...invitation, ...over }).error?.issues.map((i) => i.path.join(".")) ?? [];

  it("takes the same names, address and birth date, and what the family pays", () => {
    expect(evaluationInvitationSchema.parse(invitation)).toMatchObject({ parentFirstName: "Pat", contactEmail: "pat.lee@example.com", payment: "link" });
    expect(evaluationInvitationSchema.parse({ ...invitation, relation: "self", payment: "waived", newAthlete: true })).toMatchObject({ parentFirstName: null, newAthlete: true });
  });

  it.each([
    [{ parentLastName: "" }, "parentLastName"],
    [{ contactEmail: "pat" }, "contactEmail"],
    [{ birthDate: "2999-01-01" }, "birthDate"],
    [{ payment: "paid" }, "payment"],
    [{ injuryAnswer: "yes" }, ""], // only the family answers that
  ])("refuses %o", (over, path) => expect(wrong(over)).toContain(path));
});
