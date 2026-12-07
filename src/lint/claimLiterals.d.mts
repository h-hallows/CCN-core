export declare const CLAIM_MIN_LENGTH: number;
export declare function findClaimLiteralHits(
  text: string,
  register: { claims: readonly { id: string; text: string }[] },
): { line: number; match: string; why: string }[];
