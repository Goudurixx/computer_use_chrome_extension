import assert from "node:assert/strict";
import test from "node:test";
import { parseKeys } from "../keys.js";
import { isAllowed, normalizeUrl, parseSites } from "../sites.js";

test("a listed site covers its subdomains only", () => {
  const sites = parseSites("https://Example.com/path, arxiv.org");
  assert.deepEqual(sites, ["example.com", "arxiv.org"]);
  assert.ok(isAllowed("https://example.com/a", sites));
  assert.ok(isAllowed("https://www.example.com", sites));
  assert.ok(!isAllowed("https://notexample.com", sites));
  assert.ok(!isAllowed("https://example.com.evil.net", sites));
  assert.ok(!isAllowed("https://example.com@evil.net", sites));
  assert.ok(!isAllowed("https://evil.net\\@example.com", sites));
});

test("* leaves out local addresses and other schemes", () => {
  assert.ok(isAllowed("https://any.site", ["*"]));
  for (const url of [
    "http://localhost:3000", "http://127.0.0.1", "http://2130706433", "http://0x7f.1", "http://[::1]/",
    "http://192.168.1.1", "http://router", "http://nas.local", "http://localhost./",
    "file:///etc/passwd", "javascript:alert(1)", "chrome://settings", "data:text/html,x",
  ]) assert.ok(!isAllowed(url, ["*"]), url);
  assert.ok(isAllowed("http://localhost:3000", ["*", "localhost"]));
});

test("a URL without a scheme becomes https", () => {
  assert.equal(normalizeUrl("example.com/a"), "https://example.com/a");
  assert.equal(normalizeUrl("localhost:3000"), "https://localhost:3000");
  assert.equal(normalizeUrl("javascript:alert(1)"), "javascript:alert(1)");
});

test("keys", () => {
  assert.deepEqual(parseKeys("ctrl+a")[0].commands, ["selectAll"]);
  assert.equal(parseKeys("ctrl+a")[0].text, undefined);
  assert.equal(parseKeys("shift+a")[0].text, "A");
  assert.equal(parseKeys("+")[0].text, "+");
  assert.deepEqual(parseKeys("Backspace Return").map((k) => k.key), ["Backspace", "Enter"]);
  assert.throws(() => parseKeys("nope"));
});
