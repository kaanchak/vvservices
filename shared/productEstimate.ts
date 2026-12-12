// Advisory only. Never used to populate a buyer's budget or a jeweller's quote.
export type ProductEstimate = {
  lowInr: number;
  highInr: number;
  basis: "listing" | "materials";
  referenceInr: number;
  diamondRateInr?: number;
};
