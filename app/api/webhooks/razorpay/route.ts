import { NextRequest, NextResponse } from "next/server"
import prisma from "@/lib/prisma"
import {
  verifyRazorpayWebhookSignature,
  parsePayoutDestination,
} from "@/lib/razorpay"

export const dynamic = "force-dynamic"

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text()
    const signature = req.headers.get("x-razorpay-signature")

    // Always verify webhook HMAC signature using timing-safe comparison
    const isValid = verifyRazorpayWebhookSignature(rawBody, signature)
    if (!isValid) {
      console.warn("[RAZORPAY_WEBHOOK] Invalid or missing webhook signature")
      return NextResponse.json({ error: "Invalid signature" }, { status: 400 })
    }

    const payload = JSON.parse(rawBody)
    const event = payload.event

    // 1. Brand wallet deposit captured
    if (event === "payment.captured") {
      const payment = payload.payload?.payment?.entity
      if (payment) {
        const orderId = payment.order_id
        const paymentId = payment.id
        const amount = Number(payment.amount) // in paise
        const notes = payment.notes || {}
        const brandId = notes.brandId

        if (orderId && paymentId && brandId && Number.isFinite(amount) && amount > 0) {
          await prisma.$transaction(async (tx) => {
            const existing = await tx.transaction.findFirst({
              where: {
                OR: [
                  { razorpayOrderId: orderId },
                  { razorpayPaymentId: paymentId },
                ],
              },
            })

            if (existing) return

            const brand = await tx.brand.findUnique({
              where: { id: brandId },
              select: { id: true, walletBalance: true },
            })

            if (!brand) return

            const balanceBefore = Number(brand.walletBalance)
            const balanceAfter = balanceBefore + amount

            await tx.brand.update({
              where: { id: brandId },
              data: { walletBalance: { increment: amount } },
            })

            await tx.transaction.create({
              data: {
                brandId,
                type: "BRAND_DEPOSIT",
                amount,
                balanceBefore,
                balanceAfter,
                description: `Wallet deposit of ₹${(amount / 100).toLocaleString("en-IN")} via Razorpay Webhook`,
                razorpayOrderId: orderId,
                razorpayPaymentId: paymentId,
                metadata: {
                  orderId,
                  paymentId,
                  paymentMethod: payment.method || null,
                  source: "webhook",
                },
              },
            })

            await tx.notification.create({
              data: {
                brandId,
                type: "SYSTEM_ANNOUNCEMENT",
                title: "Wallet Top-Up Successful",
                message: `₹${(amount / 100).toLocaleString("en-IN")} was credited to your wallet via Razorpay. Balance: ₹${(balanceAfter / 100).toLocaleString("en-IN")}.`,
                actionUrl: "/brand/wallet",
              },
            })
          })
        }
      }
    }

    // 2. Customer withdrawal payout completed (RazorpayX)
    if (event === "payout.processed") {
      const payoutEntity = payload.payload?.payout?.entity
      const rzpPayoutId = payoutEntity?.id
      if (rzpPayoutId) {
        await prisma.$transaction(async (tx) => {
          const payoutReq = await tx.payoutRequest.findFirst({
            where: { razorpayPayoutId: rzpPayoutId },
          })
          if (!payoutReq || payoutReq.status === "COMPLETED") return

          const dest = parsePayoutDestination(payoutReq.upiId)

          await tx.payoutRequest.update({
            where: { id: payoutReq.id },
            data: {
              status: "COMPLETED",
              processedAt: new Date(),
            },
          })

          await tx.notification.create({
            data: {
              userId: payoutReq.userId,
              type: "PAYOUT_PROCESSED",
              title: "Withdrawal Completed!",
              message: `₹${(Number(payoutReq.amount) / 100).toLocaleString("en-IN")} has been settled to ${dest.display}. Razorpay Payout ID: ${rzpPayoutId}${payoutEntity.utr ? ` (UTR: ${payoutEntity.utr})` : ""}.`,
              actionUrl: "/dashboard/wallet",
              data: {
                payoutRequestId: payoutReq.id,
                razorpayPayoutId: rzpPayoutId,
                utr: payoutEntity.utr || null,
                source: "webhook",
              },
            },
          })
        })
      }
    }

    // 3. Customer withdrawal payout failed / rejected / reversed -> auto-refund wallet
    if (
      event === "payout.failed" ||
      event === "payout.rejected" ||
      event === "payout.reversed"
    ) {
      const payoutEntity = payload.payload?.payout?.entity
      const rzpPayoutId = payoutEntity?.id
      const failureReason =
        payoutEntity?.failure_reason ||
        payoutEntity?.status_details?.description ||
        `RazorpayX event: ${event}`

      if (rzpPayoutId) {
        await prisma.$transaction(async (tx) => {
          const payoutReq = await tx.payoutRequest.findFirst({
            where: { razorpayPayoutId: rzpPayoutId },
          })
          if (!payoutReq || payoutReq.status === "FAILED" || payoutReq.status === "REJECTED") {
            return
          }

          const payoutAmount = Number(payoutReq.amount)

          // Idempotency: refund only if we previously debited and haven't refunded yet
          const existingDebit = await tx.transaction.findFirst({
            where: {
              userId: payoutReq.userId,
              type: "PAYOUT",
              metadata: { path: ["payoutRequestId"], equals: payoutReq.id },
            },
          })

          const existingRefund = await tx.transaction.findFirst({
            where: {
              userId: payoutReq.userId,
              type: "REFUND",
              metadata: { path: ["payoutRequestId"], equals: payoutReq.id },
            },
          })

          if (existingDebit && !existingRefund) {
            const user = await tx.user.findUnique({
              where: { id: payoutReq.userId },
              select: { walletBalance: true },
            })

            if (user) {
              const balanceBefore = Number(user.walletBalance)
              const balanceAfter = balanceBefore + payoutAmount

              await tx.user.update({
                where: { id: payoutReq.userId },
                data: { walletBalance: { increment: payoutAmount } },
              })

              await tx.transaction.create({
                data: {
                  userId: payoutReq.userId,
                  type: "REFUND",
                  amount: payoutAmount,
                  balanceBefore,
                  balanceAfter,
                  description: `Refund for ${event.replace("payout.", "")} withdrawal (${rzpPayoutId})`,
                  metadata: {
                    payoutRequestId: payoutReq.id,
                    razorpayPayoutId: rzpPayoutId,
                    reason: failureReason,
                    source: "webhook",
                  },
                },
              })
            }
          }

          await tx.payoutRequest.update({
            where: { id: payoutReq.id },
            data: {
              status: "FAILED",
              rejectReason: failureReason,
            },
          })

          await tx.notification.create({
            data: {
              userId: payoutReq.userId,
              type: "PAYOUT_PROCESSED",
              title: "Withdrawal Failed & Refunded",
              message: `Your withdrawal of ₹${(payoutAmount / 100).toLocaleString("en-IN")} could not be completed (${failureReason}). Any deducted amount has been refunded to your wallet.`,
              actionUrl: "/dashboard/wallet",
              data: {
                payoutRequestId: payoutReq.id,
                razorpayPayoutId: rzpPayoutId,
                source: "webhook",
              },
            },
          })
        })
      }
    }

    return NextResponse.json({ status: "ok", event })
  } catch (err: any) {
    console.error("[RAZORPAY_WEBHOOK_ERROR]", err)
    return NextResponse.json(
      { error: "Webhook processing error" },
      { status: 500 }
    )
  }
}
