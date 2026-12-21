import { NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import prisma from "@/lib/prisma"
import { createRazorpayOrder, getRazorpayKeyId } from "@/lib/razorpay"

export const dynamic = "force-dynamic"

export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions)
    if (!session || session.user.role !== "BRAND") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const brand = await prisma.brand.findUnique({
      where: { id: session.user.id },
      select: {
        id: true,
        name: true,
        email: true,
        contactPhone: true,
        status: true,
      },
    })

    if (!brand) {
      return NextResponse.json({ error: "Brand account not found" }, { status: 404 })
    }

    const body = await req.json()
    const amountPaise = Math.round(Number(body?.amount))

    // Amount is in paise (100000 = ₹1,000)
    if (!Number.isFinite(amountPaise) || amountPaise < 100000) {
      return NextResponse.json(
        { error: "Minimum top-up is ₹1,000" },
        { status: 400 }
      )
    }

    // Maximum safety limit per transaction (₹5,00,000 = 50,000,000 paise)
    if (amountPaise > 50000000) {
      return NextResponse.json(
        { error: "Maximum single top-up limit is ₹5,00,000" },
        { status: 400 }
      )
    }

    const keyId = getRazorpayKeyId()
    if (!keyId) {
      return NextResponse.json(
        { error: "Razorpay Key ID is not configured on the server" },
        { status: 500 }
      )
    }

    const receipt = `dep_${brand.id.slice(0, 8)}_${Date.now()}`
    const order = await createRazorpayOrder({
      amount: amountPaise,
      currency: "INR",
      receipt,
      notes: {
        brandId: brand.id,
        brandName: brand.name.slice(0, 100),
        brandEmail: brand.email,
        type: "wallet_deposit",
      },
    })

    return NextResponse.json({
      success: true,
      orderId: order.id,
      amount: Number(order.amount),
      currency: order.currency,
      keyId,
      mode: keyId.startsWith("rzp_live_") ? "live" : "test",
      brandName: brand.name,
      brandEmail: brand.email,
      contactPhone: brand.contactPhone || "",
    })
  } catch (err: any) {
    console.error("[BRAND_WALLET_DEPOSIT]", err)
    return NextResponse.json(
      { error: err.message || "Failed to initialize payment order" },
      { status: 500 }
    )
  }
}
