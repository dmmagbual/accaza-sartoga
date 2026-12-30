"use strict";

// Checks the daily backup that Firebase itself makes (Realtime Database > Backups), so the
// database does not have to be downloaded for it. Pure functions: no database or storage access.
const crypto = require("node:crypto");
const zlib = require("node:zlib");
const RecoveryValidation = require("./recovery-validation");

const BUCKET = "accaza-sartoga-default-rtdb-backups";
const VERSION = "firebase-v1";
const HOUR = 3600000;
// Firebase runs at about 10:00 Manila and the check at 12:00, so today's file is 1-3 hours old and
// yesterday's is at least 25.
const MAX_AGE_MS = 20 * HOUR;
// History that only ever grows. A file with clearly fewer records than the last good one is not trusted.
const HISTORY = ["financialMovements", "books/journal", "inventoryMovements", "archivedOrders", "shifts", "purchaseInvoices"];
const FILE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)_[a-z0-9-]+_data\.json(?:\.gz)?$/;

function takenAt(name) { const match = FILE.exec(String(name || "")); return match ? Date.parse(match[1]) : 0; }

// Storage prefixes for today and yesterday (UTC), so the listing never grows with history.
function prefixes(now) { return [now, now - 24 * HOUR].map((at) => new Date(at).toISOString().slice(0, 10)); }

function pickNewest(names, now) {
  const rows = (names || []).map((name) => ({name, takenAt: takenAt(name)})).filter((row) => row.takenAt > 0 && row.takenAt <= now);
  rows.sort((a, b) => b.takenAt - a.takenAt);
  return rows.length && now - rows[0].takenAt <= MAX_AGE_MS ? rows[0] : null;
}

// Firebase's file writes a list as {"0": .., "1": ..}; the database library hands the same data to our
// code as an array. This applies the library's own rule (every key a whole number, highest key below
// twice the count), in place, so checks and restores see exactly what the app sees.
function toLibraryShape(value) {
  if (!value || typeof value !== "object") return value;
  const keys = Object.keys(value);
  let highest = -1, list = !Array.isArray(value) && keys.length > 0;
  for (const key of keys) {
    value[key] = toLibraryShape(value[key]);
    if (list && /^(0|[1-9]\d*)$/.test(key)) highest = Math.max(highest, Number(key));
    else list = false;
  }
  if (!list || highest >= 2 * keys.length) return value;
  const out = [];
  for (const key of keys) out[Number(key)] = value[key];
  return out;
}

function parseFile(buffer) {
  const text = buffer[0] === 0x1f && buffer[1] === 0x8b ? zlib.gunzipSync(buffer) : buffer;
  const data = toLibraryShape(JSON.parse(text.toString("utf8")));
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("the file does not hold a database");
  return {data, bytes: text.length, fileBytes: buffer.length, fileSha256: crypto.createHash("sha256").update(buffer).digest("hex")};
}

// For the restore and verify tools: our own sealed envelope, or Firebase's plain (gzipped) file wrapped
// in one. Windows cannot keep ":" in a file name, so "_" is accepted in the saved copy's time.
function openBackup(buffer, name) {
  if (!(buffer[0] === 0x1f && buffer[1] === 0x8b)) {
    const own = JSON.parse(buffer.toString("utf8"));
    if (own && own.data && own.version) return own;
  }
  const file = parseFile(buffer), envelope = RecoveryValidation.createEnvelope(file.data, takenAt(String(name || "").replace(/_(\d{2})_(\d{2}Z)/, ":$1:$2")), []);
  return Object.assign(envelope, {firebaseFileSha256: file.fileSha256});
}

function counts(data) {
  return HISTORY.reduce((out, path) => {
    const node = path.split("/").reduce((at, key) => at && at[key], data);
    out[path.replace("/", "_")] = node && typeof node === "object" ? Object.keys(node).length : 0;
    return out;
  }, {});
}

function inspect(data, previousCounts) {
  const issues = RecoveryValidation.validateSnapshot(data), now = counts(data), before = previousCounts || {};
  Object.keys(now).forEach((key) => {
    const was = Number(before[key]) || 0;
    if (!now[key]) issues.push(`${key}: no records`);
    else if (was - now[key] > Math.max(5, was * 0.02)) issues.push(`${key}: ${now[key]} records, down from ${was}`);
  });
  return {ok: !issues.length, issues, counts: now};
}

// Days in a row with a good file. The 03:00 backup may be retired only on this evidence.
function cleanDays(previous, at) {
  const before = previous || {}, gap = at - Number(before.takenAt || 0);
  if (before.validation !== "passed") return 1;
  if (gap < 12 * HOUR) return Number(before.cleanDays) || 1;
  return gap <= 36 * HOUR ? (Number(before.cleanDays) || 0) + 1 : 1;
}

// A verified backup of ours this recent means a bad Firebase file needs no second full download.
function isCurrent(latest, now) {
  return !!latest && latest.validation === "passed" && now - Number(latest.takenAt || 0) < MAX_AGE_MS;
}

module.exports = {BUCKET, VERSION, HISTORY, MAX_AGE_MS, takenAt, prefixes, pickNewest, toLibraryShape, parseFile, openBackup, counts, inspect, cleanDays, isCurrent};
