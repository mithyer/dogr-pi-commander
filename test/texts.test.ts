import assert from "node:assert/strict";
import { test } from "node:test";
import { sentence } from "../src/commander/texts.ts";

test("sentence: a text that ends like a sentence gets no second full stop, in whatever script", () => {
  assert.equal(sentence("Ship it"), "Ship it.");
  assert.equal(sentence("Ship version 1.2"), "Ship version 1.2.");
  for (const text of ["Ship it.", "Ship it!", "Ready?", "And so on\u2026", 'Say "done."', "(It is done.)", "\u5b8c\u6210\u3002", "\u5b8c\u6210\uff01", "\u300c\u5b8c\u6210\u3002\u300d"]) {
    assert.equal(sentence(text), text);
  }
  assert.equal(sentence("Ship it. \n"), "Ship it.");
  assert.equal(sentence("Ship it "), "Ship it.");
  assert.equal(sentence("\u5b8c\u6210"), "\u5b8c\u6210.");
});
