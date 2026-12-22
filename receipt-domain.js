import { reconcileReceipt } from "./receipt-reconcile.js";
  const RECEIPT_SOURCES = ["scan", "email", "extension", "share", "manual"];

  function text(value) {
    return String(value || "").trim();
  }

  function normalizedName(value) {
    return text(value)
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function number(value, fallback = 0) {
    const parsed = Number(String(value ?? "").replace(/[$,]/g, ""));
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  function dateIso(value) {
    const date = new Date(value || "");
    return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
  }

  // Source layer: content-store refs for the preserved original image(s). Kept
  // separate from the parsed data so the source document survives corrections.
  function normalizeImageRefs(refs) {
    if (!Array.isArray(refs)) return [];
    return refs
      .map((ref, i) => {
        if (typeof ref === "string") return { index: i, hash: text(ref), size: 0, mimeType: "image/jpeg", cloud: null };
        if (!ref || typeof ref !== "object") return null;
        const cloud = ref.cloud && typeof ref.cloud === "object"
          ? { bucket: text(ref.cloud.bucket), path: text(ref.cloud.path) }
          : null;
        return {
          index: Number.isFinite(Number(ref.index)) ? Number(ref.index) : i,
          hash: text(ref.hash),
          size: Math.max(0, number(ref.size)),
          mimeType: text(ref.mimeType) || "image/jpeg",
          cloud: cloud && cloud.bucket && cloud.path ? cloud : null,
          // A photo carried over from a merged duplicate is stored under that
          // receipt's id (receipt-duplicates.js mergeReceipts, 2026-12-13).
          ...(text(ref.ownerId) ? { ownerId: text(ref.ownerId) } : {}),
        };
      })
      .filter((r) => r && (r.hash || r.cloud));
  }

  // Extraction layer: what engine produced the parse + its raw output, kept
  // INDEPENDENT of the interpretation so parsing can improve later (re-parse the
  // raw output / re-run on the preserved image) without rescanning.
  function normalizeExtraction(extraction) {
    if (!extraction || typeof extraction !== "object") return null;
    return {
      engine: text(extraction.engine),
      model: text(extraction.model),
      kind: text(extraction.kind) || "receipt",
      rawOutput: text(extraction.rawOutput),
      extractedAt: text(extraction.extractedAt),
      status: text(extraction.status) || "ok",
      confidence: Math.min(1, Math.max(0, number(extraction.confidence, 0))),
    };
  }

  function normalizeReceipt(receipt, createId = defaultId) {
    const receiptId = text(receipt?.id) || createId("receipt");
    const purchaseDate = dateIso(receipt?.purchaseDate || receipt?.date) || new Date().toISOString().slice(0, 10);
    const lineItems = (Array.isArray(receipt?.lineItems) ? receipt.lineItems : [])
      .map((line) => normalizeReceiptLineItem(line, receiptId, createId))
      .filter((line) => line.rawText || line.normalizedName);
return {
      id: receiptId,
      storeName: text(receipt?.storeName || receipt?.store),
      storeId: text(receipt?.storeId),
      purchaseDate,
      subtotal: number(receipt?.subtotal),
      tax: number(receipt?.tax),
      fees: number(receipt?.fees),
      discounts: number(receipt?.discounts),
      total: number(receipt?.total),
      // A return or refund receipt (owner, 2026-12-03): money coming back. Amounts
      // stay as printed magnitudes (positive); Finance treats the whole receipt as
      // a credit that fits the bank's refund and nets against its items' categories.
      // Only present when true, so other receipts' saved shape doesn't change.
      ...(receipt?.isReturn ? { isReturn: true } : {}),
      // What bookkeeping needs beyond the total (FINANCE_AUDIT D5). All optional:
      // a tip printed on the receipt (not part of `total`), the paying card's last
      // 4 digits when printed, who scanned it, and which view it belongs to
      // ("" = household; "personal" = that person's own purchase).
      tip: Math.max(0, number(receipt?.tip)),
      paymentLast4: /^\d{4}$/.test(text(receipt?.paymentLast4)) ? text(receipt.paymentLast4) : "",
      // The Finance account that paid, picked in the receipt editor (owner,
      // 2026-12-01) — in place of typing the card's last 4. Once the receipt is
      // matched to its bank charge, the charge's account is the one that counts.
      accountId: text(receipt?.accountId).slice(0, 200),
      scannedBy: text(receipt?.scannedBy),
      view: text(receipt?.view) === "personal" ? "personal" : "",
      // Last day to return it, and when its warranty ends ("YYYY-MM-DD" or "").
      returnBy: /^\d{4}-\d{2}-\d{2}$/.test(text(receipt?.returnBy)) ? text(receipt.returnBy) : "",
      warrantyUntil: /^\d{4}-\d{2}-\d{2}$/.test(text(receipt?.warrantyUntil)) ? text(receipt.warrantyUntil) : "",
      // When its items were added to Inventory (receipt-pantry.js), so it's done once.
      pantryAddedAt: text(receipt?.pantryAddedAt),
      imageUrl: text(receipt?.imageUrl),
      fileRef: text(receipt?.fileRef),
      imageRefs: normalizeImageRefs(receipt?.imageRefs),
      extraction: normalizeExtraction(receipt?.extraction),
      createdAt: text(receipt?.createdAt) || new Date().toISOString(),
      // One receipts list serves Shop and Finance (RECEIPTS.md). Where it came
      // from: "scan" (camera/photo, reviewed in Shop — the default), "email" (mail
      // sweep), "extension" (browser order page), "share" (order screenshot from
      // the iPhone share sheet), "manual". Only scan/manual
      // receipts feed grocery price history.
      source: RECEIPT_SOURCES.includes(text(receipt?.source)) ? text(receipt.source) : "scan",
      // The source's own id (Gmail message id for email receipts) — for links.
      externalId: text(receipt?.externalId),
      // The store's order number, when an emailed order confirmation printed one
      // (Send to Finance spots a second email about an order already saved).
      orderNumber: text(receipt?.orderNumber).slice(0, 60),
      // Receipts the user said are separate purchases ("Keep both" on a possible
      // duplicate — receipt-duplicates.js), so the pair isn't asked about again.
      notDuplicateOf: [...new Set((Array.isArray(receipt?.notDuplicateOf) ? receipt.notDuplicateOf : []).map(text).filter(Boolean))].slice(-20),
      // The Finance transaction this receipt was itemized against, once linked.
      financeTxnId: text(receipt?.financeTxnId),
      lineItems
    };
  }

  function normalizeReceiptLineItem(line, receiptId, createId = defaultId) {
    const quantity = Math.max(0, number(line?.quantity, 1));
    const totalPrice = number(line?.totalPrice ?? line?.price);
    // Derive unitPrice from total/qty whenever a real one wasn't provided. (number()
    // can't fall back here: an absent/empty unitPrice parses to 0, which is finite —
    // so a missing unitPrice must be detected explicitly, not via the fallback arg.)
    const providedUnitPrice = number(line?.unitPrice);
    const unitPrice = providedUnitPrice > 0
      ? providedUnitPrice
      : (quantity > 0 ? totalPrice / quantity : totalPrice);
return {
      id: text(line?.id) || createId("receipt-line"),
      receiptId,
      rawText: text(line?.rawText || line?.text || line?.name),
      normalizedName: text(line?.normalizedName || line?.itemName || line?.name),
      category: text(line?.category),
      quantity: quantity || 1,
      unit: text(line?.unit || "each").toLowerCase(),
      totalPrice,
      unitPrice,
      discountAmount: Math.max(0, number(line?.discountAmount || line?.discount)),
      // A missing score is "unknown" (0.7), not 0: number("") is 0, which flagged
      // every line the model left conf off as low-confidence.
      confidenceScore: line?.confidenceScore === undefined || line?.confidenceScore === null || line?.confidenceScore === "" ? 0.7 : Math.min(1, Math.max(0, number(line.confidenceScore, 0.7))),
      userCorrected: Boolean(line?.userCorrected),
      // Finance budget category key ("cat:<groupId>:<categoryId>") or "".
      budgetCategory: text(line?.budgetCategory),
      // A personal item on a household-paid receipt: the user id of the person who
      // pays the household back for it (finance-settle.js), or "".
      owedBy: text(line?.owedBy),
      // A bought item marked as returned by hand: the bank refund (transaction id)
      // it came back in, for a refund with no return receipt (owner, 2026-12-03;
      // receipt-returns.js). Only present when set, so older receipts don't change.
      ...(text(line?.returnedIn) ? { returnedIn: text(line.returnedIn).slice(0, 200) } : {})
    };
  }

  // Lightweight, PURE validation to steer the reviewer (never blocks saving).
  // The arithmetic is receipt-reconcile.js: it tries where the store printed its
  // savings and fees (before or after the subtotal) and keeps the placement under
  // which the printed numbers agree, so a correct Costco or Target receipt no
  // longer reads as "doesn't add up". Per-line flags are hints for the review.
  function validateReceipt(receipt, options = {}) {
    const verdict = reconcileReceipt(receipt, { tolerance: Number.isFinite(options.tolerance) ? options.tolerance : undefined });
    const lines = Array.isArray(receipt?.lineItems) ? receipt.lineItems : [];
    const flags = [];
    if (verdict.totalOk === false) {
      flags.push({ type: "totals-mismatch", delta: verdict.totalGap, message: verdict.message });
    } else if (verdict.subtotalOk === false) {
      flags.push({ type: "subtotal-mismatch", delta: verdict.lineGap, message: verdict.message });
    }
    const ocrMisses = new Set(Array.isArray(options.ocrUnmatchedLineIds) ? options.ocrUnmatchedLineIds : []);
    const seen = new Set();
    lines.forEach((line) => {
      const name = text(line?.normalizedName || line?.rawText) || "This line";
      const price = number(line?.totalPrice);
      const qty = number(line?.quantity, 1);
      const isSavings = /^(savings|discount|coupon)$/i.test(text(line?.category));
      if (price === 0 && number(line?.discountAmount) === 0) flags.push({ type: "missing-price", lineId: line?.id, message: `${name} has no price.` });
      if (price < 0 && !isSavings) flags.push({ type: "negative-line", lineId: line?.id, message: `${name} has a negative price — a discount or refund?` });
      if (qty <= 0) flags.push({ type: "bad-quantity", lineId: line?.id, message: `${name} has quantity ${line?.quantity}.` });
      if (number(line?.confidenceScore, 1) < 0.6 && !line?.userCorrected) flags.push({ type: "low-confidence", lineId: line?.id, message: `${name} was read with low confidence.` });
      if (ocrMisses.has(line?.id) && !line?.userCorrected) flags.push({ type: "price-not-printed", lineId: line?.id, message: `${name}'s price wasn't found in the receipt's printed text.` });
      // Two identical lines are usually two of the same thing bought, so this is
      // only a hint (raised only when the receipt doesn't add up or can't be checked).
      const key = `${normalizedName(line?.rawText)}|${price}`;
      if (normalizedName(line?.rawText) && price !== 0) {
        if (seen.has(key) && !(verdict.ok && verdict.checked)) flags.push({ type: "duplicate", lineId: line?.id, message: `${name} looks like a duplicate line.` });
        else seen.add(key);
      }
    });

    return {
      reconciles: verdict.totalOk !== false,
      subtotalReconciles: verdict.subtotalOk !== false,
      ok: verdict.ok,
      checked: verdict.checked,
      layout: verdict.layout,
      lineSum: verdict.lineSum,
      computedTotal: verdict.computedTotal,
      subtotalDelta: verdict.lineGap === null ? 0 : round2(-verdict.lineGap),
      totalDelta: verdict.totalGap === null ? 0 : round2(-verdict.totalGap),
      message: verdict.message,
      flags
    };
  }

  function normalizeMappings(mappings) {
    const result = {};
    Object.entries(mappings && typeof mappings === "object" ? mappings : {}).forEach(([raw, mapping]) => {
      const key = normalizedName(raw);
      const name = text(mapping?.normalizedName || mapping?.name || mapping);
      if (!key || !name) return;
      result[key] = {
        normalizedName: name,
        category: text(mapping?.category)
      };
    });
    return result;
  }

  function applyReceiptMappings(receipt, mappings) {
    const normalizedMappings = normalizeMappings(mappings);
return {
      ...receipt,
      lineItems: receipt.lineItems.map((line) => {
        const mapping = normalizedMappings[normalizedName(line.rawText)];
        if (!mapping) return line;
return {
          ...line,
          normalizedName: mapping.normalizedName,
          category: mapping.category || line.category
        };
      })
    };
  }

  function correctedMappingsFromReceipt(receipt, existing = {}) {
    const mappings = { ...normalizeMappings(existing) };
    receipt.lineItems.forEach((line) => {
      if (!line.userCorrected || !line.normalizedName) return;
      const key = normalizedName(line.rawText);
      if (!key) return;
      mappings[key] = {
        normalizedName: line.normalizedName,
        category: line.category || ""
      };
    });
    return mappings;
  }

  function feedsPriceHistory(receipt) {
    if (receipt?.isReturn) return false; // a refund isn't a price paid
    return !receipt?.source || receipt.source === "scan" || receipt.source === "manual";
  }

  function priceHistoryFromReceipt(receipt, createId = defaultId) {
    if (!feedsPriceHistory(receipt)) return [];
    return receipt.lineItems
      .filter((line) => line.normalizedName && line.totalPrice > 0)
      .map((line) => ({
        id: createId("price-history"),
        storeId: receipt.storeId,
        storeName: receipt.storeName,
        normalizedItemName: line.normalizedName,
        category: line.category,
        unitPrice: line.unitPrice,
        packagePrice: line.totalPrice,
        quantity: line.quantity,
        unit: line.unit,
        observedAt: receipt.purchaseDate,
        sourceReceiptLineItemId: line.id,
        source: "receipt",
        confidenceScore: line.userCorrected ? 1 : line.confidenceScore
      }));
  }

  function estimateFromHistory(history, itemName, storeId = "", maxAgeDays = 365) {
    const key = normalizedName(itemName);
    const cutoff = Date.now() - maxAgeDays * 86400000;
    const matches = (Array.isArray(history) ? history : [])
      .filter((entry) => normalizedName(entry.normalizedItemName) === key)
      .filter((entry) => !storeId || entry.storeId === storeId)
      .filter((entry) => new Date(entry.observedAt).getTime() >= cutoff)
      .sort((a, b) => new Date(b.observedAt) - new Date(a.observedAt));
    return matches[0] || null;
  }

  function trendForItem(history, itemName, storeId = "") {
    const key = normalizedName(itemName);
    return (Array.isArray(history) ? history : [])
      .filter((entry) => normalizedName(entry.normalizedItemName) === key)
      .filter((entry) => !storeId || entry.storeId === storeId)
      .sort((a, b) => new Date(a.observedAt) - new Date(b.observedAt));
  }

  function estimateGroceryListFromHistory(items, history, storeIds = []) {
    return (Array.isArray(items) ? items : []).map((item) => {
      const estimates = (Array.isArray(storeIds) ? storeIds : [])
        .map((storeId) => estimateFromHistory(history, item.name || item.item, storeId))
        .filter(Boolean)
        .sort((a, b) => a.packagePrice - b.packagePrice);
return {
        ...item,
        estimates,
        bestEstimate: estimates[0] || null
      };
    });
  }

  // ── Finance view of the one receipts list ────────────────────────────────
  // Finance matches receipts to bank transactions by total + date and builds a
  // category split from them. These are the only shapes Finance reads.
  const round2 = (n) => Math.round(n * 100) / 100;

  // Per-budget-category sums of the line items, plus one unlabeled remainder
  // (tax, fees, uncategorized lines) so the portions always add up to the total.
  function receiptFinancePortions(receipt) {
    const total = round2(number(receipt?.total));
    const byCat = new Map();
    let assigned = 0;
    for (const line of (receipt?.lineItems || [])) {
      const amount = number(line?.totalPrice);
      if (!line?.budgetCategory || !amount) continue;
      byCat.set(line.budgetCategory, round2((byCat.get(line.budgetCategory) || 0) + amount));
      assigned += amount;
    }
    let portions = [...byCat.entries()].map(([label, amount]) => ({ label, amount }));
    const remainder = round2(total - assigned);
    if (remainder > 0.02) portions.push({ label: "", amount: remainder });
    // Savings taken off below the subtotal (Target's RedCard 5%) can leave the
    // categories adding up to more than was charged. Scale them down so the
    // split still matches the charge; the last portion takes the rounding.
    if (remainder < -0.02 && total > 0 && assigned > 0) {
      const scale = total / assigned;
      portions = portions.map((p) => ({ label: p.label, amount: round2(p.amount * scale) }));
      const drift = round2(total - portions.reduce((sum, p) => sum + p.amount, 0));
      if (portions.length && drift) portions[portions.length - 1].amount = round2(portions[portions.length - 1].amount + drift);
    }
    return portions;
  }

  function receiptForFinance(receipt) {
    return {
      id: receipt.id,
      merchant: receipt.storeName,
      date: receipt.purchaseDate,
      total: round2(number(receipt.total)),
      isReturn: Boolean(receipt.isReturn),
      source: receipt.source || "scan",
      externalId: receipt.externalId || "",
      financeTxnId: receipt.financeTxnId || "",
      tip: number(receipt.tip),
      tax: number(receipt.tax),
      last4: receipt.paymentLast4 || "",
      accountId: receipt.accountId || "",
      orderNumber: receipt.orderNumber || "",
      notDuplicateOf: receipt.notDuplicateOf || [],
      createdAt: receipt.createdAt || "",
      view: receipt.view || "",
      returnBy: receipt.returnBy || "",
      warrantyUntil: receipt.warrantyUntil || "",
      needsReview: Boolean(receipt.extraction && receipt.extraction.status && receipt.extraction.status !== "ok"),
      // A scan whose read failed: kept as a receipt (photo, date) so the purchase is
      // listed anyway; the read is retried, or the total typed in by hand
      // (FINANCE_EVIDENCE_DESIGN.md §2.3).
      unread: receipt.extraction?.status === "unread",
      hasImage: (receipt.imageRefs || []).length > 0,
      items: (receipt.lineItems || []).map((line) => ({
        ...(line.owedBy ? { owedBy: line.owedBy } : {}),
        id: line.id || "", name: line.normalizedName || line.rawText, price: number(line.totalPrice), category: line.budgetCategory || "",
        // Savings and fees aren't items (an exchange's handed-back items are
        // negative too, so this is how the two are told apart).
        ...(/^(savings|fee)$/i.test(text(line.category)) ? { notItem: true } : {}),
        // Returns traced (receipt-returns.js applyReturnTrace; 2026-12-03).
        ...(line.returnOf ? { returnOf: line.returnOf } : {}),
        ...(line.returnedBy ? { returnedBy: line.returnedBy } : {}),
        ...(line.returnedIn ? { returnedIn: line.returnedIn } : {}),
      })),
      portions: receiptFinancePortions(receipt)
    };
  }

  // An email / extension / share-sheet receipt from the server inbox (finreceipts_ row:
  // { id, merchant, date, total, items: [{ name, price, category }], source? })
  // → a receipt in the one list. The id is derived from the inbox id, so
  // importing the same receipt again is a no-op.
  function receiptFromFinanceInbox(inbound, createId = defaultId) {
    const source = ["extension", "share", "scan"].includes(inbound?.source) ? inbound.source : "email";
    const externalId = text(inbound?.id);
    const id = `receipt-${source}-${externalId}`;
    return normalizeReceipt({
      id,
      storeName: text(inbound?.merchant) || "Receipt",
      purchaseDate: text(inbound?.date),
      total: Math.abs(number(inbound?.total)),
      isReturn: Boolean(inbound?.isReturn) || number(inbound?.total) < 0,
      source,
      externalId: source === "email" ? externalId : "",
      createdAt: text(inbound?.at),
      // Read from an emailed order when printed (all optional).
      subtotal: number(inbound?.subtotal),
      tax: number(inbound?.tax),
      paymentLast4: text(inbound?.cardLast4 || inbound?.last4),
      orderNumber: text(inbound?.orderNumber),
      view: text(inbound?.view),
      notDuplicateOf: Array.isArray(inbound?.notDuplicateOf) ? inbound.notDuplicateOf : [],
      lineItems: (Array.isArray(inbound?.items) ? inbound.items : []).map((it, i) => ({
        id: `${id}-line-${i}`,
        rawText: text(it?.name),
        normalizedName: text(it?.name),
        quantity: 1,
        totalPrice: number(it?.price),
        confidenceScore: 0.8,
        budgetCategory: text(it?.category)
      }))
    }, createId);
  }

  // A share-sheet receipt arrives again under the same id when the same order is
  // shared twice — typically the "Your Orders" list first (no item prices) and
  // the order details page after. Take the newer read when it prices more items
  // and the receipt hasn't been corrected by hand; keep the link, date added and
  // any photos from the receipt already in the list.
  function shareReceiptUpgrade(existing, incoming) {
    if (existing?.source !== "share" || incoming?.source !== "share") return null;
    const lines = (r) => (Array.isArray(r?.lineItems) ? r.lineItems : []);
    if (lines(existing).some((l) => l?.userCorrected)) return null;
    const priced = (r) => lines(r).filter((l) => number(l?.totalPrice) > 0).length;
    if (priced(incoming) <= priced(existing)) return null;
    return normalizeReceipt({
      ...incoming,
      createdAt: existing.createdAt || incoming.createdAt,
      financeTxnId: existing.financeTxnId || "",
      imageRefs: existing.imageRefs || [],
    });
  }

  function defaultId(prefix) {
    return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

export {
    normalizeReceipt,
    shareReceiptUpgrade,
    normalizeReceiptLineItem,
    validateReceipt,
    normalizeMappings,
    applyReceiptMappings,
    correctedMappingsFromReceipt,
    priceHistoryFromReceipt,
    estimateFromHistory,
    estimateGroceryListFromHistory,
    trendForItem,
    normalizedName,
    feedsPriceHistory,
    receiptFinancePortions,
    receiptForFinance,
    receiptFromFinanceInbox,
    RECEIPT_SOURCES
  };
