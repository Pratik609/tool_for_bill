chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "AUTOFILL") {
    (async () => {
      const result = await runAutofill(request.data, Boolean(request.newBill));
      sendResponse({
        status: result.error ? "error" : "done",
        error: result.error || "",
        rows: result.rows,
        billNumber: result.billNumber
      });
    })();
    return true;
  }
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function triggerAllEvents(el) {
  if (!el) return;
  el.dispatchEvent(new Event("focus", { bubbles: true }));
  el.dispatchEvent(new Event("keydown", { bubbles: true, key: " " }));
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("keyup", { bubbles: true, key: " " }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  el.dispatchEvent(new Event("blur", { bubbles: true }));
  el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
}

function setNativeInputValue(element, value) {
  if (!element || element.disabled || element.readOnly || value === undefined || value === null) return;

  element.focus();

  const proto = Object.getPrototypeOf(element);
  const descriptor =
    Object.getOwnPropertyDescriptor(proto, "value") ||
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value") ||
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value");

  if (descriptor && descriptor.set) {
    descriptor.set.call(element, value);
  } else {
    element.value = value;
  }

  triggerAllEvents(element);
}

function cleanNumericValue(val) {
  if (!val) return "";
  let cleaned = String(val)
    .replace(/Rs\.?/gi, "")
    .replace(/["'₹\s,]/g, "")
    .replace(/\/-$/, "");
  const match = cleaned.match(/\d+(\.\d+)?/);
  return match ? match[0] : "";
}

function fillDateField(dateInput, dateStr) {
  if (!dateInput || !dateStr) return;

  let clean = String(dateStr).trim().replace(/["']/g, "");
  let yyyy_mm_dd = "";

  let parts = clean.split(/[./-]/);

  if (parts.length === 3 && parts.every((p) => /^\d+$/.test(p.trim()))) {
    let p1 = parseInt(parts[0], 10);
    let p2 = parseInt(parts[1], 10);
    let p3 = parts[2].trim();

    if (p3.length === 2) p3 = `20${p3}`;

    let year = p3;
    let month = "";
    let day = "";

    if (parts[0].trim().length === 4) {
      year = parts[0].trim();
      month = String(p2).padStart(2, "0");
      day = String(parseInt(parts[2], 10)).padStart(2, "0");
    } else if (p1 > 12) {
      day = String(p1).padStart(2, "0");
      month = String(p2).padStart(2, "0");
    } else if (p2 > 12) {
      month = String(p1).padStart(2, "0");
      day = String(p2).padStart(2, "0");
    } else {
      day = String(p1).padStart(2, "0");
      month = String(p2).padStart(2, "0");
    }

    yyyy_mm_dd = `${year}-${month}-${day}`;
  } else {
    const parsed = new Date(clean);
    if (!isNaN(parsed.getTime())) {
      const y = parsed.getFullYear();
      const m = String(parsed.getMonth() + 1).padStart(2, "0");
      const d = String(parsed.getDate()).padStart(2, "0");
      yyyy_mm_dd = `${y}-${m}-${d}`;
    } else {
      yyyy_mm_dd = clean;
    }
  }

  setNativeInputValue(dateInput, yyyy_mm_dd);
  if (dateInput._flatpickr) {
    dateInput._flatpickr.setDate(yyyy_mm_dd, true);
  }
}

function selectDropdownByText(selectEl, textToMatch) {
  if (!selectEl || !textToMatch) return false;
  const cleanTarget = textToMatch.trim().toLowerCase();

  for (let i = 0; i < selectEl.options.length; i++) {
    const optText = selectEl.options[i].text.trim().toLowerCase();
    const optVal = selectEl.options[i].value.trim().toLowerCase();

    if (!optVal || !optText || optText.startsWith("--") || optText === "select" || optText === "select vendor") {
      continue;
    }

    const baseOptText = optText.split("(")[0].trim();
    if (
      optText.includes(cleanTarget) ||
      (baseOptText.length > 2 && cleanTarget.includes(baseOptText)) ||
      optVal.includes(cleanTarget)
    ) {
      selectEl.selectedIndex = i;
      selectEl.value = selectEl.options[i].value;
      triggerAllEvents(selectEl);
      return true;
    }
  }
  return false;
}

function getActiveBillCards() {
  return Array.from(document.querySelectorAll("#bill-forms .bill-card")).filter((card) => {
    const delInput = card.querySelector('input[type="hidden"][name$="-DELETE"]:not([name*="billitems_set"])');
    return !delInput || delInput.value !== "on";
  });
}

function findAndClickButtonByText(scope, keyword) {
  const target = keyword.toLowerCase();
  const candidates = Array.from(scope.querySelectorAll("a, button, input[type='button'], .dynamic-form-add"));

  const btn = candidates.find((el) => {
    const label = (el.textContent || el.value || "").replace(/\s+/g, " ").trim().toLowerCase();
    return label.includes(target);
  });

  if (!btn) return false;

  btn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
  return true;
}

function clickAddNewBillButton() {
  return findAndClickButtonByText(document, "add new bill");
}

function clickAddItemButton(scope = document) {
  return findAndClickButtonByText(scope, "add more item");
}

function getActiveItemRows(scope = document) {
  return Array.from(scope.querySelectorAll(".item-table tbody tr.item-row")).filter((row) => {
    const delHidden = row.querySelector('input[type="hidden"][name$="-DELETE"]');
    return !delHidden || delHidden.value !== "on";
  });
}

function isRowEmpty(row) {
  const descInput = row.querySelector('input[name$="-item_name"]') || row.querySelectorAll("td")[0]?.querySelector("input, textarea");
  const rateInput = row.querySelector('input[name$="-item_unit_price"]') || row.querySelectorAll("td")[2]?.querySelector("input, textarea");
  const desc = descInput?.value?.trim() || "";
  const rate = rateInput?.value?.trim() || "";
  return !desc && !rate;
}

function isBillCardEmpty(billCard) {
  if (!billCard) return true;
  const billNo = billCard.querySelector('input[name$="-bill_no"]')?.value?.trim() || "";
  const billDate = billCard.querySelector('input[name$="-bill_date"]')?.value?.trim() || "";
  const rows = getActiveItemRows(billCard);
  return !billNo && !billDate && rows.every(isRowEmpty);
}

function fillSingleRow(row, itemData) {
  const cells = row.querySelectorAll("td");

  const descInput =
    row.querySelector('input[name$="-item_name"]') ||
    cells[0]?.querySelector("input, textarea");
  if (descInput && itemData.description) {
    setNativeInputValue(descInput, itemData.description);
  }

  const modelInput =
    row.querySelector('input[name$="-item_model"]') ||
    cells[1]?.querySelector("input, textarea");
  if (modelInput && itemData.model) {
    setNativeInputValue(modelInput, itemData.model);
  }

  const rateInput =
    row.querySelector('input[name$="-item_unit_price"]') ||
    cells[2]?.querySelector("input, textarea");
  if (rateInput && itemData.rate) {
    setNativeInputValue(rateInput, cleanNumericValue(itemData.rate));
  }

  const qtyInput =
    row.querySelector('input[name$="-item_quantity"]') ||
    cells[3]?.querySelector("input, textarea");
  if (qtyInput) {
    const qtyVal = cleanNumericValue(itemData.qty) || "1";
    setNativeInputValue(qtyInput, qtyVal);
  }
}

async function runAutofill(data, createNewBill = false) {
  let cards = getActiveBillCards();
  let targetCard = cards[cards.length - 1];

  if (createNewBill && targetCard && !isBillCardEmpty(targetCard)) {
    const prevCount = cards.length;
    const clicked = clickAddNewBillButton();

    if (!clicked) {
      return { rows: 0, billNumber: prevCount, error: "Could not find the '+Add New Bill' button." };
    }

    // Poll up to 2 seconds until the new bill card is added to the DOM
    for (let attempt = 0; attempt < 20; attempt++) {
      await sleep(100);
      cards = getActiveBillCards();
      if (cards.length > prevCount) break;
    }

    if (cards.length <= prevCount) {
      return { rows: 0, billNumber: prevCount, error: "Clicked '+Add New Bill', but no new bill section appeared." };
    }

    targetCard = cards[cards.length - 1];
  }

  if (!targetCard) return { rows: 0, billNumber: 0 };

  const billNumber = cards.length;

  // 1. Fill Header Details
  const billInput = targetCard.querySelector('input[name$="-bill_no"]');
  if (billInput && data["Bill No./Invoice No./Ticket No."]) {
    setNativeInputValue(billInput, data["Bill No./Invoice No./Ticket No."]);
  }

  const dateInput = targetCard.querySelector('input[name$="-bill_date"]');
  if (dateInput && data["Bill Date*"]) {
    fillDateField(dateInput, data["Bill Date*"]);
  }

  const vendorSelect = targetCard.querySelector('select[name$="-vendor"]');
  if (vendorSelect) {
    selectDropdownByText(vendorSelect, data["Select Vendor"] || "");
  }

  const challanInput = targetCard.querySelector('input[name$="-chalan_no"]');
  if (challanInput && data["Challan No."]) {
    setNativeInputValue(challanInput, data["Challan No."]);
  }

  // 2. Fill Item Rows
  const totalItems = parseInt(data["total_items_count"] || "0", 10);
  let injectedCount = 0;

  if (totalItems > 0) {
    for (let i = 0; i < totalItems; i++) {
      let rows = getActiveItemRows(targetCard);
      let retries = 0;

      while (rows.length <= i && retries < 15) {
        const prevRowCount = rows.length;
        if (!clickAddItemButton(targetCard)) break;

        for (let wait = 0; wait < 10; wait++) {
          await sleep(80);
          rows = getActiveItemRows(targetCard);
          if (rows.length > prevRowCount) break;
        }
        retries++;
      }

      if (!rows[i]) break;

      const itemData = {
        description: data[`items[${i}].Item Description`],
        model: data[`items[${i}].Item Model`],
        rate: data[`items[${i}].Unit Rate`],
        qty: data[`items[${i}].Quantity`]
      };

      fillSingleRow(rows[i], itemData);
      injectedCount++;
      await sleep(80);
    }
  }

  return { rows: injectedCount, billNumber };
}