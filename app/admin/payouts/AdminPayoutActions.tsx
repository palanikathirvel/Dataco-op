"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Loader2, CheckCircle2, XCircle, Zap, RefreshCw } from "lucide-react"
import { formatINR } from "@/lib/utils"

export function AdminPayoutActions({
  payoutId,
  amount,
  status = "PENDING",
  razorpayXConfigured = false,
}: {
  payoutId: string
  amount: number
  status?: string
  razorpayXConfigured?: boolean
}) {
  const router = useRouter()
  const [processOpen, setProcessOpen] = useState(false)
  const [rejectOpen, setRejectOpen] = useState(false)
  const [transactionId, setTransactionId] = useState("")
  const [rejectReason, setRejectReason] = useState("")
  const [processing, setProcessing] = useState(false)

  async function sendViaRazorpayX() {
    setProcessing(true)
    try {
      const res = await fetch(`/api/admin/payouts/${payoutId}/process`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "razorpay_payout" }),
      })
      const data = await res.json()
      if (!res.ok) {
        toast.error(data.error ?? "RazorpayX payout failed")
        if (data.code === "RAZORPAYX_NOT_CONFIGURED") {
          setProcessOpen(true)
        }
        return
      }
      toast.success(
        `RazorpayX payout initiated! (${data.razorpayPayoutId} • ${data.razorpayStatus})`
      )
      router.refresh()
    } catch {
      toast.error("Failed to initiate RazorpayX payout")
    } finally {
      setProcessing(false)
    }
  }

  async function syncStatus() {
    setProcessing(true)
    try {
      const res = await fetch(`/api/admin/payouts/${payoutId}/process`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync_status" }),
      })
      const data = await res.json()
      if (!res.ok) {
        toast.error(data.error ?? "Failed to sync status")
        return
      }
      toast.success(`RazorpayX status: ${data.razorpayStatus}`)
      router.refresh()
    } catch {
      toast.error("Failed to sync payout status")
    } finally {
      setProcessing(false)
    }
  }

  async function processManual() {
    if (!transactionId.trim()) {
      toast.error("Enter the UPI/UTR transaction ID")
      return
    }
    setProcessing(true)
    try {
      const res = await fetch(`/api/admin/payouts/${payoutId}/process`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve", transactionId: transactionId.trim() }),
      })
      const data = await res.json()
      if (!res.ok) {
        toast.error(data.error ?? "Failed")
        return
      }
      toast.success("Payout marked as completed!")
      setProcessOpen(false)
      router.refresh()
    } catch {
      toast.error("Failed")
    } finally {
      setProcessing(false)
    }
  }

  async function reject() {
    if (!rejectReason.trim()) {
      toast.error("Enter a reason")
      return
    }
    setProcessing(true)
    try {
      const res = await fetch(`/api/admin/payouts/${payoutId}/process`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reject", reason: rejectReason }),
      })
      const data = await res.json()
      if (!res.ok) {
        toast.error(data.error ?? "Failed")
        return
      }
      toast.success("Payout rejected")
      setRejectOpen(false)
      router.refresh()
    } catch {
      toast.error("Failed")
    } finally {
      setProcessing(false)
    }
  }

  if (status === "PROCESSING") {
    return (
      <Button
        size="sm"
        variant="outline"
        onClick={syncStatus}
        disabled={processing}
        className="gap-1.5"
      >
        {processing ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <RefreshCw className="h-4 w-4" />
        )}
        Sync Status
      </Button>
    )
  }

  return (
    <>
      <div className="flex flex-wrap gap-2 shrink-0">
        {razorpayXConfigured && (
          <Button
            size="sm"
            onClick={sendViaRazorpayX}
            disabled={processing}
            className="gap-1.5"
          >
            {processing ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Zap className="h-4 w-4" />
            )}
            Pay via RazorpayX
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          className="text-green-700 border-green-200 hover:bg-green-50 gap-1.5"
          onClick={() => setProcessOpen(true)}
          disabled={processing}
        >
          <CheckCircle2 className="h-4 w-4" /> {razorpayXConfigured ? "Manual UTR" : "Process"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="text-red-700 border-red-200 hover:bg-red-50 gap-1.5"
          onClick={() => setRejectOpen(true)}
          disabled={processing}
        >
          <XCircle className="h-4 w-4" /> Reject
        </Button>
      </div>

      {/* Manual Process dialog */}
      <Dialog open={processOpen} onOpenChange={setProcessOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Manual payout settlement ({formatINR(amount)})</DialogTitle>
            <DialogDescription>
              Confirm the payment has been sent externally (UPI/IMPS) and enter the
              UTR or Razorpay reference ID. The amount will be deducted from the
              user&apos;s wallet.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-3">
            <div className="space-y-2">
              <Label htmlFor="txnId">UTR / Razorpay Reference ID *</Label>
              <Input
                id="txnId"
                placeholder="e.g. pout_xxxxx or NPCI123456789"
                value={transactionId}
                onChange={(e) => setTransactionId(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setProcessOpen(false)}>
              Cancel
            </Button>
            <Button onClick={processManual} disabled={processing}>
              {processing ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Confirm payment
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reject dialog */}
      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject payout</DialogTitle>
            <DialogDescription>
              The user&apos;s wallet will NOT be deducted. Enter a reason.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-3">
            <div className="space-y-2">
              <Label htmlFor="rejectReason">Reason *</Label>
              <Input
                id="rejectReason"
                placeholder="e.g. Invalid UPI ID or bank details"
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectOpen(false)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={reject} disabled={processing}>
              {processing ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Reject
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
