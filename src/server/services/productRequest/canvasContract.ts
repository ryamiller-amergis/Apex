import { z } from 'zod';
import { decisionDocument } from '../../../shared/types/intakeDecisionPreview';

// Both Bedrock and Ask Apex provide quantities. Only Apex can populate cost totals and source links.
const charge = z.strictObject({
  item: z.string(),
  period: z.enum(['once', 'month', 'year']),
  lowUnits: z.number(),
  highUnits: z.number(),
  unitPrice: z.number(),
  sourceId: z.string(),
  rateQuote: z.string(),
});
export const pricedOption = decisionDocument.shape.options.element
  .omit({ setup: true, annual: true })
  .extend({
    charges: z.array(charge),
    missingSetup: z.boolean(),
    missingRecurring: z.boolean(),
  });
export const canvasOutput = decisionDocument.extend({
  options: z.array(pricedOption),
});
export const canvasSchema = z.toJSONSchema(canvasOutput);
delete canvasSchema.$schema;
