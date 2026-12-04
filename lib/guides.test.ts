import { describe, expect, it } from "vitest";
import { installGuideFor, shouldShowGuide } from "./guides";

describe("guides", () => {
  it("shows a screen's guide once, and one a day", () => {
    expect(shouldShowGuide(false, null, "2026-11-14")).toBe(true);
    expect(shouldShowGuide(true, null, "2026-11-14")).toBe(false);
    expect(shouldShowGuide(false, "2026-11-14", "2026-11-14")).toBe(false);   // another one already today
    expect(shouldShowGuide(false, "2026-11-13", "2026-11-14")).toBe(true);
  });

  it("picks the install clip for the device", () => {
    expect(installGuideFor("Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/142")).toBe("install-android");
    expect(installGuideFor("Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) Safari/604.1")).toBe("install-iphone");
    expect(installGuideFor("Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 CriOS/142.0 Mobile/15E148 Safari/604.1")).toBe("install-iphone-chrome");
    expect(installGuideFor("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15", 5)).toBe("install-iphone");
    expect(installGuideFor("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/142", 0)).toBe("install-laptop");
    expect(installGuideFor("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/142")).toBe("install-laptop");
  });
});
