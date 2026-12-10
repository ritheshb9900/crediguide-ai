import { NextResponse } from "next/server";
import { Prisma } from "@/generated/prisma/client";
import { UserRole } from "@/generated/prisma/enums";
import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/auth/rbac";
import { requireCsrf } from "@/lib/auth/csrf";
import { toRequiredFinancialNumber } from "@/lib/financial";
import {
  calculateProfileCompletion,
  deriveAgeFromDateOfBirth,
  parseIsoDateStrict,
  UpdateApplicantProfileSchema,
} from "@/lib/applicant/profile";

/**
 * Serializes an Applicant database record cleanly for the authenticated applicant profile screen.
 * Strictly excludes internal identifiers, password hashes, session tokens, and bank-only notes.
 */
function serializeApplicantProfile(applicant: {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  dateOfBirth: Date | null;
  age: number | null;
  employmentType: string;
  employerName: string | null;
  workExperienceYears: number | null;
  monthlyNetIncome: Prisma.Decimal | number | string;
  existingMonthlyEmi: Prisma.Decimal | number | string;
  creditScore: number | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
  residenceType: string | null;
  updatedAt: Date;
}) {
  const monthlyNetIncome = toRequiredFinancialNumber(
    applicant.monthlyNetIncome,
    "monthlyNetIncome"
  );
  const existingMonthlyEmi = toRequiredFinancialNumber(
    applicant.existingMonthlyEmi,
    "existingMonthlyEmi"
  );

  return {
    id: applicant.id,
    firstName: applicant.firstName,
    lastName: applicant.lastName,
    email: applicant.email,
    phone: applicant.phone,
    dateOfBirth: applicant.dateOfBirth
      ? applicant.dateOfBirth.toISOString().slice(0, 10)
      : null,
    age: applicant.age,
    employmentType: applicant.employmentType,
    employerName: applicant.employerName,
    workExperienceYears: applicant.workExperienceYears,
    monthlyNetIncome,
    existingMonthlyEmi,
    creditScore: applicant.creditScore,
    city: applicant.city,
    state: applicant.state,
    pincode: applicant.pincode,
    residenceType: applicant.residenceType,
    profileCompletion: calculateProfileCompletion(applicant),
    updatedAt: applicant.updatedAt.toISOString(),
  };
}

/**
 * Resolves the authenticated applicant's record strictly from the server-verified session.
 * Never reads or trusts any client-supplied applicantId or userId.
 */
async function findAuthenticatedApplicant(userId: string, applicantId: string | null) {
  return prisma.applicant.findFirst({
    where: {
      OR: [
        { userId },
        ...(applicantId ? [{ id: applicantId }] : []),
      ],
    },
  });
}

export async function GET(request: Request) {
  // 1. Authoritative Role Verification: strictly LOAN_APPLICANT
  const auth = await requireRole(request, UserRole.LOAN_APPLICANT);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    // 2. Resolve Applicant exclusively from authenticated session
    const applicant = await findAuthenticatedApplicant(
      auth.context.user.id,
      auth.context.applicantId
    );

    if (!applicant) {
      return NextResponse.json(
        {
          success: false,
          error: "PROFILE_NOT_FOUND",
          message: "No applicant profile linked to this user account.",
        },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      profile: serializeApplicantProfile(applicant),
    });
  } catch (error) {
    console.error("[Applicant Profile GET] Error loading profile:", error);
    return NextResponse.json(
      {
        success: false,
        error: "INTERNAL_ERROR",
        message: "Failed to load applicant profile. Please try again later.",
      },
      { status: 500 }
    );
  }
}

export async function PUT(request: Request) {
  // 1. Authoritative CSRF Verification
  const csrfError = requireCsrf(request);
  if (csrfError) {
    return csrfError;
  }

  // 2. Authoritative Role Verification: strictly LOAN_APPLICANT
  const auth = await requireRole(request, UserRole.LOAN_APPLICANT);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        {
          success: false,
          error: "INVALID_JSON",
          message: "Invalid JSON in request payload.",
        },
        { status: 400 }
      );
    }

    // 3. Strict Schema Validation (rejects email, role, age, userId, or unknown properties)
    const validationResult = UpdateApplicantProfileSchema.safeParse(body);
    if (!validationResult.success) {
      return NextResponse.json(
        {
          success: false,
          error: "VALIDATION_FAILED",
          message: "Profile validation failed. Please check the submitted details.",
          details: validationResult.error.flatten(),
        },
        { status: 400 }
      );
    }

    const input = validationResult.data;

    // 4. Resolve Applicant strictly from authenticated session
    const existingApplicant = await findAuthenticatedApplicant(
      auth.context.user.id,
      auth.context.applicantId
    );

    if (!existingApplicant) {
      return NextResponse.json(
        {
          success: false,
          error: "PROFILE_NOT_FOUND",
          message: "No applicant profile linked to this user account.",
        },
        { status: 404 }
      );
    }

    // Guard against modifying reserved synthetic demo records (ID prefix or @example.com email)
    if (
      existingApplicant.id.startsWith("demo-app-") ||
      existingApplicant.email.toLowerCase().endsWith("@example.com")
    ) {
      return NextResponse.json(
        {
          success: false,
          error: "DEMO_APPLICANT_PROTECTED",
          message: "Demonstration applicant records cannot be modified.",
        },
        { status: 403 }
      );
    }

    // 5. Build partial update payloads: omit undefined fields to preserve existing values
    const applicantUpdateData: Prisma.ApplicantUpdateInput = {};
    const userUpdateData: Prisma.UserUpdateInput = {};

    if (input.firstName !== undefined) {
      applicantUpdateData.firstName = input.firstName;
      userUpdateData.firstName = input.firstName;
    }

    if (input.lastName !== undefined) {
      applicantUpdateData.lastName = input.lastName;
      userUpdateData.lastName = input.lastName;
    }

    if (input.phone !== undefined) {
      applicantUpdateData.phone = input.phone;
      userUpdateData.phone = input.phone;
    }

    if (input.dateOfBirth !== undefined) {
      if (input.dateOfBirth === null) {
        applicantUpdateData.dateOfBirth = null;
        applicantUpdateData.age = null;
      } else {
        const parsedDob = parseIsoDateStrict(input.dateOfBirth);
        if (!parsedDob) {
          return NextResponse.json(
            {
              success: false,
              error: "VALIDATION_FAILED",
              message: "Invalid date of birth format.",
            },
            { status: 400 }
          );
        }
        applicantUpdateData.dateOfBirth = parsedDob;
        applicantUpdateData.age = deriveAgeFromDateOfBirth(parsedDob);
      }
    }

    if (input.employmentType !== undefined) {
      applicantUpdateData.employmentType = input.employmentType;
    }

    if (input.employerName !== undefined) {
      applicantUpdateData.employerName = input.employerName;
    }

    if (input.workExperienceYears !== undefined) {
      applicantUpdateData.workExperienceYears =
        input.workExperienceYears === null
          ? null
          : Math.round(input.workExperienceYears * 100) / 100;
    }

    if (input.monthlyNetIncome !== undefined) {
      applicantUpdateData.monthlyNetIncome = new Prisma.Decimal(
        input.monthlyNetIncome.toFixed(2)
      );
    }

    if (input.existingMonthlyEmi !== undefined) {
      applicantUpdateData.existingMonthlyEmi = new Prisma.Decimal(
        input.existingMonthlyEmi.toFixed(2)
      );
    }

    if (input.creditScore !== undefined) {
      applicantUpdateData.creditScore = input.creditScore;
    }

    if (input.city !== undefined) {
      applicantUpdateData.city = input.city;
    }

    if (input.state !== undefined) {
      applicantUpdateData.state = input.state;
    }

    if (input.pincode !== undefined) {
      applicantUpdateData.pincode = input.pincode;
    }

    if (input.residenceType !== undefined) {
      applicantUpdateData.residenceType = input.residenceType;
    }

    // 6. Atomic Transaction: Update Applicant and synchronize User identity fields
    const updatedApplicant = await prisma.$transaction(async (tx) => {
      const updated = await tx.applicant.update({
        where: { id: existingApplicant.id },
        data: applicantUpdateData,
      });

      if (Object.keys(userUpdateData).length > 0) {
        await tx.user.update({
          where: { id: auth.context.user.id },
          data: userUpdateData,
        });
      }

      return updated;
    });

    return NextResponse.json({
      success: true,
      message: "Applicant profile updated successfully.",
      profile: serializeApplicantProfile(updatedApplicant),
    });
  } catch (error) {
    console.error("[Applicant Profile PUT] Error updating profile:", error);
    return NextResponse.json(
      {
        success: false,
        error: "INTERNAL_ERROR",
        message: "Failed to update applicant profile. Please try again later.",
      },
      { status: 500 }
    );
  }
}
