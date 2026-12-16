import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("catalog slot stays local, has one independent lease, and returns only to the connected app", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hd-catalog-"));
  const original = global.fetch;
  const previous = process.env.HOMEDAY_AI_WORKER_HOME;
  process.env.HOMEDAY_AI_WORKER_HOME = dir;
  try {
    const { catalogBusy, catalogSlot, runCatalog, runPublicCatalog } =
      await import("../src/catalog.mjs");
    const conn = {
      url: "https://rtc.homeday.co.th/api/ai-worker",
      token: "local-test",
    };
    assert.equal(catalogSlot(conn), null);
    writeFileSync(join(dir, "rtc-ready"), "test");
    writeFileSync(
      join(dir, "rtc-browser.json"),
      JSON.stringify({ profile: "Profile 9" }),
    );
    assert.equal(
      catalogSlot({ ...conn, url: "https://example.org/api/ai-worker" }),
      null,
    );
    const slot = { offer: { version: 1, free: true } };
    const job = {
      url: "https://www.ddproperty.com/en/condo-for-rent/at-example",
      domain: "ddproperty.com",
      id: 9,
      browser: true,
      lease: "test-lease",
      recipe: { version: 1 },
    };
    const requests = [];
    global.fetch = async (url, opts) => {
      requests.push([url, JSON.parse(opts.body)]);
      return Response.json({ ok: true });
    };
    const result = runCatalog(conn, slot, job);
    assert.equal(catalogBusy(), true);
    const file = join(dir, "rtc-request.json");
    const request = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(request.url, job.url);
    assert.equal(request.lease, undefined);
    assert.equal(request.token, undefined);
    await runCatalog(conn, slot, { ...job, id: 12 });
    assert.equal(JSON.parse(readFileSync(file, "utf8")).id, request.id);
    const response = join(dir, "rtc-result-" + request.id + ".json");
    const error = { code: "blocked", message: "verification", httpStatus: 202 };
    writeFileSync(response, JSON.stringify({ error }));
    await result;
    assert.equal(catalogBusy(), false);
    assert.equal(existsSync(file) || existsSync(response), false);
    assert.deepEqual(requests, [
      [
        "https://rtc.homeday.co.th/api/crawler-worker",
        { action: "finish", id: 9, lease: "test-lease", error },
      ],
    ]);
    const script = join(dir, "adapter.cjs");
    writeFileSync(
      script,
      'exports.fetchCrawlPage=async url=>({url,type:"text/html",html:"sample",status:200});',
    );
    const local = { offer: { scriptFree: true }, script };
    await runPublicCatalog(conn, local, {
      ...job,
      browser: false,
      domain: "example.org",
    });
    assert.equal(requests.length, 1);
    await runPublicCatalog(conn, local, {
      ...job,
      browser: false,
      domain: "propertyhub.in.th",
      url: "https://propertyhub.in.th/catalog",
    });
    assert.equal(requests.length, 2);
    assert.equal(requests[1][1].page.html, "sample");
    assert.equal(requests[1][1].lease, job.lease);
    assert.equal(catalogBusy(), false);
  } finally {
    global.fetch = original;
    if (previous === undefined) delete process.env.HOMEDAY_AI_WORKER_HOME;
    else process.env.HOMEDAY_AI_WORKER_HOME = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});
