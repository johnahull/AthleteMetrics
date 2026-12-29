import { describe, it, expect } from "vitest";
import { formatUtcStamp, googleCalendarUrl, sessionCalendarEntry } from "../session-calendar";

const session = {
  name: "Speed & agility #1", focus: "Starts, turns", timeZone: "America/Chicago",
  startsAt: "2027-01-05T23:00:00.000Z", endsAt: "2027-01-06T00:15:00.000Z", area: "Austin", address: "1 Track Rd, Gate #2", mapUrl: "https://maps.example.com/a?x=1&y=2",
};
const params = (over: object = {}) => new URL(googleCalendarUrl(sessionCalendarEntry({ ...session, ...over }))).searchParams;

describe("sessionCalendarEntry", () => {
  it("takes the address, then the map link, then the area as the place", () => {
    expect(sessionCalendarEntry(session).location).toBe("1 Track Rd, Gate #2");
    expect(sessionCalendarEntry({ ...session, address: null }).location).toBe(session.mapUrl);
    expect(sessionCalendarEntry({ ...session, address: null, mapUrl: null }).location).toBe("Austin");
  });

  it("describes the focus and the map link, leaving out what is missing", () => {
    expect(sessionCalendarEntry(session).description).toBe(`Starts, turns\nMap: ${session.mapUrl}`);
    expect(sessionCalendarEntry({ ...session, focus: null, mapUrl: null }).description).toBe("");
    // Without an address the map link is the place: once is enough, and it keeps long emails short
    expect(sessionCalendarEntry({ ...session, address: null }).description).toBe("Starts, turns");
  });

  it("takes dates as well as ISO strings", () => {
    expect(sessionCalendarEntry({ ...session, startsAt: new Date(session.startsAt) }).startsAt).toBe(session.startsAt);
  });
});

describe("googleCalendarUrl", () => {
  it("is the template page of Google Calendar with UTC times and the zone of the session", () => {
    const url = new URL(googleCalendarUrl(sessionCalendarEntry(session)));
    expect(url.origin + url.pathname).toBe("https://calendar.google.com/calendar/render");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      action: "TEMPLATE", text: session.name, dates: "20270105T230000Z/20270106T001500Z", ctz: "America/Chicago",
      location: session.address, details: `Starts, turns\nMap: ${session.mapUrl}`,
    });
  });

  it("leaves out empty values", () => {
    expect(params({ focus: null, mapUrl: null }).has("details")).toBe(false);
  });

  it("formats the UTC stamp of a calendar file", () => {
    expect(formatUtcStamp(new Date("2026-10-09T12:34:56.789Z"))).toBe("20261009T123456Z");
  });
});
