// publication-logo.js — sharp publication logos and sender logos for emailed
// articles in Listen (owner, 2026-12-08).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  registrableDomain, senderDomain, publicationLogoUrl, emailArticleLogoDomain, isLowResLogo, LOGO_SOURCE_SIZE, logoFallbackUrl,
} from "../publication-logo.js";
const { emailSenderDomain } = require("../netlify/functions/_news-articles.js");

describe("domains", () => {
  it("reduces hosts to the site's own domain", () => {
    expect(registrableDomain("nl.email.nytimes.com")).toBe("nytimes.com");
    expect(registrableDomain("www.startribune.com")).toBe("startribune.com");
    expect(registrableDomain("news.bbc.co.uk")).toBe("bbc.co.uk");
    expect(registrableDomain("localhost")).toBe(null);
  });
  it("reads the sender's domain from a From header", () => {
    expect(senderDomain("The Economist <newsletters@e.economist.com>")).toBe("economist.com");
    expect(senderDomain("Star Tribune <newsletters@startribune.com>")).toBe("startribune.com");
    expect(senderDomain("no address here")).toBe(null);
  });
  it("the server's copy agrees with the app's", () => {
    for (const from of ["NYT <nytdirect@nytimes.com>", "x@e.economist.com", "a@news.bbc.co.uk", "nobody"]) {
      expect(emailSenderDomain(from)).toBe(senderDomain(from));
    }
  });
});

describe("publicationLogoUrl", () => {
  it("asks for the large icon, never the old 64px one", () => {
    const u = publicationLogoUrl("nytimes.com");
    expect(u).toContain(`sz=${LOGO_SOURCE_SIZE}`);
    expect(LOGO_SOURCE_SIZE).toBeGreaterThanOrEqual(180);
    expect(u).toContain("domain=nytimes.com");
  });
  it("gives the Star Tribune its 256px app icon (Google only has 24px), falling back to Google's", () => {
    const u = publicationLogoUrl("www.startribune.com");
    expect(u).toMatch(/^https:\/\/is1-ssl\.mzstatic\.com\/.+\/256x256bb\.jpg$/);
    expect(logoFallbackUrl(u)).toContain("domain=startribune.com");
    expect(logoFallbackUrl(publicationLogoUrl("nytimes.com"))).toBe(null);
  });
  it("gives NYT and The Economist their real site icons, not drawn tiles", () => {
    expect(publicationLogoUrl("nytimes.com")).toMatch(/^https:\/\//);
    expect(publicationLogoUrl("www.economist.com")).toContain("domain=economist.com");
  });
  it("has nothing for no domain", () => {
    expect(publicationLogoUrl("")).toBe(null);
    expect(publicationLogoUrl(null)).toBe(null);
  });
});

describe("emailArticleLogoDomain", () => {
  it("uses the saved sender domain", () => {
    expect(emailArticleLogoDomain({ publication: "email", senderDomain: "e.economist.com" })).toBe("economist.com");
  });
  it("gives a person's mailbox no logo", () => {
    expect(emailArticleLogoDomain({ publication: "email", senderDomain: "gmail.com", author: "Mom" })).toBe(null);
  });
  it("matches older emails (no sender saved) by the paper they name", () => {
    expect(emailArticleLogoDomain({ author: "The Economist", title: "The World in Brief: Donald Trump threatens to cut Ukraine aid" })).toBe("economist.com");
    expect(emailArticleLogoDomain({ author: "The New York Times", title: "On Tech: Apple and Amazon want to help us remember everything" })).toBe("nytimes.com");
    expect(emailArticleLogoDomain({ author: "The Morning · NYT", title: "x" })).toBe("nytimes.com");
    expect(emailArticleLogoDomain({ author: "Star Tribune", title: "x" })).toBe("startribune.com");
    expect(emailArticleLogoDomain({ author: "The Athletic", title: "x" })).toBe("theathletic.com");
    expect(emailArticleLogoDomain({ author: "Some Person", title: "Lunch?" })).toBe(null);
  });
});

describe("isLowResLogo", () => {
  it("flags an icon a 3× phone would stretch", () => {
    expect(isLowResLogo(64, 58, 3)).toBe(true);
    expect(isLowResLogo(180, 58, 3)).toBe(false);
    expect(isLowResLogo(256, 90, 3)).toBe(false);
    expect(isLowResLogo(0, 58, 3)).toBe(false);
  });
});

describe("app wiring", () => {
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  it("drops the hand-drawn logos and the 📰 stand-in", () => {
    expect(app).not.toContain("PUBLICATION_LOGOS");
    expect(app).not.toMatch(/"📰"/);
    expect(app).toContain("installLogoSharpness()");
  });
  it("saves the sender's domain on an email moved to Listen", () => {
    expect(app).toMatch(/senderDomain: senderDomain\(lastMsg\.from\)/);
  });
});
