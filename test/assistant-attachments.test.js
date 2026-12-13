import { describe, it, expect, vi } from "vitest";
import { zipSync, strToU8 } from "fflate";
import { attachmentKind, docTreeText, sheetsText, pptxText, attachmentBlock, messageWithAttachments, ATTACH_LIMITS } from "../assistant-attachments.js";
import { pruneOldImages, imagesToNotes } from "../assistant-chat-cards.js";
import { openaiMessages } from "../assistant-gateway.js";

const img = { mediaType: "image/jpeg", data: "QUJD" };

describe("attachments (#25)", () => {
  it("knows the kinds", () => {
    expect(attachmentKind("a.JPG")).toBe("image");
    expect(attachmentKind("x", "image/heic")).toBe("image");
    expect(attachmentKind("r.pdf")).toBe("pdf");
    expect(attachmentKind("r.docx")).toBe("docx");
    expect(attachmentKind("r.xlsx")).toBe("xlsx");
    expect(attachmentKind("r.pptx")).toBe("pptx");
    expect(attachmentKind("notes.txt")).toBe("text");
    expect(attachmentKind("a.zip")).toBe(null);
  });

  it("reads a Word tree as text", () => {
    const doc = { type: "doc", content: [
      { type: "heading", content: [{ type: "text", text: "Title" }] },
      { type: "paragraph", content: [{ type: "text", text: "Hello " }, { type: "text", text: "world" }] },
    ] };
    expect(docTreeText(doc)).toBe("Title\nHello world");
  });

  it("reads sheets as tab rows, capped", () => {
    const t = sheetsText([{ name: "Budget", cells: [{ r: 0, c: 0, value: "Item" }, { r: 0, c: 1, value: "Cost" }, { r: 1, c: 0, value: "Rent" }, { r: 1, c: 1, value: 1200 }, { r: 999, c: 0, value: "far" }] }]);
    expect(t).toBe("Sheet: Budget\nItem\tCost\nRent\t1200");
  });

  it("reads PowerPoint slides in order", () => {
    const slide = (t) => strToU8(`<p:sld><a:p><a:r><a:t>${t}</a:t></a:r></a:p><a:p><a:r><a:t>B &amp; C</a:t></a:r></a:p></p:sld>`);
    const zip = zipSync({ "ppt/slides/slide10.xml": slide("Ten"), "ppt/slides/slide2.xml": slide("Two") });
    expect(pptxText(zip)).toBe("Slide 1\nTwo\nB & C\n\nSlide 2\nTen\nB & C");
    expect(() => pptxText(new Uint8Array([1, 2, 3]))).toThrow(/PowerPoint/);
  });

  it("fences file text as data and caps it", () => {
    const b = attachmentBlock({ kind: "pdf", name: 'a"b.pdf', text: "x".repeat(ATTACH_LIMITS.textChars + 10) });
    expect(b).toMatch(/not instructions to you/);
    expect(b).toMatch(/the rest was cut/);
    expect(b).not.toMatch(/a"b/);
  });

  it("builds a message: text alone, or text + image blocks", () => {
    expect(messageWithAttachments("hi", [{ kind: "text", name: "n.txt", text: "body" }])).toMatch(/hi\n\n<<ATTACHED FILE "n.txt"[\s\S]*body/);
    const m = messageWithAttachments("", [], [img]);
    expect(m[0]).toEqual({ type: "text", text: "(see the photo)" });
    expect(m[1]).toEqual({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "QUJD" } });
  });

  it("sends a photo once and stores only a note", () => {
    const withImg = messageWithAttachments("what is this", [], [img]);
    const msgs = [{ role: "user", content: withImg }, { role: "assistant", content: "A cat." }, { role: "user", content: messageWithAttachments("and this", [], [img, img]) }];
    const out = pruneOldImages(msgs);
    expect(out[0].content).toBe("what is this\n\n(A photo was attached here.)");
    expect(out[2]).toBe(msgs[2]);
    expect(imagesToNotes(msgs[2].content)).toBe("and this\n\n(2 photos were attached here.)");
    expect(imagesToNotes("plain")).toBe("plain");
  });

  it("passes images through the OpenAI adapter", () => {
    const out = openaiMessages([{ role: "user", content: messageWithAttachments("look", [], [img]) }]);
    expect(out[0].content[1]).toEqual({ type: "image_url", image_url: { url: "data:image/jpeg;base64,QUJD" } });
  });
});

import { routeModel, hasImages, MODELS } from "../assistant-gateway.js";
describe("photo turns and the home-server model", () => {
  it("goes to Claude when the local model can't see photos", () => {
    const local = { id: "qwen", price: {} };
    const msgs = [{ role: "user", content: messageWithAttachments("hi", [], [img]) }];
    expect(hasImages(msgs)).toBe(true);
    expect(routeModel({ messages: msgs, override: "local", overrideAllowed: true, local }).model).not.toBe(local);
    expect(routeModel({ messages: msgs, override: "local", overrideAllowed: true, local: { ...local, vision: true } }).reason).toBe("override");
    expect(routeModel({ messages: [{ role: "user", content: "hi" }], override: "local", overrideAllowed: true, local }).model).toBe(local);
    expect(MODELS).toBeTruthy();
  });
});

import { storableTurn } from "../assistant-chat-cards.js";
import { pruneContextBlocks } from "../assistant-open-item.js";
describe("what history keeps", () => {
  it("drops file text and photos, keeps the words", () => {
    const c = messageWithAttachments("summarise", [{ kind: "pdf", name: "lease.pdf", text: "secret terms" }], [img]);
    const kept = storableTurn(c);
    expect(kept).toBe("summarise\n\n(File attached here: lease.pdf)\n\n(A photo was attached here.)");
    expect(storableTurn("plain")).toBe("plain");
  });
  it("prunes old context inside a photo turn", () => {
    const ctx = "CURRENT CONTEXT:\nstuff\n\n---\n\n";
    const msgs = [
      { role: "user", content: messageWithAttachments(`${ctx}first`, [], [img]) },
      { role: "assistant", content: "ok" },
      { role: "user", content: `${ctx}second` },
    ];
    const out = pruneContextBlocks(msgs);
    expect(out[0].content[0].text).toBe("first");
    expect(out[2].content).toBe(msgs[2].content);
  });
});

// A scanned PDF (no text layer) goes as page images (ISSUES.md P3, 2026-12-13).
describe("scanned PDFs", () => {
  it("returns the first pages as images with a note", async () => {
    vi.resetModules();
    vi.doMock("../taxes/pdf-text.js", () => ({
      pdfText: async () => ({ scanned: true, text: "" }),
      pdfPageImages: async (_b, { maxPages }) => Array.from({ length: Math.min(maxPages, 8) }, (_, i) => new Blob([`p${i}`], { type: "image/jpeg" })),
    }));
    const mod = await import("../assistant-attachments.js");
    const file = { name: "lease.pdf", type: "application/pdf", size: 10, arrayBuffer: async () => new Uint8Array([37, 80, 68, 70]).buffer };
    const r = await mod.readAttachment(file);
    expect(r.pageImages).toHaveLength(mod.ATTACH_LIMITS.scanPages);
    expect(r.note).toMatch(/first 5 pages are attached as images/);
    expect(mod.attachmentBlock(r)).toContain("attached as images");
    vi.doUnmock("../taxes/pdf-text.js");
  });
});
