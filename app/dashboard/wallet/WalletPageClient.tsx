"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Loader2, Zap, Building2, ShieldCheck } from "lucide-react"
import { formatINR } from "@/lib/utils"

type WithdrawMethod = "UPI" | "BANK"

export function WalletPageClient({
  balance,
  pendingBalance = 0,
  defaultUpiId,
  defaultName = "",
}: {
  balance: number
  pendingBalance?: number
  defaultUpiId: string
  defaultName?: string
}) {
  const router = useRouter()
  const [method, setMethod] = useState<WithdrawMethod>("UPI")
  const [amount, setAmount] = useState("")
  const [upiId, setUpiId] = useState(
    defaultUpiId && !defaultUpiId.startsWith("bank:") ? defaultUpiId : ""
  )
  const [accountNumber, setAccountNumber] = useState("")
  const [ifsc, setIfsc] = useState("")
  const [accountHolderName, setAccountHolderName] = useState(defaultName)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const minPaise = 50000 // ₹500
  const maxPaise = Math.max(0, balance - pendingBalance)
  const maxRupees = maxPaise / 100
  const amountPaise = amount ? Math.round(parseFloat(amount) * 100) : 0

  const destinationReady =
    method === "UPI"
      ? upiId.trim().length > 3 && upiId.includes("@")
      : /^\d{9,18}$/.test(accountNumber.replace(/\s+/g, "")) &&
        /^[A-Za-z]{4}0[A-Za-z0-9]{6}$/.test(ifsc.trim()) &&
        accountHolderName.trim().length >= 2

  const canWithdraw =
    amountPaise >= minPaise && amountPaise <= maxPaise && destinationReady

  function setQuickAmount(val: number) {
    if (val <= maxRupees) {
      setAmount(val.toString())
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (loading || !canWithdraw) return
    setError(null)
    setLoading(true)
    try {
      const payload =
        method === "BANK"
          ? {
              method: "BANK",
              amount: amountPaise,
              accountNumber: accountNumber.replace(/\s+/g, ""),
              ifsc: ifsc.trim().toUpperCase(),
              accountHolderName: accountHolderName.trim(),
            }
          : {
              method: "UPI",
              amount: amountPaise,
              upiId: upiId.trim(),
            }

      const res = await fetch("/api/payouts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error ?? "Withdrawal failed")
        return
      }
      toast.success(
        method === "BANK"
          ? "Bank withdrawal request submitted via RazorpayX (IMPS)!"
          : "UPI withdrawal request submitted via RazorpayX!"
      )
      setAmount("")
      router.refresh()
    } catch {
      setError("Withdrawal request failed. Please check your network and try again.")
    } finally {
      setLoading(false)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      {error && (
        <Alert variant="destructive" className="py-2.5 text-xs">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {/* Payout Method Switcher */}
      <div className="grid grid-cols-2 gap-1.5 rounded-lg border bg-muted/40 p-1">
        <button
          type="button"
          onClick={() => {
            setMethod("UPI")
            setError(null)
          }}
          className={`flex items-center justify-center gap-1.5 rounded-md py-2 text-xs font-semibold transition-all ${
            method === "UPI"
              ? "bg-background text-foreground shadow-sm border"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <Zap className="h-3.5 w-3.5" /> UPI (Instant)
        </button>
        <button
          type="button"
          onClick={() => {
            setMethod("BANK")
            setError(null)
          }}
          className={`flex items-center justify-center gap-1.5 rounded-md py-2 text-xs font-semibold transition-all ${
            method === "BANK"
              ? "bg-background text-foreground shadow-sm border"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <Building2 className="h-3.5 w-3.5" /> Bank (IMPS)
        </button>
      </div>

      {/* Amount Input with Quick Preset Chips */}
      <div className="space-y-2">
        <div className="flex justify-between items-center">
          <Label htmlFor="amount" className="text-xs font-semibold">
            Withdraw Amount (₹)
          </Label>
          <span className="text-[11px] text-muted-foreground">
            Withdrawable: <strong className="text-foreground">{formatINR(maxPaise)}</strong>
          </span>
        </div>
        <Input
          id="amount"
          type="number"
          step="1"
          min="500"
          max={maxRupees}
          placeholder="Enter ₹ amount (e.g. 500)"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          className="h-11 text-sm font-semibold"
        />
        {pendingBalance > 0 && (
          <p className="text-[11px] text-amber-700">
            {formatINR(pendingBalance)} reserved for pending withdrawal request(s).
          </p>
        )}

        {/* Quick presets */}
        <div className="flex flex-wrap gap-1.5 pt-1">
          {[500, 1000, 2000].map((val) => {
            if (val > maxRupees && maxRupees >= 500) return null
            return (
              <button
                key={val}
                type="button"
                onClick={() => setQuickAmount(val)}
                className="px-2.5 py-1 text-[11px] font-medium rounded border bg-muted/40 hover:bg-muted active:scale-95 transition-all text-muted-foreground hover:text-foreground"
              >
                ₹{val}
              </button>
            )
          })}
          {maxRupees >= 500 && (
            <button
              type="button"
              onClick={() => setQuickAmount(Math.floor(maxRupees))}
              className="px-2.5 py-1 text-[11px] font-medium rounded border border-primary/30 bg-primary/10 text-primary hover:bg-primary/20 active:scale-95 transition-all"
            >
              Full Balance
            </button>
          )}
        </div>
      </div>

      {/* Destination Inputs */}
      {method === "UPI" ? (
        <div className="space-y-1.5">
          <Label htmlFor="upi" className="text-xs font-semibold">
            Your UPI ID (VPA)
          </Label>
          <Input
            id="upi"
            placeholder="username@okhdfcbank / number@paytm"
            value={upiId}
            onChange={(e) => setUpiId(e.target.value)}
            className="h-11 text-sm font-mono"
          />
          <p className="text-[11px] text-muted-foreground">
            Transferred to your bank account via RazorpayX UPI payout.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="holderName" className="text-xs font-semibold">
              Account Holder Name
            </Label>
            <Input
              id="holderName"
              placeholder="As shown on your bank account"
              value={accountHolderName}
              onChange={(e) => setAccountHolderName(e.target.value)}
              className="h-10 text-sm"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="accNum" className="text-xs font-semibold">
              Bank Account Number
            </Label>
            <Input
              id="accNum"
              inputMode="numeric"
              placeholder="e.g. 50100234567890"
              value={accountNumber}
              onChange={(e) => setAccountNumber(e.target.value.replace(/[^\d\s]/g, ""))}
              className="h-10 text-sm font-mono"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ifsc" className="text-xs font-semibold">
              IFSC Code
            </Label>
            <Input
              id="ifsc"
              placeholder="e.g. HDFC0001234"
              maxLength={11}
              value={ifsc}
              onChange={(e) => setIfsc(e.target.value.toUpperCase())}
              className="h-10 text-sm font-mono uppercase"
            />
          </div>
          <p className="text-[11px] text-muted-foreground">
            Transferred directly via RazorpayX IMPS payout.
          </p>
        </div>
      )}

      {/* Submit Button */}
      <Button
        type="submit"
        className="w-full h-11 text-xs sm:text-sm font-bold uppercase tracking-wider gap-2 shadow-sm"
        disabled={!canWithdraw || loading}
      >
        {loading ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" /> Submitting Request...
          </>
        ) : method === "BANK" ? (
          <>
            <Building2 className="h-4 w-4" /> Request Bank Withdrawal
          </>
        ) : (
          <>
            <Zap className="h-4 w-4" /> Request UPI Withdrawal
          </>
        )}
      </Button>

      {maxPaise < minPaise && (
        <div className="p-2.5 rounded-md bg-muted/50 border text-center">
          <p className="text-xs text-muted-foreground">
            Minimum withdrawable balance required is{" "}
            <strong className="text-foreground">{formatINR(minPaise)}</strong>.
          </p>
        </div>
      )}

      <div className="pt-2 border-t flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
        <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
        <span>Powered by RazorpayX Payouts • Zero hidden fees</span>
      </div>
    </form>
  )
}
