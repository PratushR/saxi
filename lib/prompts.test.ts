import { describe, expect, it } from "vitest";
import { personalize } from "./prompts";

describe("personalize", () => {
  const body = 'You are Saxi, {{name}}\'s assistant.\nAbout {{name}}, in their own words: "{{about}}"\nThe rest.';
  it("fills the name and what they wrote about themselves", () => {
    expect(personalize(body, { name: "Alex", about: 'I teach "maths".\n Twice a week.' }))
      .toBe("You are Saxi, Alex's assistant.\nAbout Alex, in their own words: \"I teach 'maths'. Twice a week.\"\nThe rest.");
  });
  it("leaves the about line out when they wrote nothing", () => {
    expect(personalize(body, { name: "Alex", about: "  " })).toBe("You are Saxi, Alex's assistant.\nThe rest.");
  });
});
