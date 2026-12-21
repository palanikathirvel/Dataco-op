import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { redirect } from "next/navigation"
import prisma from "@/lib/prisma"
import { ResearchWizard } from "./ResearchWizard"

export default async function NewResearchPage() {
  const session = await getServerSession(authOptions)
  if (!session || session.user.role !== "BRAND") redirect("/brand/login")

  // Get all distinct cohort tags and brand wallet balance
  const [tags, brand] = await Promise.all([
    prisma.cohortTag.findMany({
      select: { tag: true },
      distinct: ["tag"],
      orderBy: { tag: "asc" },
    }),
    prisma.brand.findUnique({
      where: { id: session.user.id },
      select: { walletBalance: true },
    }),
  ])
  const cohortTags = tags.map((t) => t.tag)

  return (
    <ResearchWizard
      cohortTags={cohortTags}
      initialWalletBalance={Number(brand?.walletBalance ?? 0)}
    />
  )
}
