import { NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import prisma from "@/lib/prisma"
import {
  formatBankDestination,
  getRazorpayXStatus,
  parsePayoutDestination,
} from "@/lib/razorpay"

export const dynamic = "force-dynamic"

const MIN_PAYOUT_PAISE = 50000 // ₹500
const MAX_PAYOUT_PAISE = 10000000 // ₹1,00,000 per single withdrawal

export async function GET() {
  try {
    const session = await getServerSession(authOptions)
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }
    const payouts = await prisma.payoutRequest.findMany({
      where: { userId: session.user.id },
      orderBy: { createdAt: "desc" },
    })

    return NextResponse.json({
      payouts: payouts.map((p) => ({
        ...p,
        amount: Number(p.amount),
        destination: parsePayoutDestination(p.upiId),
      })),
      razorpayX: getRazorpayXStatus(),
    })
  } catch (err) {
    console.error("[PAYOUTS_GET]", err)
    return NextResponse.json({ error: "Failed to fetch payouts" }, { status: 500 })
  }
}

export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions)
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const body = await req.json()
    const amount = Math.round(Number(body?.amount))
    const method = (body?.method || "UPI").toUpperCase()

    if (!Number.isFinite(amount) || amount < MIN_PAYOUT_PAISE) {
      return NextResponse.json(
        { error: "Minimum withdrawal is ₹500" },
        { status: 400 }
      )
    }

    if (amount > MAX_PAYOUT_PAISE) {
      return NextResponse.json(
        { error: "Maximum single withdrawal is ₹1,00,000" },
        { status: 400 }
      )
    }

    let destination = ""
    let destinationDisplay = ""

    if (method === "BANK") {
      const accountNumber = String(body?.accountNumber || "").replace(/\s+/g, "")
      const ifsc = String(body?.ifsc || "").trim().toUpperCase()
      const holderName = String(body?.accountHolderName || "").trim()

      if (!/^\d{9,18}$/.test(accountNumber)) {
        return NextResponse.json(
          { error: "Enter a valid bank account number (9–18 digits)" },
          { status: 400 }
        )
      }
      if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) {
        return NextResponse.json(
          { error: "Enter a valid 11-character IFSC code (e.g. HDFC0001234)" },
          { status: 400 }
        )
      }
      if (holderName.length < 2) {
        return NextResponse.json(
          { error: "Enter the account holder's full name" },
          { status: 400 }
        )
      }

      destination = formatBankDestination(ifsc, accountNumber, holderName)
      destinationDisplay = parsePayoutDestination(destination).display
    } else {
      const upiId = String(body?.upiId || "").trim().toLowerCase()
      if (!upiId || !/^[\w.\-]+@[\w.\-]+$/.test(upiId)) {
        return NextResponse.json(
          { error: "Invalid UPI ID format (e.g. name@okhdfcbank)" },
          { status: 400 }
        )
      }
      destination = upiId
      destinationDisplay = upiId
    }

    // Atomic check: prevent over-withdrawal across multiple pending requests
    const payout = await prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: session.user.id },
        select: { id: true, walletBalance: true },
      })

      if (!user) {
        throw new Error("USER_NOT_FOUND")
      }

      const pendingRequests = await tx.payoutRequest.findMany({
        where: {
          userId: session.user.id,
          status: "PENDING",
        },
        select: { amount: true },
      })

      const pendingTotal = pendingRequests.reduce(
        (sum, r) => sum + Number(r.amount),
        0
      )
      const balance = Number(user.walletBalance)
      const withdrawable = balance - pendingTotal

      if (amount > withdrawable) {
        const availRupees = Math.max(0, withdrawable / 100).toLocaleString("en-IN")
        throw new Error(
          `INSUFFICIENT_AVAILABLE:Insufficient withdrawable balance. Available after pending requests: ₹${availRupees}`
        )
      }

      // Save UPI ID to user profile for convenience on future withdrawals
      if (method === "UPI") {
        await tx.user.update({
          where: { id: session.user.id },
          data: { upiId: destination },
        })
      }

      const created = await tx.payoutRequest.create({
        data: {
          userId: session.user.id,
          amount,
          upiId: destination,
          status: "PENDING",
        },
      })

      await tx.notification.create({
        data: {
          userId: session.user.id,
          type: "PAYOUT_PROCESSED",
          title: "Withdrawal Request Submitted",
          message: `Your withdrawal request of ₹${(amount / 100).toLocaleString("en-IN")} to ${destinationDisplay} is queued for RazorpayX payout processing.`,
          actionUrl: "/dashboard/wallet",
          data: {
            payoutRequestId: created.id,
            method,
            amount,
          },
        },
      })

      return created
    })

    return NextResponse.json(
      {
        payout: {
          ...payout,
          amount: Number(payout.amount),
          destination: parsePayoutDestination(payout.upiId),
        },
      },
      { status: 201 }
    )
  } catch (err: any) {
    if (err.message === "USER_NOT_FOUND") {
      return NextResponse.json({ error: "User not found" }, { status: 404 })
    }
    if (err.message?.startsWith("INSUFFICIENT_AVAILABLE:")) {
      return NextResponse.json(
        { error: err.message.replace("INSUFFICIENT_AVAILABLE:", "") },
        { status: 400 }
      )
    }
    console.error("[PAYOUTS_POST]", err)
    return NextResponse.json({ error: "Failed to create payout" }, { status: 500 })
  }
}
