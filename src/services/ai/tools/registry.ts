import { z } from "zod";
import type { FunctionDeclaration } from "@google/genai";
import { UserRole } from "@/generated/prisma/enums";
import {
  CalculateEmiEstimateInputSchema,
  CalculateEmiEstimateOutputSchema,
  CollectAssessmentParametersInputSchema,
  CollectAssessmentParametersOutputSchema,
  ExplainApplicationProcessInputSchema,
  ExplainApplicationProcessOutputSchema,
  GetMyApplicationAssessmentSummaryInputSchema,
  GetMyApplicationAssessmentSummaryOutputSchema,
  GetMyApplicationStatusesInputSchema,
  GetMyApplicationStatusesOutputSchema,
  GetProductDetailsInputSchema,
  GetProductDetailsOutputSchema,
  GetProductDocumentRequirementsInputSchema,
  GetProductDocumentRequirementsOutputSchema,
  ListLoanProductsInputSchema,
  ListLoanProductsOutputSchema,
} from "./schemas";
import {
  executeExplainApplicationProcess,
  executeGetProductDetails,
  executeGetProductDocumentRequirements,
  executeListLoanProducts,
} from "./product-tools";
import {
  executeCalculateEmiEstimate,
  executeCollectAssessmentParameters,
} from "./financial-tools";
import {
  executeGetMyApplicationAssessmentSummary,
  executeGetMyApplicationStatuses,
} from "./application-tools";
import {
  ALLOWLISTED_TOOL_NAMES,
  AllowlistedToolName,
  ExecutableToolDefinition,
  RegisteredToolDefinition,
  ToolExecutionContext,
} from "./types";

function defineTool<TInput extends z.ZodTypeAny, TOutput extends z.ZodTypeAny>(
  def: RegisteredToolDefinition<TInput, TOutput>
): ExecutableToolDefinition {
  return {
    name: def.name,
    description: def.description,
    permissionScope: def.permissionScope,
    readOnly: def.readOnly,
    inputSchema: def.inputSchema,
    outputSchema: def.outputSchema,
    execute: (args, context) => def.execute(args as z.infer<TInput>, context),
  };
}

const REGISTRY_MAP: Record<AllowlistedToolName, ExecutableToolDefinition> = {
  list_loan_products: defineTool({
    name: "list_loan_products",
    description:
      "Retrieve active personal loan products, amount/tenure bounds, interest rate ranges, processing fees, and supported employment categories.",
    permissionScope: "PUBLIC",
    readOnly: true,
    inputSchema: ListLoanProductsInputSchema,
    outputSchema: ListLoanProductsOutputSchema,
    execute: (args) => executeListLoanProducts(args),
  }),
  get_product_details: defineTool({
    name: "get_product_details",
    description:
      "Retrieve detailed limits, rates, and applicant-safe eligibility policy summaries for a single active loan product code.",
    permissionScope: "PUBLIC",
    readOnly: true,
    inputSchema: GetProductDetailsInputSchema,
    outputSchema: GetProductDetailsOutputSchema,
    execute: (args) => executeGetProductDetails(args),
  }),
  calculate_emi_estimate: defineTool({
    name: "calculate_emi_estimate",
    description:
      "Calculate an indicative reducing-balance monthly EMI, total interest, and total repayment bounded by an active loan product.",
    permissionScope: "PUBLIC",
    readOnly: true,
    inputSchema: CalculateEmiEstimateInputSchema,
    outputSchema: CalculateEmiEstimateOutputSchema,
    execute: (args) => executeCalculateEmiEstimate(args),
  }),
  get_product_document_requirements: defineTool({
    name: "get_product_document_requirements",
    description:
      "Retrieve the applicant-safe document requirement checklist for an active loan product.",
    permissionScope: "PUBLIC",
    readOnly: true,
    inputSchema: GetProductDocumentRequirementsInputSchema,
    outputSchema: GetProductDocumentRequirementsOutputSchema,
    execute: (args) => executeGetProductDocumentRequirements(args),
  }),
  explain_application_process: defineTool({
    name: "explain_application_process",
    description:
      "Explain verified CrediGuide AI loan workflow stages, document rules, assessment behavior, and withdrawal/resubmission steps.",
    permissionScope: "PUBLIC",
    readOnly: true,
    inputSchema: ExplainApplicationProcessInputSchema,
    outputSchema: ExplainApplicationProcessOutputSchema,
    execute: (args) => executeExplainApplicationProcess(args),
  }),
  collect_assessment_parameters: defineTool({
    name: "collect_assessment_parameters",
    description:
      "Run the deterministic backend eligibility engine for validated financial parameters without modifying applicant profiles.",
    permissionScope: "PUBLIC",
    readOnly: false,
    inputSchema: CollectAssessmentParametersInputSchema,
    outputSchema: CollectAssessmentParametersOutputSchema,
    execute: (args, context) => executeCollectAssessmentParameters(args, context),
  }),
  get_my_application_statuses: defineTool({
    name: "get_my_application_statuses",
    description:
      "Retrieve the authenticated loan applicant's own non-deleted application numbers, product names, statuses, and document counts.",
    permissionScope: "APPLICANT",
    readOnly: true,
    inputSchema: GetMyApplicationStatusesInputSchema,
    outputSchema: GetMyApplicationStatusesOutputSchema,
    execute: (args, context) => executeGetMyApplicationStatuses(args, context),
  }),
  get_my_application_assessment_summary: defineTool({
    name: "get_my_application_assessment_summary",
    description:
      "Retrieve an applicant-safe summary of the authenticated applicant's own application assessment and criterion explanations.",
    permissionScope: "APPLICANT",
    readOnly: true,
    inputSchema: GetMyApplicationAssessmentSummaryInputSchema,
    outputSchema: GetMyApplicationAssessmentSummaryOutputSchema,
    execute: (args, context) =>
      executeGetMyApplicationAssessmentSummary(args, context),
  }),
};

export function isAllowlistedToolName(name: string): name is AllowlistedToolName {
  return (ALLOWLISTED_TOOL_NAMES as readonly string[]).includes(name);
}

export function getAllowlistedToolDefinition(
  toolName: string
): ExecutableToolDefinition | null {
  if (!isAllowlistedToolName(toolName)) {
    return null;
  }
  return REGISTRY_MAP[toolName];
}

export function listAllowlistedTools(
  context?: ToolExecutionContext
): ExecutableToolDefinition[] {
  const all = ALLOWLISTED_TOOL_NAMES.map((name) => REGISTRY_MAP[name]);
  if (!context) {
    return all;
  }
  return all.filter((tool) => {
    if (tool.permissionScope === "PUBLIC") {
      return true;
    }
    return (
      context.isAuthenticated && context.userRole === UserRole.LOAN_APPLICANT
    );
  });
}

function stripJsonSchemaMeta(raw: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...raw };
  delete copy.$schema;
  return copy;
}

/**
 * Generates official `@google/genai` FunctionDeclaration entries directly from the
 * authoritative Zod schemas in `REGISTRY_MAP`, ensuring single-source-of-truth parity.
 */
export function getGeminiFunctionDeclarations(): FunctionDeclaration[] {
  return ALLOWLISTED_TOOL_NAMES.map((name) => {
    const def = REGISTRY_MAP[name];
    const jsonSchema = z.toJSONSchema(def.inputSchema) as Record<string, unknown>;
    return {
      name: def.name,
      description: def.description,
      parametersJsonSchema: stripJsonSchemaMeta(jsonSchema),
    };
  });
}
