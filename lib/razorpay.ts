import Razorpay from "razorpay"
import crypto from "crypto"

let razorpayInstance: Razorpay | null = null
let cachedKeyId: string | null = null

export function getRazorpayKeyId(): string | undefined {
  return process.env.RAZORPAY_KEY_ID || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID
}

export function getRazorpayKeySecret(): string | undefined {
  return process.env.RAZORPAY_KEY_SECRET
}

export function getRazorpayXKeyId(): string | undefined {
  return process.env.RAZORPAYX_KEY_ID || getRazorpayKeyId()
}

export function getRazorpayXKeySecret(): string | undefined {
  return process.env.RAZORPAYX_KEY_SECRET || getRazorpayKeySecret()
}

export function getRazorpayXAccountNumber(): string | undefined {
  return process.env.RAZORPAYX_ACCOUNT_NUMBER
}

export function getRazorpayXStatus() {
  const keyId = getRazorpayXKeyId()
  const keySecret = getRazorpayXKeySecret()
  const accountNumber = getRazorpayXAccountNumber()
  const hasKeys = Boolean(keyId && keySecret)
  const hasAccountNumber = Boolean(accountNumber && accountNumber.trim().length > 0)
  const mode: "live" | "test" | "unconfigured" = !keyId
    ? "unconfigured"
    : keyId.startsWith("rzp_live_")
    ? "live"
    : "test"

  return {
    configured: hasKeys && hasAccountNumber,
    hasKeys,
    hasAccountNumber,
    mode,
    keyIdPreview: keyId ? `${keyId.slice(0, 12)}...` : null,
  }
}

export function isRazorpayXConfigured(): boolean {
  return getRazorpayXStatus().configured
}

export function getRazorpay(): Razorpay {
  const key_id = getRazorpayKeyId()
  const key_secret = getRazorpayKeySecret()

  if (!key_id || !key_secret) {
    throw new Error(
      "Razorpay credentials are not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in .env"
    )
  }

  if (!razorpayInstance || cachedKeyId !== key_id) {
    razorpayInstance = new Razorpay({
      key_id,
      key_secret,
    })
    cachedKeyId = key_id
  }

  return razorpayInstance
}

export interface CreateOrderOptions {
  amount: number // in paise (e.g. 100000 = ₹1,000)
  currency?: string
  receipt?: string
  notes?: Record<string, string>
}

export async function createRazorpayOrder(options: CreateOrderOptions) {
  const rzp = getRazorpay()
  return await rzp.orders.create({
    amount: options.amount,
    currency: options.currency || "INR",
    receipt: options.receipt || `rcpt_${Date.now()}`,
    notes: options.notes,
  })
}

export function verifyRazorpaySignature({
  orderId,
  paymentId,
  signature,
}: {
  orderId: string
  paymentId: string
  signature: string
}): boolean {
  const secret = getRazorpayKeySecret()
  if (!secret) {
    throw new Error("RAZORPAY_KEY_SECRET is not configured")
  }

  const generatedSignature = crypto
    .createHmac("sha256", secret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex")

  const genBuf = Buffer.from(generatedSignature, "utf8")
  const sigBuf = Buffer.from(signature, "utf8")
  if (genBuf.length !== sigBuf.length) {
    return false
  }

  return crypto.timingSafeEqual(genBuf, sigBuf)
}

export function verifyRazorpayWebhookSignature(
  rawBody: string,
  signature: string | null
): boolean {
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET || getRazorpayKeySecret()
  if (!webhookSecret) {
    throw new Error("RAZORPAY_WEBHOOK_SECRET is not configured")
  }
  if (!signature) {
    return false
  }

  const expectedSignature = crypto
    .createHmac("sha256", webhookSecret)
    .update(rawBody)
    .digest("hex")

  const expBuf = Buffer.from(expectedSignature, "utf8")
  const sigBuf = Buffer.from(signature, "utf8")
  if (expBuf.length !== sigBuf.length) {
    return false
  }

  return crypto.timingSafeEqual(expBuf, sigBuf)
}

export async function fetchRazorpayPayment(paymentId: string) {
  const rzp = getRazorpay()
  return await rzp.payments.fetch(paymentId)
}

export async function fetchRazorpayOrder(orderId: string) {
  const rzp = getRazorpay()
  return await rzp.orders.fetch(orderId)
}

// ============================================================================
// Payout Destination Helpers (supports UPI and Bank Account without migration)
// Format:
//   UPI:  "user@okhdfcbank"
//   BANK: "bank:IFSC:ACCOUNT_NUMBER" or "bank:IFSC:ACCOUNT_NUMBER:HOLDER_NAME"
// ============================================================================

export type ParsedPayoutDestination =
  | {
      type: "UPI"
      upiId: string
      display: string
    }
  | {
      type: "BANK"
      ifsc: string
      accountNumber: string
      holderName?: string
      maskedAccount: string
      display: string
    }

export function formatBankDestination(
  ifsc: string,
  accountNumber: string,
  holderName?: string
): string {
  const cleanIfsc = ifsc.trim().toUpperCase()
  const cleanAcc = accountNumber.trim().replace(/\s+/g, "")
  const cleanName = holderName?.trim().replace(/:/g, " ")
  return cleanName
    ? `bank:${cleanIfsc}:${cleanAcc}:${cleanName}`
    : `bank:${cleanIfsc}:${cleanAcc}`
}

export function parsePayoutDestination(raw: string): ParsedPayoutDestination {
  if (raw && raw.startsWith("bank:")) {
    const parts = raw.split(":")
    const ifsc = (parts[1] || "").toUpperCase()
    const accountNumber = parts[2] || ""
    const holderName = parts.slice(3).join(":") || undefined
    const last4 = accountNumber.slice(-4)
    const maskedAccount =
      accountNumber.length > 4 ? `••••${last4}` : accountNumber
    return {
      type: "BANK",
      ifsc,
      accountNumber,
      holderName,
      maskedAccount,
      display: `Bank A/C ${maskedAccount} (${ifsc})`,
    }
  }

  return {
    type: "UPI",
    upiId: raw,
    display: raw,
  }
}

// ============================================================================
// RazorpayX Payouts REST API Integration (Contacts -> Fund Accounts -> Payouts)
// ============================================================================

const RAZORPAY_API_BASE = "https://api.razorpay.com/v1"

function getRazorpayXAuthHeader(): string {
  const keyId = getRazorpayXKeyId()
  const keySecret = getRazorpayXKeySecret()

  if (!keyId || !keySecret) {
    throw new Error(
      "RazorpayX credentials are not configured. Set RAZORPAYX_KEY_ID/RAZORPAYX_KEY_SECRET (or RAZORPAY_KEY_ID/RAZORPAY_KEY_SECRET) in .env"
    )
  }

  return "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64")
}

async function razorpayXRequest<T>(
  path: string,
  options: {
    method?: "GET" | "POST"
    body?: Record<string, any>
    idempotencyKey?: string
  } = {}
): Promise<T> {
  const headers: Record<string, string> = {
    Authorization: getRazorpayXAuthHeader(),
    "Content-Type": "application/json",
  }

  if (options.idempotencyKey) {
    headers["X-Payout-Idempotency"] = options.idempotencyKey
  }

  const res = await fetch(`${RAZORPAY_API_BASE}${path}`, {
    method: options.method || "GET",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
    cache: "no-store",
  })

  const data = await res.json().catch(() => ({}))

  if (!res.ok) {
    const description =
      data?.error?.description ||
      data?.error?.reason ||
      `RazorpayX API error (HTTP ${res.status})`
    const err = new Error(description) as Error & {
      code?: string
      statusCode?: number
      details?: any
    }
    err.code = data?.error?.code || "RAZORPAYX_ERROR"
    err.statusCode = res.status
    err.details = data?.error
    throw err
  }

  return data as T
}

export interface RazorpayContact {
  id: string
  entity: "contact"
  name: string
  email?: string
  contact?: string
  type: string
  reference_id?: string
}

export interface RazorpayFundAccount {
  id: string
  entity: "fund_account"
  contact_id: string
  account_type: "vpa" | "bank_account"
  active: boolean
}

export interface RazorpayPayoutResponse {
  id: string
  entity: "payout"
  fund_account_id: string
  amount: number
  currency: string
  fees?: number
  tax?: number
  status: "queued" | "pending" | "processing" | "processed" | "reversed" | "cancelled" | "rejected" | "failed"
  purpose: string
  utr?: string | null
  mode: string
  reference_id?: string
  narration?: string
  failure_reason?: string | null
  notes?: Record<string, string>
  created_at: number
}

export async function createRazorpayContact({
  name,
  email,
  contact,
  referenceId,
}: {
  name: string
  email: string
  contact?: string | null
  referenceId: string
}): Promise<RazorpayContact> {
  const payload: Record<string, any> = {
    name: name.trim().slice(0, 50) || "DataCo-op Member",
    email: email.trim(),
    type: "customer",
    reference_id: referenceId.slice(0, 40),
  }

  if (contact && contact.replace(/\D/g, "").length >= 10) {
    payload.contact = contact.replace(/\D/g, "").slice(-10)
  }

  return razorpayXRequest<RazorpayContact>("/contacts", {
    method: "POST",
    body: payload,
  })
}

export async function createRazorpayVpaFundAccount({
  contactId,
  upiId,
}: {
  contactId: string
  upiId: string
}): Promise<RazorpayFundAccount> {
  return razorpayXRequest<RazorpayFundAccount>("/fund_accounts", {
    method: "POST",
    body: {
      contact_id: contactId,
      account_type: "vpa",
      vpa: {
        address: upiId.trim(),
      },
    },
  })
}

export async function createRazorpayBankFundAccount({
  contactId,
  holderName,
  ifsc,
  accountNumber,
}: {
  contactId: string
  holderName: string
  ifsc: string
  accountNumber: string
}): Promise<RazorpayFundAccount> {
  return razorpayXRequest<RazorpayFundAccount>("/fund_accounts", {
    method: "POST",
    body: {
      contact_id: contactId,
      account_type: "bank_account",
      bank_account: {
        name: holderName.trim().slice(0, 120) || "Account Holder",
        ifsc: ifsc.trim().toUpperCase(),
        account_number: accountNumber.trim().replace(/\s+/g, ""),
      },
    },
  })
}

export interface CreateCustomerPayoutInput {
  userId: string
  name: string
  email: string
  phone?: string | null
  amountPaise: number
  destination: string // UPI VPA or "bank:IFSC:ACCOUNT[:HOLDER]"
  payoutRequestId: string
  narration?: string
  notes?: Record<string, string>
}

/**
 * Initiates a real RazorpayX Payout to a customer's UPI ID or Bank Account.
 * Steps: Create Contact -> Create Fund Account -> Create Payout (idempotent).
 */
export async function createRazorpayPayout(
  input: CreateCustomerPayoutInput
): Promise<RazorpayPayoutResponse> {
  const accountNumber = getRazorpayXAccountNumber()
  if (!accountNumber || !accountNumber.trim()) {
    const err = new Error(
      "RAZORPAYX_ACCOUNT_NUMBER is not configured. Add your RazorpayX source account number in .env / Vercel environment variables to send automated payouts."
    ) as Error & { code?: string }
    err.code = "RAZORPAYX_NOT_CONFIGURED"
    throw err
  }

  const parsed = parsePayoutDestination(input.destination)
  const contactName =
    (parsed.type === "BANK" && parsed.holderName) ||
    input.name ||
    input.email.split("@")[0] ||
    "DataCo-op Member"

  const contact = await createRazorpayContact({
    name: contactName,
    email: input.email,
    contact: input.phone,
    referenceId: `usr_${input.userId.slice(0, 32)}`,
  })

  const fundAccount =
    parsed.type === "BANK"
      ? await createRazorpayBankFundAccount({
          contactId: contact.id,
          holderName: contactName,
          ifsc: parsed.ifsc,
          accountNumber: parsed.accountNumber,
        })
      : await createRazorpayVpaFundAccount({
          contactId: contact.id,
          upiId: parsed.upiId,
        })

  const mode = parsed.type === "BANK" ? "IMPS" : "UPI"
  const narration = (input.narration || "DataCoop Payout").slice(0, 30)

  return razorpayXRequest<RazorpayPayoutResponse>("/payouts", {
    method: "POST",
    idempotencyKey: `payout_${input.payoutRequestId}`.slice(0, 36),
    body: {
      account_number: accountNumber.trim(),
      fund_account_id: fundAccount.id,
      amount: Math.round(input.amountPaise),
      currency: "INR",
      mode,
      purpose: "payout",
      queue_if_low_balance: true,
      reference_id: input.payoutRequestId.slice(0, 40),
      narration,
      notes: {
        payoutRequestId: input.payoutRequestId,
        userId: input.userId,
        destinationType: parsed.type,
        ...(input.notes || {}),
      },
    },
  })
}

export async function fetchRazorpayPayout(
  payoutId: string
): Promise<RazorpayPayoutResponse> {
  return razorpayXRequest<RazorpayPayoutResponse>(`/payouts/${encodeURIComponent(payoutId)}`, {
    method: "GET",
  })
}
