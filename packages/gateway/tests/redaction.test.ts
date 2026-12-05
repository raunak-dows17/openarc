import { describe, expect, it } from "vitest";
import { PlaceholderRestorer, Redactor, luhnValid } from "../src/domain/redaction";

describe("redaction", () => {
  const redactor = new Redactor();

  it("detects the sensitive spans a prompt usually leaks", () => {
    const text = [
      "Email me at raunak@example.com or call +91 98765 43210.",
      "Card 4111 1111 1111 1111, server 192.168.1.42.",
      "Key sk-abcdefghijklmnopqrstuvwxyz123456 and PAN ABCDE1234F.",
    ].join(" ");

    const result = redactor.redact(text);

    expect(result.count).toBeGreaterThanOrEqual(5);
    expect(result.kinds["EMAIL"]).toBe(1);
    expect(result.kinds["CARD"]).toBe(1);
    expect(result.kinds["IP"]).toBe(1);
    expect(result.kinds["SECRET"]).toBe(1);
    expect(result.kinds["PAN"]).toBe(1);
    expect(result.text).not.toContain("raunak@example.com");
    expect(result.text).not.toContain("4111 1111 1111 1111");
    expect(result.text).toContain("[[EMAIL_1]]");
  });

  it("keeps the same value behind one placeholder", () => {
    const result = redactor.redact("a@b.com then a@b.com again");
    expect(result.count).toBe(2);
    expect(result.map.size).toBe(1);
    expect(result.text).toBe("[[EMAIL_1]] then [[EMAIL_1]] again");
  });

  it("leaves ordinary text alone", () => {
    const text = "Explain the difference between TCP and UDP in two sentences.";
    const result = redactor.redact(text);
    expect(result.count).toBe(0);
    expect(result.text).toBe(text);
  });

  it("rejects numbers that fail Luhn instead of redacting them", () => {
    expect(luhnValid("4111 1111 1111 1111")).toBe(true);
    expect(luhnValid("4111 1111 1111 1112")).toBe(false);

    const result = redactor.redact("order 4111111111111112 shipped");
    expect(result.kinds["CARD"]).toBeUndefined();
  });

  it("ignores out-of-range IP octets", () => {
    const result = redactor.redact("version 999.999.999.999 of the build");
    expect(result.kinds["IP"]).toBeUndefined();
  });

  it("redacts a labelled secret but keeps the label", () => {
    const result = redactor.redact("api_key = abcd1234efgh5678ijkl");
    expect(result.text).toContain("api_key");
    expect(result.text).not.toContain("abcd1234efgh5678ijkl");
  });

  it("round-trips through the restorer", () => {
    const original = "Ping raunak@example.com about the 10.0.0.5 box.";
    const redacted = redactor.redact(original);
    const restorer = new PlaceholderRestorer(redacted.map);

    expect(restorer.push(redacted.text) + restorer.flush()).toBe(original);
  });
});

describe("streaming restoration", () => {
  it("restores a placeholder split across chunks", () => {
    const redacted = new Redactor().redact("mail raunak@example.com");
    const restorer = new PlaceholderRestorer(redacted.map);

    const first = restorer.push("Sure, I will mail [[EMAIL");
    const second = restorer.push("_1]] today.");
    const tail = restorer.flush();

    expect(first).toBe("Sure, I will mail ");
    expect(second).toBe("raunak@example.com today.");
    expect(tail).toBe("");
  });

  it("holds back an unfinished placeholder until it resolves", () => {
    const redacted = new Redactor().redact("raunak@example.com");
    const restorer = new PlaceholderRestorer(redacted.map);

    expect(restorer.push("[[")).toBe("");
    expect(restorer.push("EMAIL_1]]")).toBe("raunak@example.com");
    expect(restorer.flush()).toBe("");
  });

  it("passes text through when nothing was redacted", () => {
    const restorer = new PlaceholderRestorer(new Map());
    expect(restorer.push("plain [[text]] here") + restorer.flush()).toBe("plain [[text]] here");
  });
});
