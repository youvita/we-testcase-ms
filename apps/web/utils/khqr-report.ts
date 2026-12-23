import { formatPhnomPenh, type Check, type ValidationResult } from "./khqr";

export const FORMAT_ONLY_NOTE =
  "This checks the QR format only. It does not confirm that the account exists or that a bank will accept the payment.";

export const STATUS_LABELS: Record<ValidationResult["status"], string> = {
  VALID: "VALID",
  VALID_WITH_WARNINGS: "VALID WITH WARNINGS",
  INVALID: "INVALID",
};

/** The payment's fields as shown, a dash for what the QR does not have. */
export function detailRows({ details: d }: ValidationResult): { label: string; value: string }[] {
  const time = (ms: number | null) => (ms === null ? null : `${formatPhnomPenh(ms)} (Phnom Penh)`);
  return [
    { label: "Merchant name", value: d.merchantName },
    { label: "City", value: d.city },
    { label: "Bank account ID", value: d.bankAccountId },
    { label: "Account number", value: d.accountNumber },
    { label: "Bank", value: d.bankName },
    { label: "Amount", value: d.amount },
    { label: "Currency", value: d.currency },
    { label: "Created", value: time(d.createdAt) },
    { label: "Expires", value: time(d.expiresAt) },
  ].map(({ label, value }) => ({ label, value: value || "—" }));
}

/** The result as text, for a ticket or a chat. Leaves out the raw payload, which has its own button. */
export function khqrReport(
  result: ValidationResult,
  checks: Check[],
  qr: { version: string | null; ecLevel: string | null },
): string {
  const { technical: t } = result;
  return [
    `KHQR check: ${STATUS_LABELS[result.status]}`,
    ...(result.problem ? [`Problem: ${result.problem.reason}`, `Fix: ${result.problem.fix ?? "—"}`] : []),
    "",
    ...detailRows(result).map(({ label, value }) => `${label}: ${value}`),
    "",
    "Checks:",
    ...checks.map((check) => `[${check.status}] ${check.title}: ${check.reason}`),
    "",
    `First 16 bytes: ${t.firstBytesHex}`,
    `Size: ${t.byteCount} bytes, ${t.characterCount} characters`,
    `QR version: ${qr.version ?? "—"}, error correction: ${qr.ecLevel ?? "—"}`,
    "",
    FORMAT_ONLY_NOTE,
  ].join("\n");
}
