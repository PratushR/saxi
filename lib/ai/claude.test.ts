import { describe, expect, it } from "vitest";
import { closed } from "./claude";

describe("closed", () => {
  it("closes every object, nested ones too, and leaves a property named type alone", () => {
    const schema = {
      type: "object",
      properties: {
        type: { type: "string", enum: ["a", "b"] },
        items: { type: "array", items: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
      },
    };
    expect(closed(schema)).toEqual({
      type: "object",
      additionalProperties: false,
      properties: {
        type: { type: "string", enum: ["a", "b"] },
        items: { type: "array", items: { type: "object", additionalProperties: false, properties: { id: { type: "string" } }, required: ["id"] } },
      },
    });
  });
});
