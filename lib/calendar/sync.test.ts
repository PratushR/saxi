import { describe, expect, it } from "vitest";
import { fetchIcs, isPublicAddress } from "./sync";

describe("a calendar address must be on the public internet", () => {
  it("tells public addresses from private ones", () => {
    for (const ip of ["8.8.8.8", "142.250.183.14", "2607:f8b0:4004:c07::64"]) expect(isPublicAddress(ip), ip).toBe(true);
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0",
      "::1", "::", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "not an ip"]) expect(isPublicAddress(ip), ip).toBe(false);
  });

  it("refuses plain http, local names and bare addresses before fetching anything", async () => {
    await expect(fetchIcs("http://calendar.google.com/x.ics")).rejects.toThrow("https://");
    await expect(fetchIcs("https://localhost/x.ics")).rejects.toThrow("isn't on the internet");
    await expect(fetchIcs("https://10.0.0.1/x.ics")).rejects.toThrow("isn't on the internet");
    await expect(fetchIcs("https://[::1]/x.ics")).rejects.toThrow("isn't on the internet");
  });
});
