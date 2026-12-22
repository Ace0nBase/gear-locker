import test from "node:test";
import assert from "node:assert/strict";
import {
  cloudIsReady, cloudReadyNeed, unsyncedCloudRows, kitsUnsynced, hasUnsyncedCloudChanges,
  cloudRetryDelay, shouldRetryCloudPush, remoteMarksPushed,   syncBannerModel, signOutConfirmNeeded,
  signOutConfirmMessage, settleOrTimeout, SIGN_OUT_WAIT_MS, SIGN_OUT_PUSH_MS, SIGN_OUT_CLEAR_MS,
  CLOUD_COMMIT_MS, CLOUD_RETRY_MS, CLOUD_RETRY_MAX_MS, syncBannerShouldShow, firestoreClientStalled,
  pendingStashKey, pendingCloudStash, writePendingCloudStash, readPendingCloudStash, clearPendingCloudStash,
  applyPendingCloudStash, clearUserLocal,
} from "../js/logic.js";

test("cloud writes wait until every locker collection and kits have reported", () => {
  assert.equal(cloudReadyNeed(9), 10);
  assert.equal(cloudIsReady(9, 9), false);
  assert.equal(cloudIsReady(10, 9), true);
});

test("local rows stay unsynced until the pushed stamp matches", () => {
  const collections = {
    items: [
      { id: "pvs", name: "PVS-31A", updatedAt: "2026-12-21T18:00:00.000Z" },
      { id: "old", name: "Poncho", updatedAt: "2026-12-01T00:00:00.000Z" },
    ],
    wish: [{ id: "w1", updatedAt: "2026-12-21T18:01:00.000Z" }],
  };
  const pushed = { "items/old": "2026-12-01T00:00:00.000Z" };
  const missing = unsyncedCloudRows(collections, pushed);
  assert.deepEqual(missing.map(r => r.id).sort(), ["pvs", "w1"]);
  pushed["items/pvs"] = "2026-12-21T18:00:00.000Z";
  pushed["wish/w1"] = "2026-12-21T18:01:00.000Z";
  assert.equal(unsyncedCloudRows(collections, pushed).length, 0);
  assert.equal(hasUnsyncedCloudChanges(collections, pushed, { a: 1 }, JSON.stringify({ a: 1 }), true), false);
  assert.equal(hasUnsyncedCloudChanges(collections, pushed, { a: 2 }, JSON.stringify({ a: 1 }), true), true);
});

test("kits are not treated as unsynced before the kits snapshot arrives", () => {
  assert.equal(kitsUnsynced({ pack: 1 }, "", false), false);
  assert.equal(kitsUnsynced({ pack: 1 }, "", true), true);
  assert.equal(kitsUnsynced({ pack: 1 }, JSON.stringify({ pack: 1 }), true), false);
});

test("a remote snapshot does not mark a newer local edit as pushed", () => {
  assert.equal(remoteMarksPushed("2026-12-21T18:00:00.000Z", "2026-12-20T00:00:00.000Z"), false);
  assert.equal(remoteMarksPushed("2026-12-21T18:00:00.000Z", "2026-12-21T18:00:00.000Z"), true);
  assert.equal(remoteMarksPushed("", "2026-12-21T18:00:00.000Z"), true);
});

test("sync retries after a skipped or failed write, and stops when signed out", () => {
  assert.equal(shouldRetryCloudPush({ signedIn: true, ready: false }), true);
  assert.equal(shouldRetryCloudPush({ signedIn: true, ready: true, unsynced: true }), true);
  assert.equal(shouldRetryCloudPush({ signedIn: true, ready: true, pendingWrites: true }), true);
  assert.equal(shouldRetryCloudPush({ signedIn: true, ready: true, syncError: true }), true);
  assert.equal(shouldRetryCloudPush({ signedIn: true, ready: true }), false);
  assert.equal(shouldRetryCloudPush({ signedIn: false, ready: false, unsynced: true }), false);
  assert.equal(shouldRetryCloudPush({ signedIn: true, signingOut: true, unsynced: true }), false);
  assert.equal(cloudRetryDelay(0), CLOUD_RETRY_MS);
  assert.equal(cloudRetryDelay(1), CLOUD_RETRY_MS * 2);
  assert.equal(cloudRetryDelay(8), CLOUD_RETRY_MAX_MS);
});

test("the unsynced banner stays hidden when the locker is cleanly synced", () => {
  const clean = syncBannerModel({ signedIn: true, ready: true, unsynced: false, pendingWrites: false, syncError: false, fromCache: false, online: true });
  assert.equal(clean.show, false);
  const signedOut = syncBannerModel({ signedIn: false, unsynced: true });
  assert.equal(signedOut.show, false);
  const dirty = syncBannerModel({ signedIn: true, ready: true, unsynced: true, online: true, fromCache: false });
  assert.equal(dirty.show, true);
  assert.equal(dirty.retry, true);
  assert.equal(dirty.exportBackup, true);
  assert.match(dirty.text, /not saved to your account yet/);
  const failed = syncBannerModel({ signedIn: true, ready: true, unsynced: true, syncError: true });
  assert.match(failed.text, /Sync failed/);
  const stuck = syncBannerModel({ signedIn: true, ready: false, hasLocalRows: true, readyWaited: true });
  assert.equal(stuck.show, true);
  const connecting = syncBannerModel({ signedIn: true, ready: false, hasLocalRows: false, readyWaited: false });
  assert.equal(connecting.show, false);
  assert.equal(syncBannerShouldShow(dirty, 200), false);
  assert.equal(syncBannerShouldShow(dirty, 1200), true);
  assert.equal(syncBannerShouldShow(failed, 0), true);
  assert.equal(firestoreClientStalled("FIRESTORE (10.12.2) INTERNAL ASSERTION FAILED: Unexpected state"), true);
  assert.equal(firestoreClientStalled("network down"), false);
});

test("sign-out asks before dropping unsynced local writes and uses bounded waits", async () => {
  assert.equal(SIGN_OUT_WAIT_MS, 1500);
  assert.equal(SIGN_OUT_PUSH_MS, 4000);
  assert.equal(SIGN_OUT_CLEAR_MS, 2500);
  assert.equal(CLOUD_COMMIT_MS, 12000);
  assert.equal(signOutConfirmNeeded(true), false);
  assert.equal(signOutConfirmNeeded(false), true);
  assert.equal(signOutConfirmNeeded(true, true), true);
  assert.equal(signOutConfirmNeeded(true, false), false);
  assert.match(signOutConfirmMessage(true), /only on this device/);
  assert.match(signOutConfirmMessage(true), /Export a backup/);
  const started = Date.now();
  assert.equal(await settleOrTimeout(new Promise(() => {}), 40), false);
  assert.ok(Date.now() - started < 500);
  assert.equal(await settleOrTimeout(Promise.resolve("cleared"), 40), true);
});

function memStorage(seed) {
  const data = { ...seed };
  return {
    getItem: k => (k in data ? data[k] : null),
    setItem: (k, v) => { data[k] = String(v); },
    removeItem: k => { delete data[k]; },
    key: i => Object.keys(data)[i] || null,
    get length() { return Object.keys(data).length; },
    dump: () => ({ ...data }),
  };
}

test("an unsynced new item is stashed immediately and survives a reload for the same account only", () => {
  const storage = memStorage();
  const collections = {
    items: [
      { id: "old", name: "Poncho", updatedAt: "2026-12-01T00:00:00.000Z" },
      { id: "new", name: "5500 DN New", updatedAt: "2026-12-22T18:00:00.000Z", paid: 110, paidSource: "manual" },
    ],
    ammo: [{ id: "a1", updatedAt: "2026-12-22T18:00:01.000Z" }],
  };
  const pushed = { "items/old": "2026-12-01T00:00:00.000Z" };
  const stash = pendingCloudStash("uid-a", collections, pushed, {}, "{}", true);
  assert.deepEqual(stash.collections.items.map(r => r.id), ["new"]);
  assert.equal(stash.collections.items[0].paid, 110);
  assert.equal(stash.collections.items[0].paidSource, "manual");
  assert.deepEqual(stash.collections.ammo.map(r => r.id), ["a1"]);
  writePendingCloudStash(storage, "uid-a", stash);
  assert.equal(readPendingCloudStash(storage, "uid-b"), null);
  const restored = readPendingCloudStash(storage, "uid-a");
  const afterReload = applyPendingCloudStash({ items: [], ammo: [] }, restored);
  assert.equal(afterReload.items.some(r => r.id === "new" && r.name === "5500 DN New"), true);
  assert.equal(afterReload.ammo.some(r => r.id === "a1"), true);
  const inflight = pendingCloudStash("uid-a", collections, { ...pushed, "items/new": "2026-12-22T18:00:00.000Z", "ammo/a1": "2026-12-22T18:00:01.000Z" }, {}, "{}", true, { new: { writeId: "w1" } });
  assert.deepEqual(inflight.collections.items.map(r => r.id), ["new"]);
  writePendingCloudStash(storage, "uid-a", pendingCloudStash("uid-a", { items: collections.items }, { "items/old": "2026-12-01T00:00:00.000Z", "items/new": "2026-12-22T18:00:00.000Z" }, {}, "{}", true));
  assert.equal(storage.getItem(pendingStashKey("uid-a")), null);
  writePendingCloudStash(storage, "uid-a", stash);
  clearUserLocal(storage);
  clearPendingCloudStash(storage);
  assert.equal(storage.getItem(pendingStashKey("uid-a")), null);
});
