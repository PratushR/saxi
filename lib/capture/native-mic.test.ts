import { beforeEach, describe, expect, it, vi } from "vitest";

// The app's side, played by this test: one recording file per id, read in pieces as base64.
const app = vi.hoisted(() => ({ files: new Map<string, Uint8Array>(), calls: [] as string[] }));
const phone = vi.hoisted(() => ({ waiting: [] as string[], chunks: [] as { id: string; seq: number; size: number; type: string }[], cleared: [] as string[] }));

vi.mock("@/lib/native", () => ({
  native: async (_plugin: string, method: string, o: { id?: string; offset?: number; length?: number; except?: string } = {}) => {
    app.calls.push(`${method}${o.except ? ` except ${o.except}` : ""}${o.id ? ` ${o.id}` : ""}${o.offset === undefined ? "" : ` @${o.offset}`}`);
    if (method === "read") return { data: Buffer.from(app.files.get(o.id!)!.subarray(o.offset!, o.offset! + o.length!)).toString("base64") };
    if (method === "discard") return void app.files.delete(o.id!);
    if (method === "leftovers") return { recordings: [...app.files].filter(([id]) => id !== o.except).map(([id, bytes]) => ({ id, bytes: bytes.length })) };
    throw new Error(`unexpected ${method}`);
  },
}));
vi.mock("./store", () => ({
  addChunk: async (id: string, seq: number, blob: Blob) => { phone.chunks.push({ id, seq, size: blob.size, type: blob.type }); },
  clearChunks: async (id: string) => { phone.cleared.push(id); phone.chunks = phone.chunks.filter((c) => c.id !== id); },
  listPending: async () => phone.waiting.map((id) => ({ id })),
}));

import { collect, collectLeftovers } from "./native-mic";

const KB = 1024;
beforeEach(() => { app.files.clear(); app.calls = []; phone.waiting = []; phone.chunks = []; phone.cleared = []; });

describe("the iPhone app's recordings", () => {
  it("come over in pieces, in order and whole, and the app's file goes last", async () => {
    app.files.set("a", new Uint8Array(900 * KB).fill(7));
    await collect("a", 900 * KB);
    expect(app.calls).toEqual(["read a @0", `read a @${384 * KB}`, `read a @${768 * KB}`, "discard a"]);
    expect(phone.chunks).toEqual([
      { id: "a", seq: 0, size: 384 * KB, type: "audio/aac" }, { id: "a", seq: 1, size: 384 * KB, type: "audio/aac" }, { id: "a", seq: 2, size: 132 * KB, type: "audio/aac" },
    ]);
    expect(app.files.has("a")).toBe(false);
  });

  it("a hand-over that was cut short starts again without doubling what it had", async () => {
    app.files.set("a", new Uint8Array(500 * KB));
    phone.chunks.push({ id: "a", seq: 0, size: 384 * KB, type: "audio/aac" });     // the first piece made it last time
    await collect("a", 500 * KB);
    expect(phone.cleared).toEqual(["a"]);
    expect(phone.chunks.map((c) => c.size)).toEqual([384 * KB, 116 * KB]);
  });

  it("left in the app: one whose capture waits here is collected, any other is deleted, the one being made is left alone", async () => {
    app.files.set("waiting", new Uint8Array(10 * KB));
    app.files.set("nobody", new Uint8Array(10 * KB));         // its capture is gone (signed out, or sent already)
    app.files.set("empty", new Uint8Array(0));
    app.files.set("now", new Uint8Array(5 * KB));             // being recorded right now
    phone.waiting = ["waiting", "empty", "now"];
    await collectLeftovers("now");
    expect(app.calls[0]).toBe("leftovers except now");
    expect(phone.chunks).toEqual([{ id: "waiting", seq: 0, size: 10 * KB, type: "audio/aac" }]);
    expect([...app.files.keys()]).toEqual(["now"]);
  });
});
