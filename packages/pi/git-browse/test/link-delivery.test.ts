import assert from "node:assert/strict";
import { test } from "node:test";

import { deliverBrowseLink } from "../src/link-delivery.ts";

const url = "https://github.com/org/project";

test("explicit copies, SSH and mosh never launch a browser", async () => {
  const calls: string[] = [];
  for (const env of [{}, { SSH_CONNECTION: "remote" }, { MOSH_IP: "remote" }]) {
    await deliverBrowseLink(
      { url, copy: !Object.keys(env).length },
      {
        env,
        open() {
          calls.push("opened");
          return Promise.resolve(true);
        },
        copy(link) {
          calls.push(link);
          return Promise.resolve();
        },
      },
    );
  }
  assert.deepEqual(calls, [url, url, url]);
});

test("browser success leaves the clipboard alone and browser failure falls back to copying", async () => {
  const copied: string[] = [];
  for (const opened of [true, false]) {
    const result = await deliverBrowseLink(
      { url, copy: false },
      {
        env: {},
        open: (link) => Promise.resolve(link === url && opened),
        copy(link) {
          copied.push(link);
          return Promise.resolve();
        },
      },
    );
    assert.equal(result.failed, false);
    assert.deepEqual(copied, opened ? [] : [url]);
  }
});

test("Markdown goes to the clipboard instead of the browser", async () => {
  const clipboardText = `[PR #17](${url}/pull/17)`;
  const copied: string[] = [];
  await deliverBrowseLink(
    { url: `${url}/pull/17`, copy: true, clipboardText },
    {
      env: {},
      open: () => assert.fail("Unexpected browser launch"),
      copy(text) {
        copied.push(text);
        return Promise.resolve();
      },
    },
  );
  assert.deepEqual(copied, [clipboardText]);
});

test("the URL remains visible if neither destination works", async () => {
  const result = await deliverBrowseLink(
    { url, copy: false },
    {
      env: {},
      open: () => Promise.reject(new Error("missing opener")),
      copy: () => Promise.reject(new Error("clipboard unavailable")),
    },
  );
  assert.equal(result.failed, true);
  assert.ok(result.message.includes(url));
});
