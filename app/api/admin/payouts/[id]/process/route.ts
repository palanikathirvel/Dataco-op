import { NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import prisma from "@/lib/prisma"
import {
  createRazorpayPayout,
  fetchRazorpayPayout,
  isRazorpayXConfigured,
  parsePayoutDestination,
} from "@/lib/razorpay"

export const dynamic = "force-dynamic"

export async function POST(
  req: Request,
  { params }: { params: { id: string } }
) {
  try {
    const session = await getServerSession(authOptions)
    if (!session || session.user.role !== "ADMIN") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const body = await req.json()
    const { action, transactionId, reason } = body

    const payout = await prisma.payoutRequest.findUnique({
      where: { id: params.id },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            walletBalance: true,
          },
        },
      },
    })

    if (!payout) {
      return NextResponse.json({ error: "Payout request not found" }, { status: 404 })
    }

    const dest = parsePayoutDestination(payout.upiId)

    // Action: sync_status (refresh PROCESSING payout from RazorpayX)
    if (action === "sync_status") {
      if (!payout.razorpayPayoutId) {
        return NextResponse.json(
          { error: "No Razorpay payout ID attached to this request" },
          { status: 400 }
        )
      }

      const rzpPayout = await fetchRazorpayPayout(payout.razorpayPayoutId)
      const status = rzpPayout.status

      if (status === "processed") {
        const updated = await prisma.$transaction(async (tx) => {
          const upd = await tx.payoutRequest.update({
            where: { id: payout.id },
            data: { status: "COMPLETED", processedAt: new Date() },
          })
          await tx.notification.create({
            data: {
              userId: payout.userId,
              type: "PAYOUT_PROCESSED",
              title: "Withdrawal Completed",
              message: `₹${(Number(payout.amount) / 100).toLocaleString("en-IN")} has been settled to ${dest.display}. Razorpay Payout ID: ${rzpPayout.id}${rzpPayout.utr ? ` (UTR: ${rzpPayout.utr})` : ""}.`,
              actionUrl: "/dashboard/wallet",
              data: { payoutRequestId: payout.id, razorpayPayoutId: rzpPayout.id, utr: rzpPayout.utr ?? null },
            },
          })
          return upd
        })
        return NextResponse.json({
          success: true,
          status: "COMPLETED",
          razorpayStatus: status,
          utr: rzpPayout.utr ?? null,
          payout: updated,
        })
      }

      if (status === "failed" || status === "rejected" || status === "reversed" || status === "cancelled") {
        const refunded = await prisma.$transaction(async (tx) => {
          const current = await tx.payoutRequest.findUnique({ where: { id: payout.id } })
          if (!current || current.status === "FAILED" || current.status === "REJECTED") {
            return { alreadyHandled: true, payout: current }
          }

          const payoutAmount = Number(current.amount)
          // Check if wallet was debited and not already refunded
          const existingDebit = await tx.transaction.findFirst({
            where: {
              userId: current.userId,
              type: "PAYOUT",
              metadata: { path: ["payoutRequestId"], equals: current.id },
            },
          })
          const existingRefund = await tx.transaction.findFirst({
            where: {
              userId: current.userId,
              type: "REFUND",
              metadata: { path: ["payoutRequestId"], equals: current.id },
            },
          })

          if (existingDebit && !existingRefund) {
            const user = await tx.user.findUnique({
              where: { id: current.userId },
              select: { walletBalance: true },
            })
            if (user) {
              const balanceBefore = Number(user.walletBalance)
              const balanceAfter = balanceBefore + payoutAmount
              await tx.user.update({
                where: { id: current.userId },
                data: { walletBalance: { increment: payoutAmount } },
              })
              await tx.transaction.create({
                data: {
                  userId: current.userId,
                  type: "REFUND",
                  amount: payoutAmount,
                  balanceBefore,
                  balanceAfter,
                  description: `Refund for ${status} payout (${rzpPayout.id})`,
                  metadata: {
                    payoutRequestId: current.id,
                    razorpayPayoutId: rzpPayout.id,
                    reason: rzpPayout.failure_reason || `Payout ${status}`,
                  },
                },
              })
            }
          }

          const updated = await tx.payoutRequest.update({
            where: { id: current.id },
            data: {
              status: "FAILED",
              rejectReason: rzpPayout.failure_reason || `RazorpayX payout ${status}`,
            },
          })

          await tx.notification.create({
            data: {
              userId: current.userId,
              type: "PAYOUT_PROCESSED",
              title: "Withdrawal Failed & Refunded",
              message: `Your withdrawal of ₹${(payoutAmount / 100).toLocaleString("en-IN")} failed (${rzpPayout.failure_reason || status}). The amount has been refunded to your wallet.`,
              actionUrl: "/dashboard/wallet",
              data: { payoutRequestId: current.id, razorpayPayoutId: rzpPayout.id },
            },
          })

          return { alreadyHandled: false, payout: updated }
        })

        return NextResponse.json({
          success: true,
          status: "FAILED",
          razorpayStatus: status,
          refunded: !refunded.alreadyHandled,
          payout: refunded.payout,
        })
      }

      return NextResponse.json({
        success: true,
        status: payout.status,
        razorpayStatus: status,
        payout,
      })
    }

    // Idempotency: prevent double-processing for pending actions
    if (payout.status !== "PENDING") {
      return NextResponse.json(
        { error: `Payout request already ${payout.status.toLowerCase()}` },
        { status: 400 }
      )
    }

    // Action: reject
    if (action === "reject") {
      const rejectReason = (reason || "Rejected by admin").trim()
      await prisma.$transaction(async (tx) => {
        await tx.payoutRequest.update({
          where: { id: params.id },
          data: {
            status: "REJECTED",
            processedAt: new Date(),
            processedBy: session.user.id,
            rejectReason,
          },
        })

        await tx.notification.create({
          data: {
            userId: payout.userId,
            type: "PAYOUT_PROCESSED",
            title: "Withdrawal Request Rejected",
            message: `Your withdrawal request of ₹${(Number(payout.amount) / 100).toLocaleString("en-IN")} was rejected: ${rejectReason}. Your wallet balance was not deducted.`,
            actionUrl: "/dashboard/wallet",
            data: { payoutRequestId: payout.id },
          },
        })
      })
      return NextResponse.json({ success: true, status: "REJECTED" })
    }

    // Action: razorpay_payout (automated RazorpayX transfer)
    if (action === "razorpay_payout") {
      if (!isRazorpayXConfigured()) {
        return NextResponse.json(
          {
            error:
              "RazorpayX source account number (RAZORPAYX_ACCOUNT_NUMBER) is not configured yet. Add it in your environment variables to send automated payouts, or use Manual Settlement.",
            code: "RAZORPAYX_NOT_CONFIGURED",
          },
          { status: 400 }
        )
      }

      const payoutAmount = Number(payout.amount)
      const currentBalance = Number(payout.user.walletBalance)
      if (currentBalance < payoutAmount) {
        return NextResponse.json(
          { error: "Insufficient user wallet balance for this payout" },
          { status: 400 }
        )
      }

      // 1. Trigger real RazorpayX Payout FIRST (before deducting wallet so failures leave balance intact)
      const rzpPayout = await createRazorpayPayout({
        userId: payout.userId,
        name: payout.user.name || payout.user.email.split("@")[0],
        email: payout.user.email,
        phone: payout.user.phone,
        amountPaise: payoutAmount,
        destination: payout.upiId,
        payoutRequestId: payout.id,
        narration: "DataCoop Payout",
      })

      const finalStatus =
        rzpPayout.status === "processed"
          ? "COMPLETED"
          : rzpPayout.status === "failed" ||
            rzpPayout.status === "rejected" ||
            rzpPayout.status === "cancelled"
          ? "FAILED"
          : "PROCESSING"

      if (finalStatus === "FAILED") {
        await prisma.payoutRequest.update({
          where: { id: payout.id },
          data: {
            status: "FAILED",
            razorpayPayoutId: rzpPayout.id,
            processedAt: new Date(),
            processedBy: session.user.id,
            rejectReason: rzpPayout.failure_reason || `RazorpayX status: ${rzpPayout.status}`,
          },
        })
        return NextResponse.json(
          {
            error: rzpPayout.failure_reason || `RazorpayX payout ${rzpPayout.status}`,
            razorpayPayoutId: rzpPayout.id,
          },
          { status: 400 }
        )
      }

      // 2. Atomically deduct user wallet, save Razorpay payout ID, write ledger, notify user
      const updatedPayout = await prisma.$transaction(async (tx) => {
        const freshUser = await tx.user.findUnique({
          where: { id: payout.userId },
          select: { id: true, walletBalance: true },
        })
        if (!freshUser) throw new Error("User account not found")

        const balanceBefore = Number(freshUser.walletBalance)
        if (balanceBefore < payoutAmount) {
          throw new Error("Insufficient user balance")
        }
        const balanceAfter = balanceBefore - payoutAmount

        await tx.user.update({
          where: { id: freshUser.id },
          data: { walletBalance: { decrement: payoutAmount } },
        })

        const upd = await tx.payoutRequest.update({
          where: { id: payout.id },
          data: {
            status: finalStatus,
            processedAt: new Date(),
            processedBy: session.user.id,
            razorpayPayoutId: rzpPayout.id,
          },
        })

        await tx.transaction.create({
          data: {
            userId: freshUser.id,
            type: "PAYOUT",
            amount: payoutAmount,
            balanceBefore,
            balanceAfter,
            description: `RazorpayX ${rzpPayout.mode} payout to ${dest.display}`,
            metadata: {
              payoutRequestId: payout.id,
              processedBy: session.user.id,
              razorpayPayoutId: rzpPayout.id,
              razorpayStatus: rzpPayout.status,
              utr: rzpPayout.utr ?? null,
              mode: rzpPayout.mode,
              gateway: "razorpayx",
            },
          },
        })

        await tx.notification.create({
          data: {
            userId: freshUser.id,
            type: "PAYOUT_PROCESSED",
            title:
              finalStatus === "COMPLETED"
                ? "Withdrawal Completed!"
                : "Withdrawal Processing via RazorpayX",
            message:
              finalStatus === "COMPLETED"
                ? `₹${(payoutAmount / 100).toLocaleString("en-IN")} has been transferred to ${dest.display}. Payout ID: ${rzpPayout.id}.`
                : `Your withdrawal of ₹${(payoutAmount / 100).toLocaleString("en-IN")} to ${dest.display} has been initiated via RazorpayX (${rzpPayout.id}). Status: ${rzpPayout.status}.`,
            actionUrl: "/dashboard/wallet",
            data: {
              payoutRequestId: payout.id,
              razorpayPayoutId: rzpPayout.id,
              razorpayStatus: rzpPayout.status,
            },
          },
        })

        return upd
      })

      return NextResponse.json({
        success: true,
        gateway: "razorpayx",
        razorpayPayoutId: rzpPayout.id,
        razorpayStatus: rzpPayout.status,
        payout: updatedPayout,
      })
    }

    // Action: approve (manual settlement fallback with UTR/reference ID)
    if (action !== "approve") {
      return NextResponse.json({ error: "Invalid action" }, { status: 400 })
    }

    if (!transactionId || !String(transactionId).trim()) {
      return NextResponse.json(
        { error: "Enter the UPI/UTR transaction reference ID" },
        { status: 400 }
      )
    }

    const result = await prisma.$transaction(async (tx) => {
      const currentUser = await tx.user.findUnique({
        where: { id: payout.userId },
        select: { id: true, walletBalance: true },
      })

      if (!currentUser) {
        throw new Error("User account not found")
      }

      const balanceBefore = Number(currentUser.walletBalance)
      const payoutAmount = Number(payout.amount)

      if (balanceBefore < payoutAmount) {
        throw new Error("Insufficient user balance")
      }

      const balanceAfter = balanceBefore - payoutAmount

      await tx.user.update({
        where: { id: currentUser.id },
        data: {
          walletBalance: { decrement: payoutAmount },
        },
      })

      const updatedPayout = await tx.payoutRequest.update({
        where: { id: params.id },
        data: {
          status: "COMPLETED",
          processedAt: new Date(),
          processedBy: session.user.id,
          razorpayPayoutId: String(transactionId).trim(),
        },
      })

      await tx.transaction.create({
        data: {
          userId: currentUser.id,
          type: "PAYOUT",
          amount: payoutAmount,
          balanceBefore,
          balanceAfter,
          description: `Payout to ${dest.display}`,
          metadata: {
            payoutRequestId: payout.id,
            processedBy: session.user.id,
            razorpayPayoutId: String(transactionId).trim(),
            gateway: "manual",
          },
        },
      })

      await tx.notification.create({
        data: {
          userId: currentUser.id,
          type: "PAYOUT_PROCESSED",
          title: "Withdrawal Completed!",
          message: `₹${(payoutAmount / 100).toLocaleString("en-IN")} has been transferred to ${dest.display}. Reference ID: ${String(transactionId).trim()}.`,
          actionUrl: "/dashboard/wallet",
          data: {
            payoutRequestId: payout.id,
            referenceId: String(transactionId).trim(),
          },
        },
      })

      return updatedPayout
    })

    return NextResponse.json({ success: true, payout: result })
  } catch (err: any) {
    console.error("[PROCESS_PAYOUT]", err)
    return NextResponse.json(
      { error: err.message || "Failed to process payout", code: err.code },
      { status: err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500 }
    )
  }
}

