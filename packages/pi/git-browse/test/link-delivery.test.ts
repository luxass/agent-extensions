import { expect, it, vi } from "vitest";

import { deliverBrowseLink } from "../src/link-delivery.ts";

const url = "https://github.com/org/project";
const browse = { url, copy: false };
const clipboardText = `[PR #17](${url}/pull/17)`;

it("explicit copies, SSH, mosh and Markdown bypass the browser", async () => {
  const open = vi.fn(async () => true);
  const copy = vi.fn(async (_text: string) => {});
  const clipboard = { env: {}, open, copy };
  await deliverBrowseLink({ url, copy: true }, clipboard);
  await deliverBrowseLink(browse, { env: { SSH_CONNECTION: "remote" }, open, copy });
  await deliverBrowseLink(browse, { env: { MOSH_IP: "remote" }, open, copy });
  await deliverBrowseLink({ url: `${url}/pull/17`, copy: true, clipboardText }, clipboard);
  expect(open, "Unexpected browser launch").not.toHaveBeenCalled();
  expect(copy.mock.calls).toStrictEqual([[url], [url], [url], [clipboardText]]);
});

it("browser success leaves the clipboard alone and browser failure falls back to copying", async () => {
  for (const opened of [true, false]) {
    const open = vi.fn(async (_link: string) => opened);
    const copy = vi.fn(async (_text: string) => {});
    const result = await deliverBrowseLink(browse, { env: {}, open, copy });
    expect(open).toHaveBeenCalledExactlyOnceWith(url);
    expect(result.failed).toBe(false);
    expect(copy.mock.calls).toStrictEqual(opened ? [] : [[url]]);
  }
});

it("the URL remains visible if neither destination works", async () => {
  const copy = vi
    .fn<(text: string) => Promise<void>>()
    .mockRejectedValue(new Error("clipboard unavailable"));
  const result = await deliverBrowseLink(browse, {
    env: {},
    open: () => Promise.reject(new Error("missing opener")),
    copy,
  });
  expect(copy).toHaveBeenCalledExactlyOnceWith(url);
  expect(result.failed).toBe(true);
  expect(result.message).toContain(url);
});
