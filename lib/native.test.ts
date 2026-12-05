import { describe, expect, it } from "vitest";
import { fromPlayApp } from "./native";

describe("knowing the page is inside the Android app from Google Play", () => {
  it("takes the app as referrer, or the app's own start address", () => {
    expect(fromPlayApp("android-app://me.saxi.app/", "")).toBe(true);
    expect(fromPlayApp("android-app://me.saxi.app", "")).toBe(true);
    expect(fromPlayApp("", "?play")).toBe(true);
    expect(fromPlayApp("", "?go=1&play")).toBe(true);
  });

  it("doesn't take another app that opened a link (an email's plan link in Gmail must still show the plans)", () => {
    expect(fromPlayApp("android-app://com.google.android.gm/", "")).toBe(false);
    expect(fromPlayApp("android-app://me.saxi.app.other/", "")).toBe(false);
    expect(fromPlayApp("https://www.saxi.me/", "?plan=back")).toBe(false);
    expect(fromPlayApp("", "")).toBe(false);
  });
});
