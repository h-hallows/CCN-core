import type { Claim } from './types';

export declare const CLAIMS: readonly Claim[];
export declare function claim(id: string): Claim | undefined;
export declare function claimsOn(route: string): Claim[];
export declare function withheldClaims(): Claim[];
