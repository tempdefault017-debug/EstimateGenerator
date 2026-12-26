// Pure estimate logic: no DOM or storage access.
(function (root) {
  "use strict";

  const toPaise = (rupees) => Math.round(rupees * 100);
  const hasLimit = (item) => item.max !== undefined;

  // Converts a raw record (form, imported file or Data.js) into a clean item.
  // Throws an Error with a readable message if the record is unusable.
  function normalizeItem(raw) {
    const isBlank = (v) => v === undefined || v === null || String(v).trim() === "";
    if (!raw || typeof raw !== "object") throw new Error("Item is not valid.");

    const name = String(raw.name ?? "").trim();
    if (!name) throw new Error("Item name is required.");

    const price = isBlank(raw.price) ? NaN : toPaise(Number(raw.price)) / 100;
    if (!Number.isFinite(price) || price <= 0) {
      throw new Error(`${name}: price must be more than 0.`);
    }
    const factorof = isBlank(raw.factorof) ? 1 : Number(raw.factorof);
    if (!Number.isFinite(factorof) || factorof <= 0) {
      throw new Error(`${name}: pack size must be more than 0.`);
    }
    const item = {
      name,
      price,
      Type: String(raw.Type ?? "").trim(),
      baseunit: String(raw.baseunit ?? "").trim(),
      factorof,
    };
    if (!isBlank(raw.id)) item.id = String(raw.id).trim();
    if (!isBlank(raw.max)) {
      const max = Number(raw.max);
      if (!Number.isInteger(max) || max < 0) {
        throw new Error(`${name}: max packs must be a whole number, or blank for no limit.`);
      }
      item.max = max;
    }
    return item;
  }

  // Picks random packs until the target is reached, then removes packs that
  // are not needed. The total ends at or just above the target. It falls short
  // only when every item has hit its max.
  // Returns { lines: [{ item, quantity, amount }], total } in rupees.
  function generateEstimate(items, target, random = Math.random) {
    const goal = toPaise(target);
    const pool = items
      .filter((item) => item.max !== 0)
      .map((item) => ({ item, price: toPaise(item.price), quantity: 0 }));
    const picked = new Set();
    let total = 0;

    const batchValue = () => pool.reduce((m, l) => Math.max(m, l.price), 0) * pool.length * 20;
    let batch = batchValue();

    while (total < goal && pool.length) {
      const index = Math.floor(random() * pool.length);
      const line = pool[index];
      // One pack at a time normally; several for very large targets, so the
      // number of steps stays small.
      let packs = Math.max(1, Math.floor((goal - total) / batch));
      if (hasLimit(line.item)) packs = Math.min(packs, line.item.max - line.quantity);

      line.quantity += packs;
      total += packs * line.price;
      picked.add(line);

      if (hasLimit(line.item) && line.quantity >= line.item.max) {
        pool.splice(index, 1);
        batch = batchValue();
      }
    }

    const lines = [...picked];
    if (total > goal) {
      // Trim in random order so the same items are not always reduced.
      const order = lines.slice();
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      for (const line of order) {
        const packs = Math.min(line.quantity, Math.floor((total - goal) / line.price));
        line.quantity -= packs;
        total -= packs * line.price;
      }
    }

    return {
      lines: lines
        .filter((line) => line.quantity > 0)
        .map(({ item, price, quantity }) => ({
          item: { ...item },
          quantity,
          amount: (price * quantity) / 100,
        })),
      total: total / 100,
    };
  }

  // Ways to take the extra amount off an estimate, best first. None of them
  // brings the total below the target.
  //  1. Take whole packs off an item, when the extra covers at least one pack.
  //  2. Lower one item's price by exactly the extra, largest price first,
  //     because that is where the change shows least.
  //  3. Drop an item completely.
  // Returns [{ line, packs, quantity, amount, cut }]: the line's new values.
  function suggestReductions(lines, target) {
    const extra = toPaise(sumAmounts(lines)) - toPaise(target);
    if (extra <= 0) return [];
    const fewerPacks = [];
    const lowerPrice = [];
    const dropItem = [];
    lines.forEach((line) => {
      const amount = toPaise(line.amount);
      if (amount <= 0) return;
      const option = (packs, cut) => ({
        line, packs, quantity: line.quantity - packs, amount: (amount - cut) / 100, cut: cut / 100,
      });
      const packs = Math.min(line.quantity - 1, Math.floor((extra * line.quantity) / amount));
      if (packs > 0) fewerPacks.push(option(packs, Math.floor((amount * packs) / line.quantity)));
      if (amount > extra) lowerPrice.push(option(0, extra));
      else dropItem.push(option(line.quantity, amount));
    });
    const largestCut = (a, b) => b.cut - a.cut;
    return [
      ...fewerPacks.sort(largestCut),
      ...lowerPrice.sort((a, b) => b.line.amount - a.line.amount),
      ...dropItem.sort(largestCut),
    ];
  }

  // ---------- Catalogue: Data.js combined with browser changes, matched by id ----------
  const FIELDS = ["name", "price", "Type", "baseunit", "factorof", "max"];
  const sameItem = (a, b) => FIELDS.every((field) => a[field] === b[field]);
  const newId = () =>
    "user-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);

  // Data.js rows. A missing or repeated id gets a stable one based on the name.
  function readSeed(records) {
    const used = new Set();
    return records.map((record) => {
      const item = normalizeItem(record);
      const base = "name:" + item.name.toLowerCase();
      if (!item.id || used.has(item.id)) {
        let n = 1;
        while (used.has(`${base}#${n}`)) n++;
        item.id = `${base}#${n}`;
      }
      used.add(item.id);
      return item;
    });
  }

  // Lists saved before ids existed: match rows to Data.js by name (same price
  // first), and give anything else a new id.
  function attachIds(records, seed) {
    const list = records.map(normalizeItem);
    const used = new Set();
    list.forEach((item) => {
      if (item.id && used.has(item.id)) delete item.id;
      if (item.id) used.add(item.id);
    });
    const claim = (matches) =>
      list.forEach((item) => {
        if (item.id) return;
        const match = seed.find((s) => !used.has(s.id) && matches(s, item));
        if (match) {
          item.id = match.id;
          used.add(match.id);
        }
      });
    claim(sameItem);
    claim((s, item) => s.name === item.name && s.price === item.price);
    claim((s, item) => s.name === item.name);
    list.forEach((item) => {
      if (!item.id) item.id = newId();
    });
    return list;
  }

  // Browser changes win over Data.js for the same id. Rows never changed in
  // the browser come from Data.js, so its new rows and prices still show up.
  function mergeCatalogue(seed, { changed = [], deleted = [] }) {
    const local = new Map(changed.map((record) => {
      const item = normalizeItem(record);
      return [item.id, item];
    }));
    const gone = new Set(deleted);
    const seedIds = new Set(seed.map((s) => s.id));
    return [
      ...[...local.values()].filter((item) => !seedIds.has(item.id)),
      ...seed.filter((s) => !gone.has(s.id)).map((s) => local.get(s.id) || { ...s }),
    ];
  }

  // The part of the list that differs from Data.js; this is what gets saved.
  function diffCatalogue(seed, items) {
    const seedById = new Map(seed.map((s) => [s.id, s]));
    const ids = new Set(items.map((item) => item.id));
    return {
      changed: items.filter((item) => {
        const original = seedById.get(item.id);
        return !original || !sameItem(original, item);
      }),
      deleted: seed.filter((s) => !ids.has(s.id)).map((s) => s.id),
    };
  }

  // ---------- Reading and writing the Data.js file ----------
  const DATA_FILE = /^([\s\S]*?\bdata\s*=\s*)(\[[\s\S]*\])\s*;?\s*$/;

  // Applies browser changes to the text of Data.js: rows with a known id are
  // updated in place, new rows go at the end, deleted rows are removed.
  function updateDataFile(text, changes) {
    const match = DATA_FILE.exec(text);
    if (!match) throw new Error("This file does not contain the item list (data = [ ... ]).");
    let records;
    try {
      records = JSON.parse(match[2]);
    } catch {
      throw new Error("The item list in this file has a formatting mistake, such as a missing or extra comma.");
    }
    const before = readSeed(records);
    const known = new Set(before.map((item) => item.id));
    const merged = mergeCatalogue(before, changes);
    const items = [
      ...merged.filter((item) => known.has(item.id)),
      ...merged.filter((item) => !known.has(item.id)).reverse(), // oldest first
    ];

    const { changed, deleted } = diffCatalogue(before, items);
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    const rows = items.map((item) => {
      const fields = ["id", ...FIELDS].filter((key) => item[key] !== undefined);
      return "    {" + fields.map((key) => `"${key}": ${JSON.stringify(item[key])}`).join(", ") + "}";
    });
    return {
      text: match[1] + "[" + eol + rows.join("," + eol) + eol + "];" + eol,
      items,
      updated: changed.filter((item) => known.has(item.id)),
      added: changed.filter((item) => !known.has(item.id)),
      removed: before.filter((item) => deleted.includes(item.id)),
    };
  }

  // ---------- Amount in words, Indian system ----------
  const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten",
    "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

  function numberInWords(n) {
    const parts = [];
    const take = (size, one, many) => {
      const count = Math.floor(n / size);
      if (count) parts.push(numberInWords(count), count === 1 ? one : many);
      n %= size;
    };
    take(1e7, "Crore", "Crores");
    take(1e5, "Lakh", "Lakhs");
    take(1000, "Thousand", "Thousand");
    take(100, "Hundred", "Hundred");
    if (n >= 20) {
      parts.push(TENS[Math.floor(n / 10)]);
      n %= 10;
    }
    if (n) parts.push(ONES[n]);
    return parts.join(" ");
  }

  // 1050000.5 -> "Rupees Ten Lakhs Fifty Thousand and Fifty Paise Only"
  function amountInWords(amount) {
    const paise = toPaise(amount);
    const rupees = Math.floor(paise / 100);
    const rest = paise % 100;
    return (
      "Rupees " + (numberInWords(rupees) || "Zero") +
      (rest ? " and " + numberInWords(rest) + " Paise" : "") + " Only"
    );
  }

  const sumAmounts = (lines) => lines.reduce((sum, l) => sum + toPaise(l.amount), 0) / 100;

  const api = {
    normalizeItem, generateEstimate, suggestReductions, sumAmounts,
    sameItem, newId, readSeed, attachIds, mergeCatalogue, diffCatalogue,
    updateDataFile, amountInWords,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.EstimateLogic = api;
})(typeof window !== "undefined" ? window : globalThis);
