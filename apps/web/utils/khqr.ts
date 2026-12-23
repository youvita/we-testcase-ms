/**
 * Whether the bytes of a QR are a valid KHQR, and if not, why.
 *
 * Works on the raw bytes, never on decoded text alone: a UTF-8 BOM in front of
 * the payload is invisible as text, yet banking apps refuse the QR for it.
 * Pure: no DOM, no clock, no logging (a payload is payment data).
 */

export type CheckStatus = "PASS" | "WARNING" | "FAIL";
export type CheckId =
  | "qr"
  | "bom"
  | "start"
  | "utf8"
  | "tlv"
  | "required"
  | "crc"
  | "currency"
  | "amount"
  | "expiry";

export type Check = {
  id: CheckId;
  title: string;
  status: CheckStatus;
  reason: string;
  /** What to do about it, when it did not pass. */
  fix?: string;
};

export type TlvNode = {
  tag: string;
  /** As the payload declares it, in characters. */
  length: number;
  value: string;
  children?: TlvNode[];
};

export type KhqrDetails = {
  merchantName: string | null;
  city: string | null;
  bankAccountId: string | null;
  /** Tag 29/30 subtag 01: the account or merchant number at the bank. */
  accountNumber: string | null;
  bankName: string | null;
  amount: string | null;
  /** "USD", "KHR", or the code as it is. */
  currency: string | null;
  /** Milliseconds, or null when absent or unreadable. */
  createdAt: number | null;
  expiresAt: number | null;
};

export type ValidationResult = {
  status: "VALID" | "VALID_WITH_WARNINGS" | "INVALID";
  /** The first failure, else the first warning; null when all passed. */
  problem: Check | null;
  checks: Check[];
  details: KhqrDetails;
  technical: {
    firstBytesHex: string;
    byteCount: number;
    /** Characters, a BOM included. */
    characterCount: number;
    /** The payload as text, a BOM kept in it. */
    payload: string;
    hasBom: boolean;
    tlv: TlvNode[];
    crc: {
      /** What tag 63 says. */
      declared: string | null;
      /** Over the bytes as they are, so with a BOM when there is one. */
      calculated: string | null;
      /** Only when there is a BOM. */
      calculatedWithoutBom: string | null;
    };
  };
};

const BOM = [0xef, 0xbb, 0xbf] as const;
const NESTED = new Set(["29", "30", "62", "99"]);
const REQUIRED = ["00", "01", "29/30", "52", "53", "58", "59", "60", "63"];
const CURRENCIES: Record<string, string> = { "840": "USD", "116": "KHR" };

export const TAG_NAMES: Record<string, string> = {
  "00": "Payload format",
  "01": "Static or dynamic",
  "29": "Individual account",
  "29.00": "Bank account ID",
  "29.01": "Account number",
  "29.02": "Bank",
  "30": "Merchant account",
  "30.00": "Bank account ID",
  "30.01": "Merchant ID",
  "30.02": "Bank",
  "52": "Merchant category",
  "53": "Currency",
  "54": "Amount",
  "58": "Country",
  "59": "Merchant name",
  "60": "City",
  "62": "Additional data",
  "63": "CRC",
  "99": "Timestamps",
  "99.00": "Created",
  "99.01": "Expires",
};

const tagLabel = (tag: string) => (TAG_NAMES[tag] ? `${tag} (${TAG_NAMES[tag]})` : tag);

/** CRC-16/CCITT-FALSE: poly 0x1021, init 0xFFFF, no reflection, no final XOR. */
export function crc16(bytes: Uint8Array): string {
  let crc = 0xffff;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

const PHNOM_PENH = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Phnom_Penh",
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/** "23 Dec 2026, 11:56:08", in Phnom Penh. */
export const formatPhnomPenh = (ms: number) => PHNOM_PENH.format(new Date(ms));

type Parsed = { nodes: TlvNode[]; error: string | null };

/** Read tag, length, value to the end. Lengths count characters (code points). */
function parseTlv(text: string, parent?: string): Parsed {
  const chars = Array.from(text);
  const nodes: TlvNode[] = [];
  const where = parent ? `Inside tag ${parent}: ` : "";
  let at = 0;
  while (at < chars.length) {
    const previous = nodes.at(-1);
    const hint = previous ? ` The length of tag ${previous.tag}, just before it, is probably wrong.` : "";
    const tag = chars.slice(at, at + 2).join("");
    if (!/^\d{2}$/.test(tag)) {
      return { nodes, error: `${where}expected a 2-digit tag at character ${at + 1} but found "${tag}".${hint}` };
    }
    const lengthText = chars.slice(at + 2, at + 4).join("");
    if (!/^\d{2}$/.test(lengthText)) {
      return { nodes, error: `${where}the length of tag ${tag} should be 2 digits but is "${lengthText}".${hint}` };
    }
    const length = Number(lengthText);
    const value = chars.slice(at + 4, at + 4 + length);
    if (value.length < length) {
      return {
        nodes,
        error: `${where}tag ${tag} says it has ${length} characters, but only ${value.length} are left.`,
      };
    }
    const node: TlvNode = { tag, length, value: value.join("") };
    nodes.push(node);
    at += 4 + length;
    if (!parent && NESTED.has(tag)) {
      const inner = parseTlv(node.value, tag);
      node.children = inner.nodes;
      if (inner.error) return { nodes, error: inner.error };
    }
  }
  return { nodes, error: nodes.length ? null : "The payload is empty." };
}

function missingTags(nodes: TlvNode[]): string[] {
  const tags = new Set(nodes.map((node) => node.tag));
  return REQUIRED.filter((tag) => !tag.split("/").some((one) => tags.has(one)));
}

/**
 * The usual length mistake: counting a Khmer value's bytes. Such a payload can
 * still read "cleanly" by swallowing the next tag, so read it the wrong way on
 * purpose: when that gives every tag, the fields it miscounts are the cause.
 */
function fieldsCountedInBytes(bytes: Uint8Array): { tag: string; declared: number; characters: number }[] {
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const nodes: TlvNode[] = [];
  let at = 0;
  while (at < bytes.length) {
    const head = decoder.decode(bytes.subarray(at, at + 4));
    if (!/^\d{4}$/.test(head)) return [];
    const length = Number(head.slice(2));
    if (at + 4 + length > bytes.length) return [];
    nodes.push({ tag: head.slice(0, 2), length, value: decoder.decode(bytes.subarray(at + 4, at + 4 + length)) });
    at += 4 + length;
  }
  if (missingTags(nodes).length || nodes.at(-1)?.tag !== "63") return [];
  return nodes
    .map((node) => ({ tag: node.tag, declared: node.length, characters: Array.from(node.value).length }))
    .filter((field) => field.declared !== field.characters);
}

function isUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

export function validateKhqr(bytes: Uint8Array, now: Date): ValidationResult {
  const checks: Check[] = [];
  const add = (id: CheckId, title: string, status: CheckStatus, reason: string, fix?: string) =>
    checks.push({ id, title, status, reason, ...(status !== "PASS" && fix ? { fix } : {}) });

  const hasBom = BOM.every((byte, i) => bytes[i] === byte);
  const payload = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  // The checks after the BOM's own read on past it, to say what else is wrong.
  const body = hasBom ? bytes.subarray(BOM.length) : bytes;
  const text = hasBom ? payload.slice(1) : payload;
  const bomFix = "Generate the QR again from the payload without a BOM (save or encode the text as UTF-8 without BOM).";

  add(
    "bom",
    "No hidden BOM",
    hasBom ? "FAIL" : "PASS",
    hasBom
      ? "A hidden UTF-8 BOM (bytes EF BB BF) comes before the payload. It cannot be seen in the text, but banking apps reject the QR."
      : "The payload has no hidden bytes in front.",
    bomFix,
  );

  if (hasBom) {
    add("start", "Starts with 000201", "FAIL", "The BOM comes first, so the bytes do not start with 000201.", bomFix);
  } else if (text.startsWith("000201")) {
    add("start", "Starts with 000201", "PASS", "The payload starts with 000201.");
  } else {
    add(
      "start",
      "Starts with 000201",
      "FAIL",
      "The payload does not start with 000201, so this is not a KHQR payment QR.",
      "Check that the right QR was uploaded and that nothing is added before the payload.",
    );
  }

  const utf8 = isUtf8(bytes);
  add(
    "utf8",
    "Valid UTF-8",
    utf8 ? "PASS" : "FAIL",
    utf8 ? "All bytes are valid UTF-8." : "Some bytes are not valid UTF-8, so the merchant name or other text is broken.",
    "Encode the payload as UTF-8 before generating the QR.",
  );

  const { nodes, error } = parseTlv(text);
  const missing = missingTags(nodes);
  const inBytes = error || missing.length ? fieldsCountedInBytes(body) : [];
  if (inBytes.length) {
    add(
      "tlv",
      "TLV structure",
      "FAIL",
      inBytes
        .map((f) => `Tag ${tagLabel(f.tag)} says its length is ${f.declared}, but it has ${f.characters} characters.`)
        .join(" ") + " The length was counted in bytes.",
      `Count characters, not bytes: ${inBytes.map((f) => `${f.tag}${String(f.characters).padStart(2, "0")}`).join(", ")}. Then calculate the CRC again.`,
    );
  } else if (error) {
    add(
      "tlv",
      "TLV structure",
      "FAIL",
      error.charAt(0).toUpperCase() + error.slice(1),
      "Correct the tag lengths (they count characters, not bytes), then calculate the CRC again.",
    );
  } else if (/[\u{10000}-\u{10FFFF}]/u.test(text)) {
    add(
      "tlv",
      "TLV structure",
      "WARNING",
      "The lengths are right if an emoji or rare character counts as 1, but some apps count it as 2.",
      "Remove emoji and rare characters from the text.",
    );
  } else {
    add("tlv", "TLV structure", "PASS", "Every tag, length and value reads correctly.");
  }

  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { tag } of nodes) (seen.has(tag) ? repeated : seen).add(tag);
  const empty = nodes.filter((node) => node.length === 0).map((node) => node.tag);
  if (missing.length) {
    add(
      "required",
      "Required tags",
      "FAIL",
      `Missing: ${missing.map((tag) => (tag === "29/30" ? "29 or 30 (bank account)" : tagLabel(tag))).join(", ")}.${
        checks.at(-1)!.status === "FAIL" ? " The TLV error may be hiding them." : ""
      }`,
      "Add the missing tags to the payload, then calculate the CRC again.",
    );
  } else if (repeated.size || empty.length) {
    add(
      "required",
      "Required tags",
      "WARNING",
      [
        repeated.size && `Used more than once: ${[...repeated].join(", ")}.`,
        empty.length && `Empty: ${empty.join(", ")}.`,
        "Some apps may refuse this.",
      ]
        .filter(Boolean)
        .join(" "),
      "Give each tag once, with a value.",
    );
  } else {
    add("required", "Required tags", "PASS", "All required tags are there.");
  }

  const crc = addCrcCheck({ bytes, body, hasBom, nodes, structureOk: !error, add });

  const top = (tag: string) => nodes.find((node) => node.tag === tag);
  const sub = (tag: string, child: string) => top(tag)?.children?.find((node) => node.tag === child)?.value ?? null;

  const currencyCode = top("53")?.value ?? null;
  const currency = currencyCode === null ? null : (CURRENCIES[currencyCode] ?? null);
  add(
    "currency",
    "Currency",
    currency ? "PASS" : "FAIL",
    currency
      ? `${currencyCode} is ${currency}.`
      : currencyCode === null
        ? "Tag 53 was not found."
        : `"${currencyCode}" is not a KHQR currency.`,
    "Set tag 53 to 840 (USD) or 116 (KHR).",
  );

  const amount = top("54")?.value ?? null;
  if (amount === null) {
    add("amount", "Amount", "PASS", "There is no amount in the QR: the payer types it.");
  } else if (/^\d+(\.\d+)?$/.test(amount) && Number(amount) > 0) {
    add("amount", "Amount", "PASS", `${amount} is a valid amount.`);
  } else if (/^\d+\.$/.test(amount) && Number(amount) > 0) {
    add("amount", "Amount", "WARNING", `"${amount}" ends with a point. Some apps may refuse it.`, "Remove the point.");
  } else {
    add(
      "amount",
      "Amount",
      "FAIL",
      `"${amount}" is not a positive number.`,
      "Use digits with a point for decimals, more than 0, e.g. 82.62.",
    );
  }

  const expiry = sub("99", "01");
  const expiresAt = toMs(expiry);
  if (expiry === null) {
    add("expiry", "Expiry", "PASS", "The QR has no expiry time.");
  } else if (expiresAt === null) {
    add(
      "expiry",
      "Expiry",
      "FAIL",
      `The expiry "${expiry}" is not a time in milliseconds${/^\d{10}$/.test(expiry) ? "; it looks like seconds" : ""}.`,
      "Set tag 99 subtag 01 to a 13-digit time in milliseconds.",
    );
  } else if (expiresAt < now.getTime()) {
    add("expiry", "Expiry", "FAIL", `The QR expired on ${formatPhnomPenh(expiresAt)} (Phnom Penh).`, "Generate a new QR.");
  } else {
    add("expiry", "Expiry", "PASS", `Valid until ${formatPhnomPenh(expiresAt)} (Phnom Penh).`);
  }

  const failed = checks.find((check) => check.status === "FAIL");
  const warned = checks.find((check) => check.status === "WARNING");
  const account = top("29") ? "29" : "30";
  return {
    status: failed ? "INVALID" : warned ? "VALID_WITH_WARNINGS" : "VALID",
    problem: failed ?? warned ?? null,
    checks,
    details: {
      merchantName: top("59")?.value ?? null,
      city: top("60")?.value ?? null,
      bankAccountId: sub(account, "00"),
      accountNumber: sub(account, "01"),
      bankName: sub(account, "02"),
      amount,
      currency: currency ?? currencyCode,
      createdAt: toMs(sub("99", "00")),
      expiresAt,
    },
    technical: {
      firstBytesHex: toHex(bytes.subarray(0, 16)),
      byteCount: bytes.length,
      characterCount: Array.from(payload).length,
      payload,
      hasBom,
      tlv: nodes,
      crc,
    },
  };
}

function addCrcCheck({
  bytes,
  body,
  hasBom,
  nodes,
  structureOk,
  add,
}: {
  bytes: Uint8Array;
  body: Uint8Array;
  hasBom: boolean;
  nodes: TlvNode[];
  structureOk: boolean;
  add: (id: CheckId, title: string, status: CheckStatus, reason: string, fix?: string) => void;
}): ValidationResult["technical"]["crc"] {
  const fix = 'Calculate CRC-16/CCITT-FALSE over the final UTF-8 bytes, up to and including "6304", and put it last.';
  const none = { declared: null, calculated: null, calculatedWithoutBom: null };
  const last = nodes.at(-1);
  // Read from the bytes, so a wrong length earlier on does not hide the CRC.
  const tail = String.fromCharCode(...body.subarray(-8));
  if (!tail.startsWith("6304") || tail.length < 8 || (structureOk && last?.tag !== "63")) {
    add(
      "crc",
      "CRC",
      "FAIL",
      nodes.some((node) => node.tag === "63")
        ? "Tag 63 (CRC) is not the last tag, or it is not 4 characters long."
        : "The payload does not end with a CRC (6304 and 4 characters).",
      fix,
    );
    return none;
  }
  const declared = tail.slice(4);
  const calculated = crc16(bytes.subarray(0, -4));
  const calculatedWithoutBom = hasBom ? crc16(body.subarray(0, -4)) : null;
  const both = hasBom ? ` Calculated with the BOM: ${calculated}. Without it: ${calculatedWithoutBom}.` : "";

  if (calculated === declared) {
    add("crc", "CRC", "PASS", `${declared} is correct.${both}`);
  } else if (calculated === declared.toUpperCase()) {
    add("crc", "CRC", "WARNING", `${declared} is correct but in small letters. Some apps may refuse it.`, `Write it as ${calculated}.`);
  } else if (calculatedWithoutBom === declared.toUpperCase()) {
    add("crc", "CRC", "FAIL", `The QR says ${declared}, which is right only without the BOM.${both}`, "Remove the BOM; the CRC is then correct.");
  } else {
    add(
      "crc",
      "CRC",
      "FAIL",
      `The QR says ${declared}, but the payload gives ${calculated}. The payload was changed after its CRC was calculated.${both}`,
      fix,
    );
  }
  return { declared, calculated, calculatedWithoutBom };
}

const toMs = (value: string | null) => (value !== null && /^\d{13}$/.test(value) ? Number(value) : null);

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).toUpperCase().padStart(2, "0")).join(" ");
