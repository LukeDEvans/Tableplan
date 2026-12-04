import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { attachmentParts, taxItemsForMessage, taxDocumentsEnabled } = require("../netlify/functions/_tax-inbox.js");

const payload = {
  mimeType: "multipart/mixed",
  parts: [
    { mimeType: "text/html", body: { data: "x" } },
    { mimeType: "application/pdf", filename: "2026_W2_Acme.pdf", body: { attachmentId: "att1", size: 120000 } },
    { mimeType: "image/png", filename: "logo.png", body: { attachmentId: "att2", size: 4000 } },
    { mimeType: "multipart/alternative", parts: [{ mimeType: "application/pdf", filename: "1099-INT 2026.pdf", body: { attachmentId: "att3", size: 80000 } }] },
  ],
};

describe("tax inbox", () => {
  it("finds attachments at any depth", () => {
    expect(attachmentParts(payload).map((a) => a.attachmentId)).toEqual(["att1", "att2", "att3"]);
  });
  it("keeps only tax-form attachments", async () => {
    const items = await taxItemsForMessage({ messageId: "m1", payload, subject: "Your tax documents", from: "Acme Payroll <payroll@acme.com>", date: "Fri, 22 Jan 2027 10:00:00 -0600" });
    expect(items.map((i) => [i.attachmentId, i.form, i.year])).toEqual([["att1", "W-2", 2026], ["att3", "1099-INT", 2026]]);
    expect(items[0].id).toBe("m1:att1");
  });
  it("is on unless turned off", () => {
    expect(taxDocumentsEnabled({})).toBe(true);
    expect(taxDocumentsEnabled({ taxDocuments: false })).toBe(false);
  });
});
