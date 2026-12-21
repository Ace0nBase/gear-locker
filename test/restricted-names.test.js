import test from "node:test";
import assert from "node:assert/strict";
import {
  saleRestricted, lookupAnswerRestricted, pickModelAnswer, settleLookup, settleDeal, countedValue, csvExportField,
  keepManualPrice, gunMarketUrl, stripGunMarketText, stripGunMarketSources, applyMarketPrices, userEnteredPrice,
  lookupPlan, saveNeedsLookup, bulkLookupIds, singleLookupIds, stampManualPrices, photoIdBlocked, photoIdHardBlocked,
} from "../js/logic.js";

const openShelves = [
  { category: "Firearms", name: "North line" },
  { category: "Suppressors", name: "Tube" },
  { category: "Ammunition", name: "Practice box" },
  { category: "Ammo", name: "Practice box" },
  { category: "Lower receivers", name: "Widget" },
  { category: "Magazines", name: "PMAG 30" },
  { category: "Triggers & Parts", name: "Widget" },
  { category: "Pouches", name: "Admin pouch", arm: "FA" },
  { kind: "ammo", name: "Practice box" },
];

test("previously restricted shelves now take prices, links, and alerts", () => {
  openShelves.forEach(item => {
    assert.equal(saleRestricted(item), false, JSON.stringify(item));
    const settled = settleLookup(item, {
      retailNew: 40, usedLow: 20, usedHigh: 30, value: 28, weightOz: 12,
      priceNote: "GunBroker $40", weightNote: "maker spec 12 oz",
      sources: [{ label: "GunBroker", url: "https://www.gunbroker.com/item/1" }],
    });
    assert.equal(settled.apply, true, JSON.stringify(item));
    assert.equal(settled.retailNew, 40, JSON.stringify(item));
    assert.equal(settled.value, 28, JSON.stringify(item));
    assert.equal(settled.sources[0].url, "https://www.gunbroker.com/item/1", JSON.stringify(item));
    const deal = settleDeal(item, { price: 35, where: "GunBroker", url: "https://www.gunbroker.com/item/1", note: "in stock" });
    assert.equal(deal.price, 35, JSON.stringify(item));
    assert.equal(deal.url, "https://www.gunbroker.com/item/1", JSON.stringify(item));
    assert.equal(deal.restricted, false, JSON.stringify(item));
    const filled = applyMarketPrices({ ...item, paid: 18, paidSource: "manual" }, {
      retailNew: 40, value: 28, sources: [{ label: "GunBroker", url: "https://www.gunbroker.com/item/1" }], priceNote: "on sale",
    }, "2026-10-27");
    assert.equal(filled.paid, 18, JSON.stringify(item));
    assert.equal(filled.paidSource, "manual", JSON.stringify(item));
    assert.equal(filled.retailNew, 40, JSON.stringify(item));
    assert.equal(filled.priceSource, "market", JSON.stringify(item));
    assert.equal(countedValue(filled), 28, JSON.stringify(item));
    assert.equal(csvExportField(filled, "retailNew"), 40, JSON.stringify(item));
    assert.equal(lookupPlan({ ...item, id: "x" }).price, true, JSON.stringify(item));
    assert.equal(photoIdHardBlocked(item), false, JSON.stringify(item));
    assert.equal(photoIdBlocked(false, item), false, JSON.stringify(item));
  });
});

test("firearm retailer links stay on the lookup answer", () => {
  assert.equal(gunMarketUrl("https://www.gunbroker.com/item/1"), false);
  assert.equal(lookupAnswerRestricted({ sources: [{ label: "listing", url: "https://gunbroker.com/x" }] }), false);
  assert.deepEqual(stripGunMarketSources([
    { label: "GunBroker", url: "https://www.gunbroker.com/item/1" },
    { label: "http shop", url: "http://example.com/x" },
  ]).map(s => s.url), ["https://www.gunbroker.com/item/1"]);
  assert.equal(stripGunMarketText("See https://www.gunbroker.com/item/1 today"), "See https://www.gunbroker.com/item/1 today");
  const picked = pickModelAnswer('{"retailNew":40,"sources":[{"label":"GunBroker","url":"https://www.gunbroker.com/item/1"}]}');
  assert.equal(picked.sources[0].url, "https://www.gunbroker.com/item/1");
});

test("more than one JSON object still drops every link", () => {
  const text = '{"retailNew":40,"value":28,"sources":[{"label":"Local shelf","url":"https://example.com/harbor"}]} {"retailNew":40,"value":28,"url":"https://www.gunbroker.com/item/77","sources":[{"label":"listing","url":"https://www.luckygunner.com/rifle"}]}';
  const picked = pickModelAnswer(text);
  assert.equal(picked.linksDropped, true);
  assert.deepEqual(picked.sources, []);
  assert.equal(picked.url, "");
  assert.equal(picked.retailNew, 40);
});

test("a hand-entered price is kept and a Market check can still run", () => {
  const quote = { retailNew: 99, usedLow: 40, usedHigh: 50, value: 60, priceNote: "Shelf", sources: [{ label: "Shelf", url: "https://example.com/shelf" }] };
  const manual = { id: "manual", category: "Firearms", name: "Rifle", retailNew: 80, value: 70, priceSource: "manual", valueSource: "manual", weight: 40 };
  const applied = applyMarketPrices(manual, quote, "2026-10-28");
  assert.equal(applied.retailNew, 80);
  assert.equal(applied.value, 70);
  assert.equal(applied.priceSource, "manual");
  assert.equal(userEnteredPrice(manual), true);
  assert.equal(lookupPlan(manual).price, false);
  assert.deepEqual(singleLookupIds([manual]), ["manual"]);
  assert.equal(bulkLookupIds([manual]).includes("manual"), false);
  const stamped = stampManualPrices({ category: "Firearms", name: "Rifle", retailNew: 80, value: 70 }, null, { retail: true, value: true });
  assert.equal(stamped.priceSource, "manual");
  assert.equal(stamped.valueSource, "manual");
  const kept = keepManualPrice(manual, { retailWasManual: true, valueWasManual: true });
  assert.equal(kept.retailNew, 80);
  assert.equal(saveNeedsLookup({ ...manual, weight: null }), true);
});
