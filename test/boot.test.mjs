import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const script = fs.readFileSync(new URL("../page/boot.js", import.meta.url), "utf8");

test("launcher navigates without network probes or waiting for timers", async () => {
  const theme = { lang: "zh", dark: true, tokens: { accent: "blue" } };
  for (const magpie of [undefined, { ready: Promise.resolve(theme), service: "/_magpie/service/test/" }]) {
    let target;
    let probes = 0;
    await vm.runInNewContext(script, {
      magpie,
      navigator: { language: "en" },
      document: { getElementById: () => ({}) },
      location: { replace(url) { target = url; } },
      setTimeout() {},
      fetch() {
        probes++;
        throw new Error("Blocked by CSP");
      },
    });
    assert.equal(probes, 0);
    const [path, payload] = target.split("#boot=");
    assert.equal(path, magpie ? "/_magpie/service/test/ui/" : "http://127.0.0.1:37412/ui/");
    assert.deepEqual(JSON.parse(decodeURIComponent(payload)), magpie ? theme : { lang: "en", dark: null, tokens: null });
  }
});
