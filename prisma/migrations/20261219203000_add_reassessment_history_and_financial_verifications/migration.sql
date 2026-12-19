-- AlterTable
ALTER TABLE "eligibility_assessments" ADD COLUMN     "applicationId" TEXT,
ADD COLUMN     "financialVerificationId" TEXT,
ADD COLUMN     "reassessmentReason" TEXT,
ADD COLUMN     "triggeredByUserId" TEXT;

-- AlterTable
ALTER TABLE "loan_applications" ADD COLUMN     "activeVerificationId" TEXT;

-- CreateTable
CREATE TABLE "application_financial_verifications" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "verifiedByUserId" TEXT NOT NULL,
    "verifiedMonthlyNetIncome" DECIMAL(14,2),
    "verifiedExistingMonthlyEmi" DECIMAL(14,2),
    "verifiedCreditScore" INTEGER,
    "verifiedEmploymentType" TEXT,
    "verifiedEmployerName" TEXT,
    "verifiedWorkExperienceYears" DOUBLE PRECISION,
    "verificationReason" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "verifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "application_financial_verifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "application_financial_verifications_applicationId_isActive__idx" ON "application_financial_verifications"("applicationId", "isActive", "verifiedAt");

-- CreateIndex
CREATE INDEX "application_financial_verifications_verifiedByUserId_idx" ON "application_financial_verifications"("verifiedByUserId");

-- CreateIndex
CREATE INDEX "eligibility_assessments_applicationId_createdAt_idx" ON "eligibility_assessments"("applicationId", "createdAt");

-- CreateIndex
CREATE INDEX "eligibility_assessments_triggeredByUserId_idx" ON "eligibility_assessments"("triggeredByUserId");

-- CreateIndex
CREATE INDEX "eligibility_assessments_financialVerificationId_idx" ON "eligibility_assessments"("financialVerificationId");

-- CreateIndex
CREATE UNIQUE INDEX "loan_applications_activeVerificationId_key" ON "loan_applications"("activeVerificationId");

-- AddForeignKey
ALTER TABLE "eligibility_assessments" ADD CONSTRAINT "eligibility_assessments_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "loan_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_assessments" ADD CONSTRAINT "eligibility_assessments_triggeredByUserId_fkey" FOREIGN KEY ("triggeredByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_assessments" ADD CONSTRAINT "eligibility_assessments_financialVerificationId_fkey" FOREIGN KEY ("financialVerificationId") REFERENCES "application_financial_verifications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loan_applications" ADD CONSTRAINT "loan_applications_activeVerificationId_fkey" FOREIGN KEY ("activeVerificationId") REFERENCES "application_financial_verifications"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_financial_verifications" ADD CONSTRAINT "application_financial_verifications_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "loan_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_financial_verifications" ADD CONSTRAINT "application_financial_verifications_verifiedByUserId_fkey" FOREIGN KEY ("verifiedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Backfill: Associate any existing submitted-application assessments via unique LoanApplication.assessmentId pointer
UPDATE "eligibility_assessments" AS ea
SET "applicationId" = la."id"
FROM "loan_applications" AS la
WHERE la."assessmentId" = ea."id"
  AND ea."applicationId" IS NULL;
