import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { redirect } from "next/navigation"
import prisma from "@/lib/prisma"
import { Card, CardContent } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { formatINR } from "@/lib/utils"
import { getRazorpayXStatus, parsePayoutDestination } from "@/lib/razorpay"
import { AdminPayoutActions } from "./AdminPayoutActions"
import { ShieldCheck, AlertTriangle } from "lucide-react"

export const dynamic = "force-dynamic"

export default async function AdminPayoutsPage() {
  const session = await getServerSession(authOptions)
  if (!session || session.user.role !== "ADMIN") redirect("/login")

  const razorpayXStatus = getRazorpayXStatus()

  const payouts = await prisma.payoutRequest.findMany({
    include: {
      user: { select: { id: true, name: true, email: true, walletBalance: true } },
    },
    orderBy: { createdAt: "desc" },
  })

  const pending = payouts.filter((p) => p.status === "PENDING")
  const processing = payouts.filter((p) => p.status === "PROCESSING")
  const completed = payouts.filter((p) => p.status === "COMPLETED")

  return (
    <div className="p-4 sm:p-6 md:p-8 max-w-6xl mx-auto space-y-4 sm:space-y-6">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold">Payout approvals</h1>
        <p className="text-xs sm:text-sm text-muted-foreground mt-0.5 sm:mt-1">
          Process customer withdrawal requests via RazorpayX (UPI / Bank IMPS)
        </p>
      </div>

      {/* RazorpayX Status Banner */}
      {razorpayXStatus.configured ? (
        <div className="flex items-center gap-2.5 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs sm:text-sm text-emerald-900">
          <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
          <span>
            <strong>RazorpayX Automated Payouts Active</strong> ({razorpayXStatus.mode.toUpperCase()} mode • Key: {razorpayXStatus.keyIdPreview})
          </span>
        </div>
      ) : (
        <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs sm:text-sm text-amber-900">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
          <span>
            <strong>RazorpayX Source Account Pending:</strong> Keys detected ({razorpayXStatus.keyIdPreview || "missing"}), add{" "}
            <code className="rounded bg-amber-100 px-1 py-0.5 font-mono text-[11px]">RAZORPAYX_ACCOUNT_NUMBER</code>{" "}
            in environment variables to enable one-click automated payouts. Manual UTR settlement is available in the meantime.
          </span>
        </div>
      )}

      {/* Summary */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3">
        <SummaryPill label="Pending" count={pending.length} variant="warning" />
        <SummaryPill label="Processing" count={processing.length} variant="default" />
        <SummaryPill label="Completed" count={completed.length} variant="success" />
        <SummaryPill
          label="Total approved"
          count={formatINR(
            completed.reduce((sum, p) => sum + Number(p.amount), 0)
          )}
          variant="default"
        />
      </div>

      {/* Pending queue */}
      <section>
        <h2 className="text-base sm:text-lg font-semibold mb-3">Pending ({pending.length})</h2>
        {pending.length === 0 ? (
          <Card>
            <CardContent className="p-8 text-center text-sm text-muted-foreground">
              No pending payouts
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-3">
            {pending.map((p) => {
              const dest = parsePayoutDestination(p.upiId)
              return (
                <Card key={p.id} className="border-yellow-200">
                  <CardContent className="p-4 sm:p-5">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 mb-1">
                          <p className="font-semibold text-sm sm:text-base truncate">{p.user?.email}</p>
                          <Badge variant="pending" className="text-xs">Pending</Badge>
                          <Badge variant="outline" className="text-[10px] font-mono">{dest.type}</Badge>
                        </div>
                        <p className="text-xs sm:text-sm text-muted-foreground">
                          Destination:{" "}
                          <code className="text-xs bg-muted px-1.5 py-0.5 rounded font-mono font-medium">
                            {dest.display}
                          </code>
                        </p>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          Requested {new Date(p.createdAt).toLocaleString()}
                        </p>
                        {p.user && Number(p.user.walletBalance) < Number(p.amount) && (
                          <p className="text-xs text-destructive mt-1 font-medium">
                            Warning: User balance ({formatINR(Number(p.user.walletBalance))}) is less than payout amount ({formatINR(Number(p.amount))})
                          </p>
                        )}
                      </div>
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between sm:justify-end gap-3 shrink-0 pt-2 sm:pt-0 border-t sm:border-0 border-dashed">
                        <div className="text-left sm:text-right">
                          <p className="text-xl sm:text-2xl font-bold text-primary">{formatINR(p.amount)}</p>
                          <p className="text-[11px] sm:text-xs text-muted-foreground">
                            Bal: {p.user ? formatINR(Number(p.user.walletBalance)) : "—"}
                          </p>
                        </div>
                        <AdminPayoutActions
                          payoutId={p.id}
                          amount={Number(p.amount)}
                          status={p.status}
                          razorpayXConfigured={razorpayXStatus.configured}
                        />
                      </div>
                    </div>
                  </CardContent>
                </Card>
              )
            })}
          </div>
        )}
      </section>

      {/* Processing via RazorpayX */}
      {processing.length > 0 && (
        <section>
          <h2 className="text-base sm:text-lg font-semibold mb-3">
            Processing via RazorpayX ({processing.length})
          </h2>
          <div className="space-y-3">
            {processing.map((p) => {
              const dest = parsePayoutDestination(p.upiId)
              return (
                <Card key={p.id} className="border-blue-200">
                  <CardContent className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 mb-1">
                        <p className="font-semibold text-sm truncate">{p.user?.email}</p>
                        <Badge variant="outline" className="text-xs text-blue-700 border-blue-300">
                          Processing
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {dest.display} • Payout ID:{" "}
                        <code className="font-mono">{p.razorpayPayoutId || "—"}</code>
                      </p>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="text-lg font-bold tabular-nums">{formatINR(p.amount)}</span>
                      <AdminPayoutActions
                        payoutId={p.id}
                        amount={Number(p.amount)}
                        status={p.status}
                        razorpayXConfigured={razorpayXStatus.configured}
                      />
                    </div>
                  </CardContent>
                </Card>
              )
            })}
          </div>
        </section>
      )}

      {/* Completed */}
      <section>
        <h2 className="text-base sm:text-lg font-semibold mb-3">Completed ({completed.length})</h2>
        <Card>
          <CardContent className="divide-y p-0">
            {completed.length === 0 ? (
              <p className="p-8 text-center text-sm text-muted-foreground">No completed payouts</p>
            ) : (
              completed.slice(0, 20).map((p) => {
                const dest = parsePayoutDestination(p.upiId)
                return (
                  <div key={p.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3.5 sm:p-4">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium truncate">{p.user?.email}</p>
                      <p className="text-xs text-muted-foreground">
                        {dest.display} • Processed{" "}
                        {p.processedAt
                          ? new Date(p.processedAt).toLocaleDateString()
                          : "—"}
                        {p.razorpayPayoutId ? ` • Ref: ${p.razorpayPayoutId}` : ""}
                      </p>
                    </div>
                    <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0 pt-1.5 sm:pt-0 border-t sm:border-0 border-dashed">
                      <Badge variant="success" className="text-xs">Completed</Badge>
                      <span className="text-sm font-semibold tabular-nums">
                        {formatINR(p.amount)}
                      </span>
                    </div>
                  </div>
                )
              })
            )}
          </CardContent>
        </Card>
      </section>
    </div>
  )
}

function SummaryPill({
  label,
  count,
  variant,
}: {
  label: string
  count: number | string
  variant: "warning" | "success" | "default"
}) {
  return (
    <div className="flex items-center justify-between rounded-lg border bg-card px-3.5 sm:px-4 py-2">
      <span className="text-xs sm:text-sm text-muted-foreground">{label}</span>
      <Badge
        variant={
          variant === "success"
            ? "success"
            : variant === "warning"
            ? "pending"
            : "outline"
        }
      >
        {count}
      </Badge>
    </div>
  )
}
