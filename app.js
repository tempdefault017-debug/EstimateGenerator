(function () {
  "use strict";
  const {
    normalizeItem, generateEstimate, suggestReductions, sumAmounts,
    sameItem, newId, readSeed, attachIds, mergeCatalogue, diffCatalogue,
    updateDataFile, amountInWords,
  } = window.EstimateLogic;
  const $ = (id) => document.getElementById(id);
  const CATALOGUE_KEY = "estimateGenerator.catalogue"; // { changed, deleted } relative to Data.js
  const OLD_ITEMS_KEY = "estimateGenerator.items"; // full list without ids, from the first version
  const EXCLUDED_KEY = "estimateGenerator.excluded"; // ids left out when generating
  const SHOP_KEY = "estimateGenerator.shop";
  // Blank on purpose: this file is public. Real details are entered under
  // "Shop details" and stay in the browser.
  const DEFAULT_SHOP = { name: "", address: "", gstin: "", proprietor: "" };
  const COLUMNS = [
    { key: "name", label: "Item name" },
    { key: "price", label: "Price per pack", number: true },
    { key: "factorof", label: "Pack size", number: true },
    { key: "baseunit", label: "Unit", list: "units" },
    { key: "Type", label: "Pack type", list: "types" },
    { key: "max", label: "Max packs", number: true, placeholder: "No limit" },
  ];
  const money = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });

  // ---------- Messages and storage ----------
  // Lets a message be swiped away in either direction, or closed with its button.
  // Returns a function that puts the message back in place.
  function setupDismiss(box, onDismiss) {
    let startX = null;
    let shift = 0;
    let timer = null;
    const place = (x) => {
      shift = x;
      box.style.transform = x ? `translateX(${x}px)` : "";
      box.style.opacity = x ? Math.max(0, 1 - Math.abs(x) / box.offsetWidth) : "";
    };
    const reset = () => {
      clearTimeout(timer);
      timer = null;
      startX = null;
      box.classList.remove("dragging");
      place(0);
    };
    const dismiss = (direction) => {
      startX = null;
      box.classList.remove("dragging");
      place(direction * box.offsetWidth);
      timer = setTimeout(() => {
        reset();
        onDismiss();
      }, 600); // matches the .message transition in styles.css
    };
    box.addEventListener("pointerdown", (event) => {
      if (timer || !event.isPrimary || event.button !== 0 || event.target.closest("button")) return;
      startX = event.clientX;
      box.setPointerCapture(event.pointerId);
      box.classList.add("dragging");
    });
    box.addEventListener("pointermove", (event) => {
      if (startX !== null) place(event.clientX - startX);
    });
    box.addEventListener("pointerup", () => {
      if (startX === null) return;
      if (Math.abs(shift) < Math.min(110, box.offsetWidth * 0.3)) {
        reset();
        return;
      }
      haptic(10);
      dismiss(Math.sign(shift));
    });
    box.addEventListener("pointercancel", () => {
      if (startX !== null) reset();
    });
    box.querySelector(".message-close").addEventListener("click", () => {
      if (!timer) dismiss(1);
    });
    return reset;
  }

  const resetMessage = setupDismiss($("message"), () => showMessage(""));

  function showMessage(text, isError = false) {
    resetMessage();
    $("message-text").textContent = text;
    $("message").classList.toggle("error", isError);
    $("message").hidden = !text;
  }

  function load(key) {
    try {
      return JSON.parse(localStorage.getItem(key));
    } catch {
      return null;
    }
  }

  function save(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      showMessage("This browser blocked saving. Export a backup before closing the page.", true);
      return false;
    }
  }

  const loadedSeed = readSeed(window.data || []); // Data.js as this page loaded it
  let seed = loadedSeed; // Data.js as it is now; replaced after "Update Data"
  let seedById = new Map(seed.map((item) => [item.id, item]));
  const defaultItems = () => seed.map((item) => ({ ...item }));

  // Browser changes take precedence over Data.js, row by row.
  function loadItems() {
    try {
      const saved = load(CATALOGUE_KEY);
      if (saved) return mergeCatalogue(seed, saved);
      const old = load(OLD_ITEMS_KEY);
      if (Array.isArray(old)) {
        const migrated = attachIds(old, seed);
        if (save(CATALOGUE_KEY, diffCatalogue(seed, migrated))) {
          localStorage.removeItem(OLD_ITEMS_KEY);
        }
        return migrated;
      }
    } catch {
      showMessage("Saved items could not be read, so the list from Data.js is shown.", true);
    }
    return defaultItems();
  }

  // Keeps every row that differs from Data.js as loaded or as last updated, so
  // nothing is lost if the page reloads with either version of the file.
  function saveItems() {
    const diffs = [diffCatalogue(loadedSeed, items), diffCatalogue(seed, items)];
    const changedIds = new Set(diffs.flatMap((diff) => diff.changed.map((item) => item.id)));
    return save(CATALOGUE_KEY, {
      changed: items.filter((item) => changedIds.has(item.id)),
      deleted: [...new Set(diffs.flatMap((diff) => diff.deleted))],
    });
  }

  function loadExcluded() {
    const saved = load(EXCLUDED_KEY);
    return new Set(Array.isArray(saved) ? saved : []);
  }

  let items = loadItems();
  let excluded = loadExcluded();
  let shop = { ...DEFAULT_SHOP, ...load(SHOP_KEY) };
  let estimate = null; // { target, lines }
  // Forget saved changes that Data.js already contains.
  if (load(CATALOGUE_KEY)) saveItems();

  // ---------- Navigation ----------
  const viewButtons = document.querySelectorAll("[data-view]");
  viewButtons.forEach((button) =>
    button.addEventListener("click", () => {
      showMessage("");
      viewButtons.forEach((b) => {
        b.setAttribute("aria-pressed", String(b === button));
        $("view-" + b.dataset.view).hidden = b !== button;
      });
    })
  );

  // ---------- Estimate ----------
  function renderHeader() {
    const customer = $("customer").value.trim();
    $("out-shop").textContent = shop.name;
    $("out-proprietor").textContent = shop.proprietor;
    $("out-address").textContent = shop.address;
    $("out-gstin").textContent = shop.gstin ? "GSTIN: " + shop.gstin : "";
    $("out-customer").textContent = customer ? " for: " + customer : "";
  }

  function renderTotal() {
    const total = sumAmounts(estimate.lines);
    const over = Math.round((total - estimate.target) * 100) / 100;
    $("total").textContent = money.format(total);
    $("total-words").textContent = amountInWords(total);
    $("overshoot").textContent =
      over > 0
        ? `₹${money.format(over)} over your amount of ₹${money.format(estimate.target)}.`
        : over < 0
          ? `₹${money.format(-over)} short of your amount of ₹${money.format(estimate.target)}.`
          : `Matches your amount of ₹${money.format(estimate.target)} exactly.`;
    suggestions = suggestReductions(estimate.lines, estimate.target);
    suggestionIndex = 0;
    renderSuggestion();
  }

  // ---------- Suggestions for taking off the extra amount ----------
  let suggestions = [];
  let suggestionIndex = 0;

  function describeSuggestion({ line, packs, quantity, amount, cut }) {
    const { name, factorof, baseunit } = line.item;
    const size = (count) => `${money.format(count * factorof)} ${baseunit}`.trim();
    const rupees = (value) => "₹" + money.format(value);
    if (!packs) return `Lower ${name} from ${rupees(line.amount)} to ${rupees(amount)}.`;
    if (!quantity) return `Remove ${name} completely (${rupees(cut)}).`;
    return `Reduce ${name} from ${size(line.quantity)} to ${size(quantity)} (${rupees(cut)} less).`;
  }

  function renderSuggestion() {
    $("suggestion").hidden = !suggestions.length;
    $("suggestion-next").hidden = suggestions.length < 2;
    if (suggestions.length) {
      $("suggestion-text").textContent = "Suggestion: " + describeSuggestion(suggestions[suggestionIndex]);
    }
  }

  const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  $("suggestion-next").addEventListener("click", () => {
    suggestionIndex = (suggestionIndex + 1) % suggestions.length;
    renderSuggestion();
    if (!reducedMotion()) $("suggestion-text").animate([{ opacity: 0 }, { opacity: 1 }], 600);
  });

  $("suggestion-accept").addEventListener("click", () => {
    const { line, quantity, amount } = suggestions[suggestionIndex];
    const index = estimate.lines.indexOf(line);
    if (quantity) Object.assign(line, { quantity, amount });
    else estimate.lines.splice(index, 1);
    haptic(10);
    renderLines();
    renderTotal();
    // Show the row that changed. A removed item has no row left to show.
    const row = quantity && $("lines").rows[index];
    if (!row) return;
    row.scrollIntoView({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" });
    if (!reducedMotion()) {
      const highlight = { backgroundColor: "rgba(0, 0, 0, .16)" };
      row.animate([highlight, { ...highlight, offset: 0.6 }, { backgroundColor: "transparent" }], 2500);
    }
  });

  function renderLines() {
    $("lines").replaceChildren(
      ...estimate.lines.map((line) => {
        const row = document.createElement("tr");
        row.insertCell().textContent = line.item.name;
        const quantity = row.insertCell();
        quantity.className = "num";
        quantity.textContent =
          `${money.format(line.quantity * line.item.factorof)} ${line.item.baseunit}`.trim();

        const input = document.createElement("input");
        input.type = "number";
        input.min = "0";
        input.step = "any";
        input.className = "no-print";
        input.value = line.amount;
        input.setAttribute("aria-label", "Price for " + line.item.name);
        const printed = document.createElement("span");
        printed.className = "print-only";
        printed.textContent = money.format(line.amount);
        input.addEventListener("input", clearRowError);
        input.addEventListener("change", () => {
          clearRowError();
          const problem = changeAmount(line, input.value);
          input.value = line.amount;
          printed.textContent = money.format(line.amount);
          if (problem) showRowError(row, input, problem);
        });
        const price = row.insertCell();
        price.className = "num";
        price.append(input, printed);
        return row;
      })
    );
  }

  function clearRowError() {
    $("lines").querySelector(".error-row")?.remove();
    $("lines").querySelector(".invalid")?.classList.remove("invalid");
  }

  // Same dismissible message as at the top, placed under the row being edited.
  function showRowError(row, input, text) {
    const box = document.createElement("div");
    box.className = "message error";
    box.setAttribute("role", "alert");
    const label = document.createElement("span");
    label.textContent = text;
    box.append(label, $("message").querySelector(".message-close").cloneNode(true));
    const errorRow = document.createElement("tr");
    errorRow.className = "error-row no-print";
    const cell = errorRow.insertCell();
    cell.colSpan = 3;
    cell.append(box);
    row.after(errorRow);
    input.classList.add("invalid");
    setupDismiss(box, clearRowError);
    errorRow.scrollIntoView({ block: "nearest" });
  }

  // Applies the new price, or returns the reason it was refused.
  function changeAmount(line, value) {
    const amount = value === "" ? NaN : Math.round(Number(value) * 100) / 100;
    if (!Number.isFinite(amount) || amount < 0) {
      return "Enter a valid price. The change was not applied.";
    }
    const total = sumAmounts(estimate.lines) - line.amount + amount;
    if (amount < line.amount && total < estimate.target) {
      const spare = Math.max(0, sumAmounts(estimate.lines) - estimate.target);
      const lowest = Math.max(0, line.amount - spare);
      return (
        `That would take the total below ₹${money.format(estimate.target)}. The change was not applied. ` +
        `Lowest price here: ₹${money.format(lowest)}.`
      );
    }
    line.amount = amount;
    renderTotal();
    return "";
  }

  // ---------- Items to include when generating ----------
  function renderChoiceCount() {
    const included = items.filter((item) => !excluded.has(item.id)).length;
    $("choose-count").textContent = `(${included} of ${items.length} included)`;
  }

  function filterChoices() {
    const query = $("choose-search").value.trim().toLowerCase();
    [...$("choices").children].forEach((label, i) => {
      label.hidden = !items[i].name.toLowerCase().includes(query);
    });
  }

  function renderChoices() {
    $("choices").replaceChildren(
      ...items.map((item) => {
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = !excluded.has(item.id);
        box.addEventListener("change", () => {
          if (box.checked) excluded.delete(item.id);
          else excluded.add(item.id);
          save(EXCLUDED_KEY, [...excluded]);
          renderChoiceCount();
        });
        const price = document.createElement("small");
        price.textContent = "₹" + money.format(item.price);
        const name = document.createElement("span");
        name.textContent = item.name;
        const label = document.createElement("label");
        label.append(box, name, price);
        return label;
      })
    );
    renderChoiceCount();
    filterChoices();
  }

  function setExcluded(ids) {
    excluded = new Set(ids);
    save(EXCLUDED_KEY, [...excluded]);
    renderChoices();
  }

  $("choose-search").addEventListener("input", filterChoices);
  $("include-all").addEventListener("click", () => setExcluded([]));
  $("exclude-all").addEventListener("click", () => setExcluded(items.map((item) => item.id)));

  $("target").addEventListener("input", () => {
    const value = Number($("target").value);
    $("target-hint").textContent = value > 0 ? `₹${money.format(value)} (${amountInWords(value)})` : "\u00a0";
  });
  $("customer").addEventListener("input", renderHeader);

  $("generate-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const target = Math.round(Number($("target").value) * 100) / 100;
    if (!Number.isFinite(target) || target <= 0) {
      showMessage("Enter an amount more than 0.", true);
      return;
    }
    const result = generateEstimate(items.filter((item) => !excluded.has(item.id)), target);
    if (!result.lines.length) {
      $("quotation").hidden = true;
      showMessage(
        items.length
          ? "No items to use. Tick some under Choose items, and check that their max packs is not 0."
          : "No items are available. Add some in the Items tab.",
        true
      );
      return;
    }
    estimate = { target, lines: result.lines };
    const short = result.total < target;
    const noShop = shop.name ? "" : "Add your shop name under Shop details so it appears on the quotation.";
    showMessage(
      short
        ? `Only ₹${money.format(result.total)} could be reached because every included item hit its max packs. Raise a limit or include more items.`
        : noShop,
      short
    );
    renderHeader();
    renderLines();
    renderTotal();
    $("quotation").hidden = false;
  });

  // ---------- Swipe controls ----------
  // Vibration works on Android. iPhones do not offer it to web pages.
  function haptic(ms) {
    if (navigator.vibrate && navigator.userActivation?.hasBeenActive !== false) navigator.vibrate(ms);
  }

  function setupSwipe(button, action) {
    const thumb = button.querySelector(".swipe-thumb");
    let startX = null; // null when not dragging
    let reach = 0; // how far the thumb can travel
    let offset = 0;
    let armed = false; // far enough to run on release
    let busy = false;

    const measure = () => {
      reach = button.clientWidth - thumb.offsetWidth - 2 * thumb.offsetLeft;
    };
    const moveTo = (x) => {
      offset = Math.min(Math.max(x, 0), reach);
      button.style.setProperty("--x", offset + "px");
      button.style.setProperty("--p", reach ? offset / reach : 0);
    };
    const release = () => {
      startX = null;
      armed = false;
      button.classList.remove("dragging");
      moveTo(0);
    };
    const finish = () => {
      busy = true;
      button.classList.remove("dragging");
      startX = null;
      moveTo(reach);
      haptic(25);
      // Let the thumb land before the action, which may open the print window.
      setTimeout(() => {
        try {
          action();
        } finally {
          setTimeout(() => {
            release();
            busy = false;
          }, 300);
        }
      }, 600); // matches the .swipe transition in styles.css
    };

    button.addEventListener("pointerdown", (event) => {
      if (busy || !event.isPrimary || event.button !== 0) return;
      measure();
      startX = event.clientX;
      button.setPointerCapture(event.pointerId);
      button.classList.remove("nudge");
      button.classList.add("dragging");
    });
    button.addEventListener("pointermove", (event) => {
      if (startX === null) return;
      moveTo(event.clientX - startX);
      const nowArmed = offset >= reach * 0.9;
      if (nowArmed && !armed) haptic(10);
      armed = nowArmed;
    });
    button.addEventListener("pointerup", () => {
      if (startX === null) return;
      if (armed) {
        finish();
        return;
      }
      if (offset < 5) button.classList.add("nudge"); // a tap: hint that it slides
      release();
    });
    button.addEventListener("pointercancel", () => {
      if (startX !== null) release();
    });
    button.addEventListener("animationend", () => button.classList.remove("nudge"));
    // Keyboard and screen readers: Enter or Space runs it without a swipe.
    button.addEventListener("click", (event) => {
      if (event.detail !== 0 || busy) return;
      measure();
      finish();
    });
  }

  const submitEstimate = () => $("generate-form").requestSubmit();
  setupSwipe($("generate"), submitEstimate);
  setupSwipe($("print"), () => window.print());
  $("generate-form").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target.matches("input")) {
      event.preventDefault();
      submitEstimate();
    }
  });

  // ---------- Items ----------
  function setItems(next, message) {
    items = next;
    if (saveItems()) showMessage(message);
    renderItems();
  }

  function renderSummary() {
    const counts = new Map();
    items.forEach(({ name }) => {
      const key = name.toLowerCase();
      counts.set(key, { name, count: (counts.get(key)?.count || 0) + 1 });
    });
    const repeated = [...counts.values()].filter((e) => e.count > 1).map((e) => e.name);
    $("item-count").textContent = items.length + (items.length === 1 ? " item" : " items");
    $("duplicates").hidden = !repeated.length;
    $("duplicates").textContent =
      `Listed more than once: ${repeated.join(", ")}. Each entry can appear as its own line in an estimate.`;
  }

  function filterItems() {
    const query = $("search").value.trim().toLowerCase();
    const matches = items.map((item) => item.name.toLowerCase().includes(query));
    [...$("items").rows].forEach((row, i) => (row.hidden = !matches[i]));
    [...$("item-list").children].forEach((entry, i) => (entry.hidden = !matches[i]));
  }

  function useOriginal(id) {
    const original = seedById.get(id);
    setItems(
      items.map((item) => (item.id === id ? { ...original } : item)),
      `${original.name} now uses the values from Data.js.`
    );
  }

  // Returns false if the user changes their mind.
  function deleteItem(id) {
    const { name } = items.find((item) => item.id === id);
    if (!confirm(`Delete ${name}?`)) return false;
    setItems(items.filter((item) => item.id !== id), `Deleted ${name}.`);
    return true;
  }

  const isEdited = (item) => seedById.has(item.id) && !sameItem(seedById.get(item.id), item);

  // ---------- Items on phones and tablets: a list that opens a popup ----------
  let editingId = null; // null while adding a new item

  function renderItemList() {
    $("item-list").replaceChildren(
      ...items.map((item) => {
        const name = document.createElement("strong");
        name.textContent = item.name;
        const details = document.createElement("small");
        details.textContent = [
          `${money.format(item.factorof)} ${item.baseunit}`.trim() + " per pack",
          item.max !== undefined && `max ${item.max}`,
          isEdited(item) && "edited",
        ].filter(Boolean).join(" · ");
        const price = document.createElement("span");
        price.className = "price";
        price.textContent = "₹" + money.format(item.price);
        const button = document.createElement("button");
        button.type = "button";
        button.append(name, price, details);
        button.addEventListener("click", () => openEditor(item.id));
        const entry = document.createElement("li");
        entry.append(button);
        return entry;
      })
    );
  }

  const resetEditError = setupDismiss($("edit-error"), () => showEditError(""));

  function showEditError(text) {
    resetEditError();
    $("edit-error-text").textContent = text;
    $("edit-error").hidden = !text;
  }

  // What the popup grows from: the Add item button for a new item, otherwise
  // the item's box in the list, or null if it was deleted or filtered out.
  function boxOf(id) {
    if (id === null) return $("add-item");
    const index = items.findIndex((item) => item.id === id);
    const box = $("item-list").children[index]?.firstElementChild;
    return box?.offsetWidth ? box : null;
  }

  // Animates the popup between the item's box and its full size. The popup is
  // moved and clipped, not scaled, so its text never looks stretched.
  // Returns a function that clears the animation.
  async function morph(box, opening) {
    const sheet = $("edit-dialog");
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return () => {};
    sheet.scrollTop = 0;
    const timing = { duration: 1000, easing: "cubic-bezier(.5, 0, .2, 1)", fill: "both" };
    const running = [];
    // Frames are written for opening; closing plays them backwards.
    const backwards = (frames) =>
      frames.reverse().map((f) => (f.offset === undefined ? f : { ...f, offset: 1 - f.offset }));
    const run = (element, frames) =>
      running.push(element.animate(opening ? frames : backwards(frames), timing));

    const at = (opacity, offset) => ({ opacity, offset });
    // Hidden while the popup expands; revealFields then brings the fields in.
    run($("edit-form"), opening ? [at(0, 0), at(0, 1)] : [at(0, 0), at(0, 0.7), at(1, 1)]);
    const ghost = document.createElement("div"); // the box's own text, visible until the popup is full size
    if (box) {
      const from = box.getBoundingClientRect();
      const full = sheet.getBoundingClientRect();
      const right = Math.max(0, full.width - from.width);
      const bottom = Math.max(0, full.height - from.height);
      run(sheet, [
        {
          transform: `translate(${from.left - full.left}px, ${from.top - full.top}px)`,
          clipPath: `inset(0px ${right}px ${bottom}px 0px round ${getComputedStyle(box).borderTopLeftRadius})`,
        },
        // Negative insets leave room for the popup's shadow.
        { transform: "translate(0px, 0px)", clipPath: "inset(-90px -90px -90px -90px round 26px)" },
      ]);
      ghost.className = "box-ghost";
      ghost.setAttribute("aria-hidden", "true");
      ghost.style.width = from.width + "px";
      if (box === $("add-item")) {
        ghost.classList.add("from-button");
        ghost.style.height = from.height + "px";
      }
      ghost.append(...[...box.childNodes].map((child) => child.cloneNode(true)));
      sheet.append(ghost);
      run(ghost, [at(1, 0), at(1, 0.7), at(0, 1)]);
    } else {
      run(sheet, [{ opacity: 0, transform: "scale(.9)" }, { opacity: 1, transform: "none" }]);
    }
    // The time limit keeps a busy or hidden tab from leaving the popup stuck.
    await Promise.race([
      Promise.allSettled(running.map((animation) => animation.finished)),
      new Promise((resolve) => setTimeout(resolve, timing.duration + 250)),
    ]);
    return () => {
      running.forEach((animation) => animation.cancel());
      ghost.remove();
    };
  }

  // Fades in the heading, each field and each button, one after another.
  function revealFields() {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    [...$("edit-form").querySelectorAll("header, .fields label, footer button")]
      .filter((part) => !part.hidden)
      .forEach((part, i) =>
        part.animate(
          [{ opacity: 0, transform: "translateY(12px)" }, { opacity: 1, transform: "none" }],
          { duration: 500, delay: i * 150, easing: "ease-out", fill: "backwards" }
        )
      );
  }

  let opened = Promise.resolve(); // settles once the opening animation is done
  let closing = false;

  // Opens the popup for an item, or for a new one when id is null.
  function openEditor(id) {
    if (closing || $("edit-dialog").open) return;
    editingId = id;
    const adding = id === null;
    const item = adding ? { factorof: 1 } : items.find((other) => other.id === id);
    $("edit-title").textContent = adding ? "Add an item" : "Edit item";
    $("edit-save").textContent = adding ? "Add item" : "Save";
    $("edit-delete").hidden = adding;
    COLUMNS.forEach(({ key }) => {
      $("edit-form").elements.namedItem(key).value = item[key] ?? "";
    });
    $("edit-original").hidden = !isEdited(item);
    showEditError("");
    const box = boxOf(id);
    $("edit-dialog").showModal();
    if (box) box.style.visibility = "hidden"; // it has become the popup
    opened = morph(box, true).then((clear) => {
      clear();
      if (!closing) revealFields();
    });
  }

  // Shrinks the popup back into the item's box and returns focus to it.
  async function closeEditor() {
    if (closing) return;
    closing = true;
    await opened;
    const sheet = $("edit-dialog");
    const box = boxOf(editingId);
    box?.scrollIntoView({ block: "nearest" });
    if (box) box.style.visibility = "hidden";
    sheet.classList.add("closing");
    const clear = await morph(box, false);
    sheet.close();
    sheet.classList.remove("closing");
    clear();
    if (box) box.style.visibility = "";
    box?.focus({ preventScroll: true });
    closing = false;
  }

  // Escape key, or the back button on Android.
  $("edit-dialog").addEventListener("cancel", (event) => {
    event.preventDefault();
    closeEditor();
  });

  $("edit-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (closing) return;
    try {
      const values = Object.fromEntries(new FormData(event.currentTarget));
      const saved = { ...normalizeItem(values), id: editingId ?? newId() };
      if (editingId === null) {
        $("search").value = "";
        setItems([saved, ...items], `Added ${saved.name}.`);
      } else {
        setItems(items.map((item) => (item.id === editingId ? saved : item)), `Saved ${saved.name}.`);
      }
      haptic(10);
      closeEditor();
    } catch (error) {
      showEditError(error.message);
    }
  });
  $("edit-close").addEventListener("click", closeEditor);
  $("edit-original").addEventListener("click", () => {
    useOriginal(editingId);
    closeEditor();
  });
  $("edit-delete").addEventListener("click", () => {
    if (deleteItem(editingId)) closeEditor();
  });

  function renderItems() {
    $("items").replaceChildren(
      ...items.map((item, index) => {
        const row = document.createElement("tr");
        const revert = document.createElement("button");
        const refreshRevert = () => {
          revert.hidden = !isEdited(items[index]);
        };
        COLUMNS.forEach((column) => {
          const input = document.createElement("input");
          input.type = column.number ? "number" : "text";
          if (column.number) input.step = "any";
          if (column.list) input.setAttribute("list", column.list);
          input.placeholder = column.placeholder || "";
          input.value = item[column.key] ?? "";
          input.setAttribute("aria-label", `${column.label} for ${item.name}`);
          input.addEventListener("change", () => {
            try {
              // Update in place, without re-rendering, so Tab keeps its position.
              items[index] = normalizeItem({ ...items[index], [column.key]: input.value });
              if (saveItems()) showMessage(`Saved ${items[index].name}.`);
              refreshRevert();
              renderSummary();
              renderItemList();
              filterItems();
              renderChoices();
            } catch (error) {
              showMessage(error.message + " The change was not saved.", true);
            }
            input.value = items[index][column.key] ?? "";
          });
          row.insertCell().append(input);
        });
        revert.type = "button";
        revert.textContent = "Use original";
        revert.title = "Drop your changes and use this row from Data.js";
        revert.setAttribute("aria-label", "Use original values for " + item.name);
        revert.addEventListener("click", () => useOriginal(item.id));
        refreshRevert();
        const remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "Delete";
        remove.setAttribute("aria-label", "Delete " + item.name);
        remove.addEventListener("click", () => deleteItem(item.id));
        const actions = row.insertCell();
        actions.className = "actions";
        actions.append(revert, remove);
        return row;
      })
    );
    renderSummary();
    renderItemList();
    filterItems();
    renderChoices();
  }

  $("search").addEventListener("input", filterItems);

  $("add-item").addEventListener("click", () => openEditor(null));

  $("export").addEventListener("click", () => {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify({ shop, items, excluded: [...excluded] }, null, 2)], { type: "application/json" })
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "estimate-data.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  $("import").addEventListener("click", () => $("import-file").click());
  $("import-file").addEventListener("change", async (event) => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      // Accepts an exported backup or a plain list of items.
      const list = Array.isArray(parsed) ? parsed : parsed?.items;
      if (!Array.isArray(list)) throw new Error("No item list was found in the file.");
      const next = attachIds(list, seed);
      const nextShop = Array.isArray(parsed) ? null : parsed.shop;
      const scope = nextShop ? "items and shop details" : "items";
      if (!confirm(`Replace your current ${scope} with this file (${next.length} items)?`)) return;
      setItems(next, `Imported ${next.length} items.`);
      if (nextShop) setShop(nextShop);
      if (Array.isArray(parsed.excluded)) setExcluded(parsed.excluded);
    } catch (error) {
      showMessage("Import failed, nothing was changed. " + error.message, true);
    }
  });

  $("reset").addEventListener("click", () => {
    if (!confirm("Discard every added, edited and deleted item and go back to the list in Data.js?")) return;
    setItems(defaultItems(), "Items reset to the list in Data.js.");
  });

  // ---------- Update Data: write the items back to Data.js ----------
  // Browsers only allow this after the user picks the file, and only some
  // support it, so the button appears just for a page opened on this computer.
  const isLocal =
    location.protocol === "file:" || ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  $("update-data").hidden = !(isLocal && window.showOpenFilePicker);

  // The picked file is remembered in IndexedDB (localStorage cannot hold it).
  function fileStore(mode, action) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open("estimateGenerator", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("files");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction("files", mode);
        const request = action(tx.objectStore("files"));
        tx.oncomplete = () => { db.close(); resolve(request.result); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      };
    });
  }
  const rememberFile = (handle) => fileStore("readwrite", (s) => s.put(handle, "data")).catch(() => {});
  const forgetFile = () => fileStore("readwrite", (s) => s.delete("data")).catch(() => {});
  const rememberedFile = () => fileStore("readonly", (s) => s.get("data")).catch(() => null);

  async function pickDataFile() {
    const [handle] = await window.showOpenFilePicker({
      types: [{ description: "Data.js", accept: { "text/javascript": [".js"] } }],
    });
    if (handle.name.toLowerCase() !== "data.js") {
      throw new Error(`You picked ${handle.name}. Pick the Data.js file next to index.html.`);
    }
    return handle;
  }

  async function updateData() {
    const handle = (await rememberedFile()) || (await pickDataFile());
    if ((await handle.requestPermission({ mode: "readwrite" })) !== "granted") {
      throw new Error("The browser was not allowed to edit Data.js.");
    }
    // Start from the file as it is now, so edits made in it by hand are kept.
    const text = await (await handle.getFile()).text();
    const result = updateDataFile(text, diffCatalogue(seed, items));
    await rememberFile(handle);

    const names = (list) => list.map((item) => item.name).join(", ");
    const summary = [
      result.updated.length && `Update ${result.updated.length}: ${names(result.updated)}`,
      result.added.length && `Add ${result.added.length}: ${names(result.added)}`,
      result.removed.length && `Remove ${result.removed.length}: ${names(result.removed)}`,
    ].filter(Boolean);
    if (summary.length) {
      if (!confirm("Save these changes to Data.js?\n\n" + summary.join("\n"))) return;
      const writer = await handle.createWritable();
      await writer.write(result.text);
      await writer.close();
    }
    seed = result.items;
    seedById = new Map(seed.map((item) => [item.id, item]));
    setItems(
      defaultItems(),
      summary.length
        ? `Data.js updated: ${result.updated.length} changed, ${result.added.length} added, ${result.removed.length} removed.`
        : "Data.js already has all your items."
    );
  }

  $("update-data").addEventListener("click", async () => {
    $("update-data").disabled = true;
    try {
      await updateData();
    } catch (error) {
      if (error.name === "AbortError") return; // file picker was closed
      if (error.name === "NotFoundError") {
        await forgetFile();
        showMessage("Data.js was moved or deleted. Click Update Data again to pick it.", true);
      } else {
        showMessage("Data.js was not updated. " + error.message, true);
      }
    } finally {
      $("update-data").disabled = false;
    }
  });

  // ---------- Shop details ----------
  function fillShopForm() {
    Object.keys(DEFAULT_SHOP).forEach((key) => {
      $("shop-form").elements.namedItem(key).value = shop[key];
    });
  }

  function setShop(raw) {
    Object.keys(DEFAULT_SHOP).forEach((key) => {
      // Older backups may lack newer fields; keep the current value for those.
      shop[key] = String(raw[key] ?? shop[key]).trim();
    });
    fillShopForm();
    renderHeader();
    return save(SHOP_KEY, shop);
  }

  $("shop-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (setShop(Object.fromEntries(new FormData(event.currentTarget)))) {
      showMessage("Shop details saved.");
    }
  });

  renderItems();
  fillShopForm();
})();
