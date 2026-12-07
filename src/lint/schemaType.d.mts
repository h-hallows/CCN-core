export declare const FORBIDDEN_SCHEMA_TYPES: string[];
export declare const PERMITTED_SCHEMA_TYPES: string[];
export declare function findSchemaTypeHits(
  text: string,
): { index: number; match: string; why: string }[];
