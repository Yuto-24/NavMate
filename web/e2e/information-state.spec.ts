import { expect, test } from "@playwright/test";

import { canMigrateLegacyRelease, createInformationState, presentUnreleased } from "../src/releaseNotes";
import type { InformationData } from "../src/releaseNotes";

const baselineUpdateId =
  "information:sha256:1aaa6d69025442f35549a1ea36157c30112fd54ff0ec7611ee40c8409e827ca0";
const lastSeenReleaseKey = "autonavlog.information.lastSeenRelease";
const lastSeenUpdateKey = "autonavlog.information.lastSeenUpdate";

test("an unchanged a4a92da legacy marker migrates to the update marker without deleting it", () => {
  const values = new Map([[lastSeenReleaseKey, "1.10.0"]]);
  const fakeStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  const { hasUnreadInformation } = createInformationState({ ...fakeStorage, removeItem: key => { values.delete(key); } });
  const data: InformationData = {
    information: { id: baselineUpdateId, releases: [] },
    compatibility: { legacyReleaseInformationIds: { "1.10.0": baselineUpdateId } },
  };

  {
    expect(hasUnreadInformation(data)).toBe(false);
    expect(values.get(lastSeenUpdateKey)).toBe(baselineUpdateId);
    expect(values.get(lastSeenReleaseKey)).toBe("1.10.0");

    const noticeOnlyUpdate: InformationData = {
      information: {
        id: "information:sha256:" + "b".repeat(64),
        releases: [],
        notices: [{ title: "Maintenance", text: "New schedule" }],
      },
      compatibility: { legacyReleaseInformationIds: {} },
    };
    expect(hasUnreadInformation(noticeOnlyUpdate)).toBe(true);
  }
});


test("Known Issue additions/edits warn, removals/order/releases notify normally, and metadata stays silent", () => {
  const values = new Map<string, string>();
  const { hasUnreadInformation, hasUnreadKnownIssues, markInformationSeen } = createInformationState({
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: key => { values.delete(key); },
  });
  const first = { id: "first", bodyHash: "a", title: "First", description: ["body"], sections: [] };
  const second = { ...first, id: "second", bodyHash: "b", title: "Second" };
  const data: InformationData = { information: { id: "initial", releases: [], knownIssuesId: "ab", knownIssues: [first, second] }, compatibility: { legacyReleaseInformationIds: {} } };
  {
    expect(hasUnreadKnownIssues(data)).toBe(true);
    expect(hasUnreadInformation(data)).toBe(true);
    markInformationSeen(data);
    expect(hasUnreadKnownIssues(data)).toBe(false);
    expect(hasUnreadInformation(data)).toBe(false);
    const changed = (id: string, issues = [first, second]): InformationData => ({ ...data, information: { ...data.information, id, knownIssues: issues } });
    for (const next of [changed("removed", [second]), changed("reordered", [second, first]), changed("release")]) {
      expect(hasUnreadInformation(next)).toBe(true);
      expect(hasUnreadKnownIssues(next)).toBe(false);
    }
    expect(hasUnreadInformation(changed("initial", [{ ...first, id: "renamed" }, second]))).toBe(false);
    expect(hasUnreadKnownIssues(changed("updated", [{ ...first, bodyHash: "changed" }, second]))).toBe(true);
    expect(hasUnreadKnownIssues(changed("added", [first, second, { ...first, id: "third" }]))).toBe(true);
    const next = changed("updated", [{ ...first, bodyHash: "changed" }, second]);
    markInformationSeen(next);
    expect(hasUnreadKnownIssues(next)).toBe(false);
    expect(hasUnreadInformation(next)).toBe(false);
  }
});

test("legacy migration accepts only an exact controlled Information snapshot", () => {
  const controlledData: InformationData = {
    information: { id: "information:sha256:controlled", releases: [] },
    compatibility: { legacyReleaseInformationIds: { "1.10.0": "information:sha256:controlled" } },
  };
  expect(canMigrateLegacyRelease("1.10.0", controlledData)).toBe(true);
  expect(canMigrateLegacyRelease("1.10.0", {
    ...controlledData,
    information: { ...controlledData.information, id: "information:sha256:changed" },
  })).toBe(false);
  expect(canMigrateLegacyRelease("1.9.5", controlledData)).toBe(false);
});

test("unreleased presentation distinguishes ready, empty and unavailable content independent of viewport", () => {
  const head = "a".repeat(40);
  const baseline = { version: "2.6.0", commit: "b".repeat(40) };
  const notes = { number: 543, title: "ISSUE543_UNRELEASED_SENTINEL", notes: "このビルドに含まれる変更を確認できます。" };
  const ready = presentUnreleased({ status: "ready", head, baseline, entries: [notes] });
  expect(ready).toEqual({
    unavailable: false,
    head: { label: head, url: "https://github.com/Yuto-24/NavMate/commit/" + head },
    baseline: { label: "v2.6.0", url: "https://github.com/Yuto-24/NavMate/releases/tag/v2.6.0" },
    message: null,
    entries: [{ number: 543, label: "#543 ISSUE543_UNRELEASED_SENTINEL", url: "https://github.com/Yuto-24/NavMate/pull/543", notes: notes.notes }],
  });
  const empty = presentUnreleased({ status: "ready", head, baseline, entries: [] });
  expect(empty).toEqual({ ...ready, message: "未リリースの変更はありません。", entries: [] });
  const unavailable = presentUnreleased({ status: "unavailable", head, entries: [notes] });
  expect(unavailable).toEqual({ ...ready, unavailable: true, baseline: null,
    message: "未リリースの変更を取得できませんでした。次回ビルド時に再取得します。", entries: [] });
});
