export declare const CLAIM_MIN_LENGTH: number;
export declare function findClaimLiteralHits(
  text: string,
  register: { claims: readonly { id: string; text: string }[] },
): { line: number; kind: 'promise' | 'practice'; match: string; why: string }[];
