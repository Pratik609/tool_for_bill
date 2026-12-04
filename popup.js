const HARDCODED_GEMINI_API_KEY = ""
const ALLOWED_URL_PATTERN = "erp.iiserkol.ac.in";

document.addEventListener("DOMContentLoaded", () => {
  checkCurrentTab();
});

async function checkCurrentTab() {
  const status = document.getElementById("status");
  const fileInput = document.getElementById("imageFileInput");
  const uploadLabel = document.getElementById("uploadLabel");

  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const currentTab = tabs[0];

    if (!currentTab || !currentTab.url || !currentTab.url.includes(ALLOWED_URL_PATTERN)) {
      status.innerHTML = "<b style='color:#d93025;'>Disabled:</b> Not on the ERP portal.";
      fileInput.disabled = true;
      if (uploadLabel) {
        uploadLabel.classList.add("disabled");
      }
    }
  } catch (err) {
    console.error("Tab check error:", err);
  }
}

function getMimeType(file) {
  if (file.type) return file.type;
  const name = file.name.toLowerCase();
  if (name.endsWith(".pdf")) return "application/pdf";
  if (name.endsWith(".png")) return "image/png";
  if (name.endsWith(".webp")) return "image/webp";
  return "image/jpeg";
}

document.getElementById("imageFileInput").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;

  const status = document.getElementById("status");
  const apiKey = HARDCODED_GEMINI_API_KEY;

  if (!apiKey || apiKey === "YOUR_ACTUAL_API_KEY_HERE") {
    status.innerHTML = "<b style='color:#d93025;'>Error:</b> Please set your Gemini API key in popup.js.";
    return;
  }

  if (file.size > 15 * 1024 * 1024) {
    status.innerHTML = "<b style='color:#d93025;'>Error:</b> File is larger than 15 MB.";
    return;
  }

  const mimeType = getMimeType(file);
  const fileTypeLabel = mimeType === "application/pdf" ? "PDF" : "image";
  status.innerHTML = `<span class="spinner"></span> Extracting ${fileTypeLabel} (${file.name})...`;

  try {
    const base64Data = await fileToBase64(file);
    const extractedData = await callGeminiAPI(apiKey, base64Data, mimeType);

    status.innerHTML = `<span class="spinner"></span> Autofilling portal fields...`;

    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const currentTab = tabs[0];

    if (!currentTab || !currentTab.url || !currentTab.url.includes(ALLOWED_URL_PATTERN)) {
      status.textContent = "Error: Current tab is not the ERP portal.";
      return;
    }

    const payload = flattenToPortalMap(extractedData);
    const newBillMode = document.getElementById("newBillMode").checked;

    chrome.tabs.sendMessage(
      currentTab.id,
      { action: "AUTOFILL", data: payload, newBill: newBillMode },
      (response) => {
        if (chrome.runtime.lastError) {
          status.innerHTML = "<b style='color:#d93025;'>Error:</b> Please refresh the ERP tab (F5) and try again.";
          return;
        }

        if (response && response.status === "done") {
          if (response.rows === 0) {
            status.innerHTML = "<b style='color:#d93025;'>Warning:</b> No items were injected. Check if the bill contains items.";
            return;
          }

          const firstItem = extractedData.items?.[0]?.description || "";
          const preview = firstItem
            ? ` (e.g., "${firstItem.slice(0, 28)}${firstItem.length > 28 ? "..." : ""}")`
            : "";

          status.innerHTML = `<b style='color:#188038;'>Success!</b> Filled <b>Bill #${response.billNumber}</b> with ${response.rows} row(s)${preview}.`;
        } else {
          status.innerHTML = "<b style='color:#d93025;'>Error:</b> No response from the ERP page.";
        }
      }
    );
  } catch (err) {
    status.innerHTML = `<b style='color:#d93025;'>Failed:</b> ${err.message}`;
  } finally {
    event.target.value = "";
  }
});

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(",")[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function callGeminiAPI(apiKey, base64Data, mimeType) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${apiKey}`;

  const schema = {
    type: "OBJECT",
    properties: {
      bill_no: { type: "STRING", description: "Invoice Number from the main product invoice (not Order Number)" },
      bill_date: { type: "STRING", description: "Invoice Date strictly in YYYY-MM-DD format" },
      vendor_name: { type: "STRING", description: "Seller / Sold By company name from the main product invoice" },
      challan_no: { type: "STRING", description: "Challan or Order Number if present, else empty string" },
      items: {
        type: "ARRAY",
        items: {
          type: "OBJECT",
          properties: {
            description: { type: "STRING", description: "Clean item name/description without HSN or tax clutter" },
            item_model: { type: "STRING", description: "Model number, ISBN, or fee invoice number if present" },
            unit_rate: { type: "STRING", description: "Tax-inclusive numeric unit price only (no currency symbols)" },
            quantity: { type: "STRING", description: "Numeric quantity (default to '1' if blank)" }
          },
          required: ["description", "unit_rate", "quantity"]
        }
      }
    },
    required: ["bill_no", "bill_date", "items"]
  };

  const prompt = `Extract bill/invoice details accurately into strict JSON conforming to the schema.
Rules:
1. MULTI-PAGE E-COMMERCE / AMAZON PDFS: Read EVERY page from first to last—do NOT stop when a page says "Page 1 of 1". Amazon PDFs often contain a "Marketplace Fees" invoice on Page 1 and the actual product/book invoice on Page 2.
2. HEADER FIELDS: Always take bill_no, bill_date, vendor_name ("Sold By"), and challan_no (Order Number) from the main product/book invoice, NOT the Marketplace Fees page.
3. ITEMS & FEES: Extract EVERY purchased product/book AND any "Marketplace Fees" / "Shipping Charges" across all pages into the "items" array.
   - For books/products: put the clean title in "description" and the ISBN/model/part number in "item_model" (omit HSN and tax lines).
   - For Marketplace Fees: put "Amazon Marketplace Fees" in "description" and its Invoice Number (e.g., MKT-...) in "item_model".
4. TAX-INCLUSIVE UNIT RATE & NUMBERS: Because the target form has no tax column, set "unit_rate" to the final tax-inclusive price per unit (Total Amount ÷ Qty, e.g., 5.00 for Marketplace Fees). Verify totals against "Invoice Value" or "Amount in Words" so currency symbols (₹) are never misread as extra leading digits (e.g., ₹5.00 misread as 15.00). Return pure numbers only; if quantity is blank, default to "1".
5. DATES: Convert any date format (e.g., "11.07.2026", "28 Nov 2026") strictly to YYYY-MM-DD.`;

  const body = {
    contents: [
      {
        parts: [
          { text: prompt },
          {
            inline_data: {
              mime_type: mimeType,
              data: base64Data
            }
          }
        ]
      }
    ],
    generationConfig: {
      response_mime_type: "application/json",
      response_schema: schema,
      temperature: 0.1
    }
  };

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.error ? err.error.message : "API Request failed");
  }

  const json = await res.json();
  const textOutput = json.candidates[0].content.parts[0].text;
  return JSON.parse(textOutput);
}

function flattenToPortalMap(data) {
  const map = {
    "Bill No./Invoice No./Ticket No.": data.bill_no || "",
    "Bill Date*": data.bill_date || "",
    "Select Vendor": data.vendor_name || "",
    "Challan No.": data.challan_no || "",
    "total_items_count": String((data.items || []).length)
  };

  (data.items || []).forEach((item, idx) => {
    map[`items[${idx}].Item Description`] = item.description || "";
    map[`items[${idx}].Item Model`] = item.item_model || "";
    map[`items[${idx}].Unit Rate`] = item.unit_rate || "";
    map[`items[${idx}].Quantity`] = item.quantity || "1";
  });

  return map;
}