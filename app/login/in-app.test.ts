import { describe, expect, it } from "vitest";
import { callbackPath, sha256Hex } from "./in-app";

describe("sign-in inside the iPhone app", () => {
  it("turns the app's return address into this site's callback, code or refusal alike", () => {
    expect(callbackPath("me.saxi.app://auth?code=abc-123")).toBe("/auth/callback?code=abc-123");
    expect(callbackPath("me.saxi.app://auth?error=access_denied&error_description=Signups+not+allowed")).toBe("/auth/callback?error=access_denied&error_description=Signups+not+allowed");
    expect(callbackPath("me.saxi.app://auth")).toBe("/auth/callback");
  });

  it("hashes the nonce the way Apple expects (SHA-256, lowercase hex)", async () => {
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});
