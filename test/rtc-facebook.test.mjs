import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  existsSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("only opted-in RTC searches use the Chrome slot, without exposing credentials or trusting model URLs", async () => {
  const home = mkdtempSync(join(tmpdir(), "rtc-fb-worker-"));
  const old = process.env.HOMEDAY_AI_WORKER_HOME;
  process.env.HOMEDAY_AI_WORKER_HOME = home;
  try {
    const { prepareFacebook, facebookQuery } =
      await import("../src/rtc-facebook.mjs");
    const { catalogBusy, runCatalog } = await import("../src/catalog.mjs");
    const connection = {
      url: "https://rtc.homeday.co.th/api/ai-worker",
      token: "test-secret",
    };
    const slot = { facebook: true, offer: { free: true } };
    const names = ["River Tower", "ริเวอร์ทาวเวอร์"];
    const data = {
      rtcCatalog: "facebook-groups-v1",
      names,
      sites: ["facebook.com/groups/bangkok/"],
    };
    const job = {
      id: 12,
      label: "Facebook · ค้นหา River Tower",
      tools: ["web"],
      system: "ค้นผ่านเครื่องมือค้นเว็บจากดัชนีสาธารณะเท่านั้น\nJSON schema",
      prompt: JSON.stringify(data),
    };
    const query = { names, groups: ["bangkok"] };
    assert.deepEqual(facebookQuery(connection, job), query);
    assert.deepEqual(
      facebookQuery(connection, {
        ...job,
        prompt: JSON.stringify({ ...data, rtcCatalog: undefined, queries: [] }),
      }),
      query,
    );
    assert.equal(
      facebookQuery({ ...connection, url: "https://elsewhere.test" }, job),
      null,
    );
    assert.equal(
      facebookQuery(connection, { ...job, label: "Facebook · อ่านโพสต์" }),
      null,
    );
    assert.equal(
      await prepareFacebook(connection, job, () => false, { facebook: false }),
      null,
    );
    for (const site of [
      "facebook.com/groups/../",
      "example.org",
      "facebook.com/groups/feed/",
    ]) {
      assert.throws(() =>
        facebookQuery(connection, {
          ...job,
          prompt: JSON.stringify({ ...data, sites: [site] }),
        }),
      );
    }
    writeFileSync(join(home, "rtc-ready"), "test");
    const inbox = join(home, "rtc-request.json");
    const pending = prepareFacebook(connection, job, () => false, slot);
    assert.equal(catalogBusy(), true);
    const request = JSON.parse(readFileSync(inbox, "utf8"));
    assert.deepEqual(request.facebook, query);
    assert.deepEqual(Object.keys(request).sort(), [
      "expires",
      "facebook",
      "id",
    ]);
    await runCatalog(connection, slot, {
      id: 10,
      url: "https://example.org",
      lease: "private",
    });
    assert.equal(JSON.parse(readFileSync(inbox, "utf8")).id, request.id);
    const response = join(home, "rtc-result-" + request.id + ".json");
    const post = {
      url: "https://www.facebook.com/groups/bangkok/posts/123",
      text: "ริเวอร์ทาวเวอร์ เช่า 12,000 บาท",
      date: "",
    };
    writeFileSync(
      response,
      JSON.stringify({
        posts: [
          post,
          post,
          { ...post, url: post.url.replace("bangkok", "other") },
          { ...post, url: post.url + "4", text: "Another project" },
          { ...post, url: "https://example.org" },
        ],
      }),
    );
    const result = await pending;
    assert.deepEqual(result.sources, [post.url]);
    assert.deepEqual(result.job.tools, []);
    assert.deepEqual(JSON.parse(result.job.prompt), { names, posts: [post] });
    assert.ok(
      result.job.system.includes("JSON schema") &&
        !result.job.system.includes("ดัชนีสาธารณะ"),
    );
    assert.equal(
      existsSync(inbox) || existsSync(response) || catalogBusy(),
      false,
    );
    const denied = prepareFacebook(connection, job, () => false, slot);
    const deniedId = JSON.parse(readFileSync(inbox, "utf8")).id;
    writeFileSync(
      join(home, "rtc-result-" + deniedId + ".json"),
      JSON.stringify({ error: { message: "permission missing" } }),
    );
    assert.equal(await denied, null);
    assert.match(
      readFileSync(join(home, "worker.log"), "utf8"),
      /ใช้ผลค้นเว็บแทน: permission missing/,
    );
    assert.equal(catalogBusy(), false);
  } finally {
    if (old === undefined) delete process.env.HOMEDAY_AI_WORKER_HOME;
    else process.env.HOMEDAY_AI_WORKER_HOME = old;
    rmSync(home, { recursive: true, force: true });
  }
});
