import { describe, expect, it } from "vitest";
import { findSecret, maskSecrets } from "./mask.js";

const JIRA = { name: "JIRA", value: "TOKENVALUE1" };

describe("maskSecrets", () => {
  it("replaces every occurrence with the secret's name", () => {
    expect(maskSecrets("a TOKENVALUE1 b", [JIRA])).toBe("a ***JIRA*** b");
    expect(maskSecrets("TOKENVALUE1TOKENVALUE1\nx=TOKENVALUE1", [JIRA])).toBe("***JIRA******JIRA***\nx=***JIRA***");
  });

  it("returns the same text without secrets or matches", () => {
    expect(maskSecrets("a TOKENVALUE1 b", [])).toBe("a TOKENVALUE1 b");
    expect(maskSecrets("nothing here", [JIRA])).toBe("nothing here");
    expect(maskSecrets("", [JIRA])).toBe("");
  });

  it("masks the longer value when one contains the other, in either order", () => {
    const long = { name: "LONG", value: "pre-TOKENVALUE1-post" };
    for (const secrets of [[JIRA, long], [long, JIRA]]) {
      expect(maskSecrets("pre-TOKENVALUE1-post TOKENVALUE1", secrets)).toBe("***LONG*** ***JIRA***");
    }
  });

  it("leaves nothing of two values that overlap in the text", () => {
    const secrets = [{ name: "A", value: "abcdefghij" }, { name: "B", value: "ghijklmnopq" }];
    expect(maskSecrets("<abcdefghijklmnopq>", secrets)).toBe("<***B***>");
  });

  it("leaves nothing of a value that overlaps itself", () => {
    expect(maskSecrets("<abcXabcXabcX>", [{ name: "A", value: "abcXabcX" }])).toBe("<***A***>");
  });

  it("does not mask inside a mask", () => {
    const secrets = [JIRA, { name: "B", value: "***JIRA***" }];
    expect(maskSecrets("TOKENVALUE1", secrets)).toBe("***JIRA***");
  });

  it("leaves values under 8 characters alone", () => {
    expect(maskSecrets("a 1234567 12345678 b", [{ name: "S", value: "1234567" }, { name: "E", value: "12345678" }])).toBe(
      "a 1234567 ***E*** b",
    );
  });

  it("masks the rest of a value cut off at the start", () => {
    expect(maskSecrets("ENVALUE1 rest", [JIRA])).toBe("***JIRA*** rest");
    expect(maskSecrets("OKENVALUE1", [JIRA])).toBe("***JIRA***");
    expect(maskSecrets("NVALUE1 rest", [JIRA])).toBe("NVALUE1 rest"); // 7 characters
    expect(maskSecrets("a ENVALUE1", [JIRA])).toBe("a ENVALUE1"); // not at the start
  });

  it("masks a cut value that runs into another secret", () => {
    const next = { name: "NEXT", value: "ALUE1-and-more" };
    expect(maskSecrets("ENVALUE1-and-more", [JIRA, next])).toBe("***NEXT***");
  });

  it("masks a multi-line value whole, by line, and cut off", () => {
    const pem = { name: "PEM", value: "line-one-xx\nshort\n  line-three-xx\n" };
    expect(maskSecrets("k:\nline-one-xx\nshort\n  line-three-xx\nend", [pem])).toBe("k:\n***PEM***\nend");
    expect(maskSecrets("> line-one-xx\r\n> short\r\n> line-three-xx\r\n", [pem])).toBe("> ***PEM***\r\n> short\r\n> ***PEM***\r\n");
    expect(maskSecrets("e-one-xx\nshort\n  line-three-xx\nend", [pem])).toBe("***PEM***\nend");
    expect(maskSecrets("e-one-xx\r\nend", [pem])).toBe("***PEM***\r\nend");
  });

  it("masks the start of a value cut off at the end", () => {
    expect(maskSecrets("rest TOKENVAL", [JIRA])).toBe("rest ***JIRA***");
    expect(maskSecrets("rest TOKENVA", [JIRA])).toBe("rest TOKENVA"); // 7 characters
    expect(maskSecrets("TOKENVAL rest", [JIRA])).toBe("TOKENVAL rest"); // not at the end
  });

  it("masks JSON-escaped and URL-encoded forms", () => {
    const s = { name: "S", value: 'pass"w/rd&1' };
    expect(maskSecrets(JSON.stringify({ a: s.value }), [s])).toBe('{"a":"***S***"}');
    expect(maskSecrets(`?t=${encodeURIComponent(s.value)}&x=1`, [s])).toBe("?t=***S***&x=1");
    const pem = { name: "PEM", value: "line-one-xx\nline-two-xx" };
    expect(maskSecrets(JSON.stringify(pem.value), [pem])).toBe('"***PEM***"');
  });

  it("masks base64 text that holds a value, as Basic auth does", () => {
    const b64 = (t: string) => Buffer.from(t).toString("base64");
    expect(maskSecrets(`> Authorization: Basic ${b64("me@example.com:TOKENVALUE1")}\n`, [JIRA])).toBe(
      "> Authorization: Basic ***JIRA***\n",
    );
    expect(maskSecrets(`x ${b64("nothing to hide here")} y`, [JIRA])).toBe(`x ${b64("nothing to hide here")} y`);
  });

  it("treats special characters in values and names literally", () => {
    expect(maskSecrets("x a.b*c$&(d y", [{ name: "S", value: "a.b*c$&(d" }])).toBe("x ***S*** y");
  });
});

describe("findSecret", () => {
  it("names the secret whose whole value is anywhere in the input", () => {
    expect(findSecret({ a: ["x", { b: "curl TOKENVALUE1 now" }] }, [JIRA])).toBe("JIRA");
    expect(findSecret({ TOKENVALUE1: 1 }, [JIRA])).toBe("JIRA");
    const pem = { name: "PEM", value: "-----BEGIN KEY-----\n\"abc\"\n" };
    expect(findSecret({ body: `see:\n${pem.value}` }, [JIRA, pem])).toBe("PEM");
    expect(findSecret({ body: "a -----BEGIN KEY----- header" }, [pem])).toBeNull();
  });

  it("ignores short values and input without one", () => {
    expect(findSecret({ a: "1234567" }, [{ name: "S", value: "1234567" }])).toBeNull();
    expect(findSecret({ a: "TOKENVALUE" }, [JIRA])).toBeNull();
    expect(findSecret({}, [JIRA])).toBeNull();
  });
});
