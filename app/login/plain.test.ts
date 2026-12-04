import { expect, it } from "vitest";
import { plain } from "./plain";

it("puts Supabase's sign-in refusals in plain words, never 'failed'", () => {
  expect(plain("Signups not allowed for otp")).toBe("New accounts are closed here for now.");
  expect(plain("Signups not allowed for this instance")).toBe("New accounts are closed here for now.");
  expect(plain("captcha protection: request disallowed (invalid-input-response)")).toMatch(/bot check/);
  expect(plain("Token has expired or is invalid")).toMatch(/code didn't work/);
  expect(plain("For security purposes, you can only request this after 42 seconds.")).toMatch(/Wait a minute/);
  expect(plain("access_denied")).toMatch(/sign-in was closed/);
  for (const m of ["boom", "Signups not allowed for otp", "access_denied"]) expect(plain(m)).not.toMatch(/fail/i);
});
