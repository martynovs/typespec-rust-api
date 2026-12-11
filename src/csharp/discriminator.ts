import { getDiscriminatedUnion, type Program, type Union } from "@typespec/compiler";

/** A tag that picks a sum type's variant, and the optional envelope around its payload. */
export interface SumTag { property: string; envelope: "none" | "object"; boxed: string }

export const isTaggedUnion = (t: Union): boolean => t.decorators.some((d) => d.definition?.name === "@discriminated");

export function readTaggedUnion(program: Program, type: Union) {
  const [union] = getDiscriminatedUnion(program, type);
  if (!union) return undefined;
  const tag: SumTag = {
    property: union.options.discriminatorPropertyName ?? "kind",
    envelope: union.options.envelope === "none" ? "none" : "object",
    boxed: union.options.envelopePropertyName ?? "value",
  };
  return { tag, variants: union.variants, defaultVariant: union.defaultVariant };
}
